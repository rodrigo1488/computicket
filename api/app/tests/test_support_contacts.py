import io
import unittest
from unittest.mock import patch

from flask import Flask
from flask_login import LoginManager
from sqlalchemy.pool import StaticPool

from app import db
from app.blueprints.support_contacts import bp as support_contacts_bp
from app.models import KnowledgeArticle, KnowledgeCategory, User
from app.services.copilot import CopilotError
from app.services.support_knowledge import extract_support_solution, save_support_article
from app.support_routing import is_support_ticket


class SupportRoutingTest(unittest.TestCase):
	def test_support_status_skips_helpdesk(self):
		self.assertTrue(is_support_ticket("support", False))
		self.assertTrue(is_support_ticket("open", True))
		self.assertTrue(is_support_ticket("pending", "true"))

	def test_customer_ticket_stays_in_helpdesk(self):
		self.assertFalse(is_support_ticket("pending", False))
		self.assertFalse(is_support_ticket("open", None))
		self.assertFalse(is_support_ticket("closed", False))


class SupportKnowledgeTest(unittest.TestCase):
	def setUp(self):
		self.app = Flask(__name__)
		self.app.config.update(
			SQLALCHEMY_DATABASE_URI="sqlite://",
			SQLALCHEMY_TRACK_MODIFICATIONS=False,
			SECRET_KEY="test-secret",
			TESTING=True,
			SQLALCHEMY_ENGINE_OPTIONS={
				"poolclass": StaticPool,
				"connect_args": {"check_same_thread": False},
			},
		)
		db.init_app(self.app)
		self.context = self.app.app_context()
		self.context.push()
		db.create_all()
		user = User(name="Agente", email="agente@example.invalid", password_hash="x")
		db.session.add(user)
		db.session.commit()
		self.user_id = user.id

	def tearDown(self):
		db.session.remove()
		db.drop_all()
		self.context.pop()

	@patch("app.services.support_knowledge._generate")
	def test_extracts_solution_from_support_conversation(self, generate):
		generate.return_value = {
			"title": "Erro ao emitir NF",
			"problem": "A nota fiscal não autorizava.",
			"solution": "Atualizar o certificado A1 e reenviar.",
			"hasSolution": True,
		}
		draft = extract_support_solution(
			"Equipe: a nota não autoriza\nSuporte: atualize o certificado A1",
			"Uniplus",
		)
		self.assertEqual(draft["title"], "Erro ao emitir NF")
		self.assertTrue(draft["has_solution"])
		self.assertIn("certificado", draft["solution"])
		generate.assert_called_once()

	@patch("app.services.support_knowledge._generate")
	def test_extract_without_solution_is_not_ready_to_save(self, generate):
		generate.return_value = {
			"title": "Dúvida",
			"problem": "Usuário perguntou o caminho do menu.",
			"solution": "",
			"hasSolution": False,
		}
		draft = extract_support_solution("Equipe: onde fica o menu?", "Uniplus")
		self.assertFalse(draft["has_solution"])
		self.assertEqual(draft["solution"], "")

	def test_extract_requires_conversation(self):
		with self.assertRaises(CopilotError):
			extract_support_solution("   ", "Uniplus")

	def test_saves_article_linked_to_system_folder(self):
		article = save_support_article(
			title="Certificado da NF",
			problem="A nota não autorizava.",
			solution="Atualizar o certificado A1 e reenviar.",
			system_name="Uniplus",
			user_id=self.user_id,
		)
		self.assertEqual(article.category.name, "Uniplus")
		self.assertIn("Origem: conversa de suporte (Uniplus)", article.content)
		self.assertIn("Atualizar o certificado", article.content)
		self.assertIn("suporte", article.tags)
		again = save_support_article(
			title="Outra solução",
			problem="Menu sumiu.",
			solution="Limpar o cache do navegador.",
			system_name="uniplus",
			user_id=self.user_id,
		)
		self.assertEqual(again.category_id, article.category_id)
		self.assertEqual(KnowledgeCategory.query.count(), 1)
		self.assertEqual(KnowledgeArticle.query.count(), 2)

	def test_save_requires_solution(self):
		with self.assertRaises(ValueError):
			save_support_article(
				title="Sem solução",
				problem="Ainda investigando.",
				solution="  ",
				system_name="Uniplus",
				user_id=self.user_id,
			)


