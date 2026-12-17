import io
import json
import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import patch

from flask import Flask

from app import db
from app.blueprints.tickets import api_time_entry_ai
from app.models import Ticket, User
from app.services import time_entry_ai
from app.services.time_entry_ai import (
	TimeEntryAIConfigError,
	TimeEntryAIGenerationError,
	_clean_comment,
	_resolve_time_window,
	generate_time_entry_draft,
	normalize_audio_mime,
)

NOW_BR = datetime(2026, 12, 17, 10, 30)


class TimeEntryAIServiceTest(unittest.TestCase):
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
		user = User(name="Técnico", email="tech@example.invalid", password_hash="x")
		db.session.add(user)
		db.session.flush()
		self.user_id = user.id

	def tearDown(self):
		db.session.remove()
		db.drop_all()
		self.context.pop()

	def _make_ticket(self, ticket_id=1, status="aberto", **extra):
		ticket = Ticket(
			id=ticket_id,
			title="Erro impressora fiscal",
			description="Impressora não responde no PDV 2",
			status=status,
			opened_by_id=self.user_id,
			**extra,
		)
		db.session.add(ticket)
		db.session.commit()
		return ticket

	def test_resolve_time_window_from_duration(self):
		resolved = _resolve_time_window(
			{"duration_minutes": 45, "time_source": "duration"},
			now_brasilia=NOW_BR,
		)
		self.assertTrue(resolved["time_detected"])
		self.assertEqual(resolved["start_time"], "2026-12-17T09:45")
		self.assertEqual(resolved["end_time"], "2026-12-17T10:30")
		self.assertEqual(resolved["duration_minutes"], 45)
		self.assertEqual(resolved["hours_label"], "45min")

	def test_resolve_time_window_from_explicit_range(self):
		resolved = _resolve_time_window(
			{
				"explicit_start_time": "2026-12-17T14:00",
				"explicit_end_time": "2026-12-17T15:30",
				"time_source": "explicit_range",
			},
			now_brasilia=NOW_BR,
		)
		self.assertTrue(resolved["time_detected"])
		self.assertEqual(resolved["start_time"], "2026-12-17T14:00")
		self.assertEqual(resolved["end_time"], "2026-12-17T15:30")
		self.assertEqual(resolved["duration_minutes"], 90)
		self.assertEqual(resolved["hours_label"], "1h 30m")

	def test_resolve_time_window_from_explicit_start_and_duration(self):
		resolved = _resolve_time_window(
			{
				"explicit_start_time": "2026-12-17T08:15",
				"duration_minutes": 75,
				"time_source": "explicit_range",
			},
			now_brasilia=NOW_BR,
		)
		self.assertTrue(resolved["time_detected"])
		self.assertEqual(resolved["start_time"], "2026-12-17T08:15")
		self.assertEqual(resolved["end_time"], "2026-12-17T09:30")
		self.assertEqual(resolved["hours_label"], "1h 15m")

	def test_resolve_time_window_not_informed_in_add_mode(self):
		resolved = _resolve_time_window(
			{"time_source": "not_informed"},
			now_brasilia=NOW_BR,
			mode="add",
		)
		self.assertFalse(resolved["time_detected"])
		self.assertIsNone(resolved["start_time"])
		self.assertIsNone(resolved["end_time"])
		self.assertTrue(resolved["time_note"])

	def test_resolve_time_window_not_informed_in_stop_mode_uses_session_start(self):
		resolved = _resolve_time_window(
			{"time_source": "not_informed"},
			now_brasilia=NOW_BR,
			in_progress_started_at=datetime(2026, 12, 17, 9, 50),
			mode="stop",
		)
		self.assertFalse(resolved["time_detected"])
		self.assertEqual(resolved["start_time"], "2026-12-17T09:50")
		self.assertEqual(resolved["end_time"], "2026-12-17T10:30")
		self.assertEqual(resolved["duration_minutes"], 40)

	def test_clean_comment_strips_html_and_fences(self):
		raw = "```text\n<p>Ajustada porta <strong>COM3</strong>.<br>Cupom validado.</p>\n```"
		self.assertEqual(_clean_comment(raw), "Ajustada porta COM3.\nCupom validado.")

	def test_normalize_audio_mime(self):
		self.assertEqual(normalize_audio_mime("audio/webm;codecs=opus", "rec.weba"), "audio/webm")
		self.assertEqual(normalize_audio_mime("audio/x-m4a", "rec.m4a"), "audio/mp4")
		self.assertEqual(normalize_audio_mime("application/octet-stream", "voz.ogg"), "audio/ogg")
		self.assertEqual(normalize_audio_mime("image/png", "foto.png"), "")

	def test_generate_draft_requires_api_key(self):
		ticket = self._make_ticket()
		with patch.object(time_entry_ai, "api_key", return_value=""):
			with self.assertRaises(TimeEntryAIConfigError):
				generate_time_entry_draft(ticket, "ajustei a impressora fiscal em 30 minutos", now_brasilia=NOW_BR)

	def test_generate_draft_with_mocked_gemini_text_and_audio(self):
		ticket = self._make_ticket()
		payload = {
			"comment": "Configuração da porta serial COM3 da impressora fiscal no Caixa 2 e emissão de cupom de teste com sucesso.",
			"transcript": "Configurei a impressora na COM3 e testei cupom, levei quarenta minutos.",
			"duration_minutes": 40,
			"explicit_start_time": None,
			"explicit_end_time": None,
			"time_source": "duration",
		}
		fake_response = SimpleNamespace(text=json.dumps(payload, ensure_ascii=False))
		fake_models = SimpleNamespace(generate_content=lambda **kwargs: fake_response)
		fake_client = SimpleNamespace(models=fake_models)

		with (
			patch.object(time_entry_ai, "api_key", return_value="fake-key"),
			patch.object(time_entry_ai, "get_client", return_value=fake_client),
			patch.object(time_entry_ai, "generation_model", return_value="gemini-3.6-flash"),
		):
			text_draft = generate_time_entry_draft(
				ticket,
				"configurei impressora na com3 e testei cupom, levei 40 min",
				now_brasilia=NOW_BR,
			)
			self.assertEqual(text_draft["duration_minutes"], 40)
			self.assertEqual(text_draft["start_time"], "2026-12-17T09:50")
			self.assertEqual(text_draft["end_time"], "2026-12-17T10:30")
			self.assertIsNone(text_draft["transcript"])

			audio_draft = generate_time_entry_draft(
				ticket,
				"",
				audio_bytes=b"OggS-fake-audio-bytes",
				audio_mime="audio/webm;codecs=opus",
				now_brasilia=NOW_BR,
			)
			self.assertEqual(audio_draft["transcript"], payload["transcript"])
			self.assertEqual(audio_draft["hours_label"], "40min")

	def test_api_route_validation_and_success(self):
		closed_ticket = self._make_ticket(ticket_id=10, status="fechado")
		open_ticket = self._make_ticket(ticket_id=11, status="aberto")

		with self.app.test_request_context(json={"prompt": "atualizei pdv em 20 min"}):
			resp, status = api_time_entry_ai.__wrapped__(closed_ticket.id)
			self.assertEqual(status, 400)
			self.assertFalse(resp.get_json()["success"])

		with self.app.test_request_context(json={"prompt": "oi"}):
			resp, status = api_time_entry_ai.__wrapped__(open_ticket.id)
			self.assertEqual(status, 400)

		with self.app.test_request_context(
			data={"audio": (io.BytesIO(b"123"), "foto.png", "image/png")},
			content_type="multipart/form-data",
		):
			resp, status = api_time_entry_ai.__wrapped__(open_ticket.id)
			self.assertEqual(status, 400)

		with (
			self.app.test_request_context(json={"prompt": "troquei cabo de rede e testei internet, 30 min"}),
			patch.object(
				time_entry_ai,
				"generate_time_entry_draft",
				return_value={
					"comment": "Substituição do cabo de rede e validação de conectividade.",
					"transcript": None,
					"start_time": "2026-12-17T10:00",
					"end_time": "2026-12-17T10:30",
					"duration_minutes": 30,
					"hours_label": "30min",
					"time_detected": True,
					"time_note": None,
				},
			),
		):
			resp = api_time_entry_ai.__wrapped__(open_ticket.id)
			body = resp.get_json()
			self.assertTrue(body["success"])
			self.assertEqual(body["data"]["duration_minutes"], 30)

		with (
			self.app.test_request_context(json={"prompt": "troquei cabo de rede, 30 min"}),
			patch.object(
				time_entry_ai,
				"generate_time_entry_draft",
				side_effect=TimeEntryAIGenerationError("Falha simulada"),
			),
		):
			resp, status = api_time_entry_ai.__wrapped__(open_ticket.id)
			self.assertEqual(status, 502)
			self.assertEqual(resp.get_json()["error"], "Falha simulada")
