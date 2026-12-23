import unittest
from types import SimpleNamespace
from unittest.mock import patch

from flask import Flask

from app import db
from app.blueprints.web_api import create_service_json, service_item
from app.models import Service, Ticket, TicketAddon, User
from app.query_filters import exclude_routine_finalized_tickets


class ServiceRoutineFlagTest(unittest.TestCase):
	def setUp(self):
		self.app = Flask(__name__)
		self.app.config.update(
			SQLALCHEMY_DATABASE_URI="sqlite://",
			SQLALCHEMY_TRACK_MODIFICATIONS=False,
			SECRET_KEY="test-secret",
			TESTING=True,
		)
		db.init_app(self.app)
		self.context = self.app.app_context()
		self.context.push()
		db.create_all()

		self.user = User(name="Técnico", email="tech@example.invalid", password_hash="x")
		db.session.add(self.user)
		db.session.flush()
		self.admin = SimpleNamespace(
			id=self.user.id,
			name="Técnico",
			email="tech@example.invalid",
			has_role=lambda role: role == "admin",
		)

	def tearDown(self):
		db.session.remove()
		db.drop_all()
		self.context.pop()

	def test_service_api_create_and_patch_is_routine(self):
		with self.app.test_request_context(json={"name": "Ir ao banco", "is_routine": True}):
			with patch("app.blueprints.web_api.current_user", self.admin):
				resp, status = create_service_json()
				self.assertEqual(status, 201)
				payload = resp.get_json()
				self.assertTrue(payload["is_routine"])
				service_id = payload["id"]

		with self.app.test_request_context(method="PATCH", json={"is_routine": False}):
			with patch("app.blueprints.web_api.current_user", self.admin):
				resp = service_item.__wrapped__(service_id)
				self.assertFalse(resp.get_json()["is_routine"])

	def test_exclude_routine_finalized_tickets_rules(self):
		normal_srv = Service(name="Suporte", is_routine=False)
		routine_srv = Service(name="Ir ao banco", is_routine=True)
		db.session.add_all([normal_srv, routine_srv])
		db.session.flush()

		t_closed_routine = Ticket(
			title="Finalizado rotineiro",
			status="fechado",
			service_id=routine_srv.id,
			opened_by_id=self.user.id,
		)
		t_closed_normal = Ticket(
			title="Finalizado normal",
			status="fechado",
			service_id=normal_srv.id,
			opened_by_id=self.user.id,
		)
		t_closed_no_srv = Ticket(
			title="Finalizado sem serviço",
			status="fechado",
			service_id=None,
			opened_by_id=self.user.id,
		)
		t_open_routine = Ticket(
			title="Aberto rotineiro",
			status="aberto",
			service_id=routine_srv.id,
			opened_by_id=self.user.id,
		)
		t_closed_with_addon = Ticket(
			title="Finalizado normal com adicional rotineiro",
			status="fechado",
			service_id=normal_srv.id,
			opened_by_id=self.user.id,
		)
		db.session.add_all([
			t_closed_routine,
			t_closed_normal,
			t_closed_no_srv,
			t_open_routine,
			t_closed_with_addon,
		])
		db.session.flush()
		db.session.add(TicketAddon(ticket_id=t_closed_with_addon.id, description="Ir ao banco", value=0.0))
		db.session.commit()

		ids = {t.id for t in exclude_routine_finalized_tickets(Ticket.query).all()}
		self.assertNotIn(t_closed_routine.id, ids)
		self.assertIn(t_closed_normal.id, ids)
		self.assertIn(t_closed_no_srv.id, ids)
		self.assertIn(t_open_routine.id, ids)
		self.assertIn(t_closed_with_addon.id, ids)


if __name__ == "__main__":
	unittest.main()