class SupportContactsMessageTest(unittest.TestCase):
	def setUp(self):
		self.app = Flask(__name__)
		self.app.config.update(
			SECRET_KEY="test-secret",
			TESTING=True,
			LOGIN_DISABLED=True,
		)
		LoginManager(self.app)
		self.app.register_blueprint(support_contacts_bp)
		self.client = self.app.test_client()

	@patch("app.blueprints.support_contacts._engine")
	def test_send_media_file_forwards_multipart_to_engine(self, engine):
		engine.side_effect = [
			{"ticket": {"id": 42, "status": "support", "isSupport": True}},
			{"id": "msg-1", "body": "Manual", "mediaType": "application/pdf"},
		]
		resp = self.client.post(
			"/helpdesk/api/support/conversations/42/messages",
			data={
				"body": "Manual",
				"medias": (io.BytesIO(b"%PDF-1.4\n..."), "manual.pdf", "application/pdf"),
			},
			content_type="multipart/form-data",
		)
		self.assertEqual(resp.status_code, 200)
		self.assertEqual(resp.get_json()["id"], "msg-1")
		self.assertEqual(engine.call_count, 2)
		self.assertEqual(engine.call_args_list[0].args, ("GET", "/support-tickets/42"))
		post_call = engine.call_args_list[1]
		self.assertEqual(post_call.args, ("POST", "/messages/42"))
		self.assertEqual(post_call.kwargs["timeout"], (30, 240))
		self.assertEqual(post_call.kwargs["data"]["body"], "Manual")
		files = post_call.kwargs["files"]
		self.assertEqual(len(files), 1)
		self.assertEqual(files[0][0], "medias")
		self.assertEqual(files[0][1][0], "manual.pdf")
		self.assertEqual(files[0][1][2], "application/pdf")

	@patch("app.blueprints.support_contacts._engine")
	def test_send_media_rejects_file_over_100mb(self, engine):
		engine.return_value = {"ticket": {"id": 42, "status": "support", "isSupport": True}}

		class OversizedStream:
			def seek(self, offset, whence=0):
				self._pos = 100 * 1024 * 1024 + 1 if whence == 2 else offset

			def tell(self):
				return getattr(self, "_pos", 0)

			def read(self, *_args):
				return b""

		with self.app.test_request_context(
			"/helpdesk/api/support/conversations/42/messages",
			method="POST",
			data={"medias": (io.BytesIO(b"x"), "grande.zip")},
			content_type="multipart/form-data",
		):
			from flask import request
			from app.blueprints.support_contacts import send_message

			request.files["medias"].stream = OversizedStream()
			resp, status = send_message(42)
			self.assertEqual(status, 413)
			self.assertIn("100 MB", resp.get_json()["error"])
		self.assertEqual(engine.call_count, 1)

	@patch("app.blueprints.support_contacts._engine")
	def test_send_media_rejects_non_support_ticket(self, engine):
		engine.return_value = {"ticket": {"id": 99, "status": "open", "isSupport": False}}
		resp = self.client.post(
			"/helpdesk/api/support/conversations/99/messages",
			data={"medias": (io.BytesIO(b"audio"), "gravacao.webm", "audio/webm")},
			content_type="multipart/form-data",
		)
		self.assertEqual(resp.status_code, 404)
		self.assertEqual(engine.call_count, 1)

	@patch("app.blueprints.support_contacts._engine")
	def test_send_empty_text_without_file_returns_400(self, engine):
		resp = self.client.post(
			"/helpdesk/api/support/conversations/42/messages",
			json={"body": "   "},
		)
		self.assertEqual(resp.status_code, 400)
		engine.assert_not_called()
