import unittest

from app.blueprints.internal_chat import (
	_normalize_chat,
	_normalize_message,
	_rewrite_media_url,
	_user_ids_from_payload,
)


class InternalChatNormalizeTest(unittest.TestCase):
	def test_rewrite_chat_media_path(self):
		self.assertEqual(
			_rewrite_media_url("chat-media/123.jpg"),
			"/flask/internal-chat/api/media/chat-media/123.jpg",
		)
		self.assertEqual(
			_rewrite_media_url("http://whatsapp-engine:4000/public/chat-media/a.png"),
			"/flask/internal-chat/api/media/chat-media/a.png",
		)

	def test_dm_title_uses_the_other_participant(self):
		chat = _normalize_chat(
			{
				"id": 9,
				"title": "Alice",
				"isGroup": False,
				"ownerId": 1,
				"lastMessage": "Oi",
				"users": [
					{"userId": 1, "unreads": 0, "user": {"id": 1, "name": "Alice"}},
					{"userId": 2, "unreads": 3, "user": {"id": 2, "name": "Bruno"}},
				],
			},
			engine_user_id=2,
		)
		self.assertEqual(chat["title"], "Alice")
		self.assertEqual(chat["unreads"], 3)
		self.assertEqual(chat["peer"]["name"], "Alice")
		self.assertFalse(chat["isGroup"])

	def test_group_keeps_title_and_participants(self):
		chat = _normalize_chat(
			{
				"id": 4,
				"title": "Plantão",
				"isGroup": True,
				"ownerId": 1,
				"users": [
					{"userId": 1, "unreads": 1, "user": {"id": 1, "name": "Alice"}},
					{"userId": 2, "unreads": 0, "user": {"id": 2, "name": "Bruno"}},
				],
			},
			engine_user_id=1,
		)
		self.assertEqual(chat["title"], "Plantão")
		self.assertEqual(chat["unreads"], 1)
		self.assertEqual(len(chat["participants"]), 2)

	def test_message_marks_mine_and_rewrites_media(self):
		msg = _normalize_message(
			{
				"id": 11,
				"chatId": 4,
				"senderId": 2,
				"message": "",
				"mediaPath": "chat-media/doc.pdf",
				"mediaName": "doc.pdf",
				"sender": {"id": 2, "name": "Bruno"},
			},
			engine_user_id=2,
		)
		self.assertTrue(msg["mine"])
		self.assertEqual(msg["mediaUrl"], "/flask/internal-chat/api/media/chat-media/doc.pdf")

	def test_user_ids_from_payload(self):
		users = _user_ids_from_payload({"users": [{"engine_user_id": 8}, {"id": 8}, 9, "x"]})
		self.assertEqual(users, [{"id": 8}, {"id": 9}])

	def test_mark_read_payload_without_nested_user_keeps_title(self):
		chat = _normalize_chat(
			{
				"id": 9,
				"title": "Alice",
				"isGroup": False,
				"ownerId": 1,
				"users": [
					{"userId": 1, "unreads": 0},
					{"userId": 2, "unreads": 0},
				],
			},
			engine_user_id=1,
		)
		self.assertEqual(chat["title"], "Alice")
		self.assertNotEqual((chat.get("peer") or {}).get("name"), "Colaborador")

	def test_message_without_sender_name_does_not_become_colaborador(self):
		msg = _normalize_message(
			{"id": 3, "chatId": 4, "senderId": 9, "message": "Oi"},
			engine_user_id=1,
		)
		self.assertNotEqual((msg.get("sender") or {}).get("name"), "Colaborador")
		self.assertEqual(msg["sender"]["id"], 9)
		self.assertEqual(msg["reads"], [])

	def test_message_reads_orders_most_recent_first_and_excludes_sender(self):
		msg = _normalize_message(
			{
				"id": 22,
				"chatId": 4,
				"senderId": 1,
				"message": "Pessoal, viram?",
				"reads": [
					{
						"userId": 1,
						"readAt": "2026-12-29T13:15:00.000Z",
						"user": {"id": 1, "name": "Autor"},
					},
					{
						"userId": 2,
						"readAt": "2026-12-29T13:10:00.000Z",
						"user": {"id": 2, "name": "Bruno", "avatar": "avatars/bruno.png"},
					},
					{
						"userId": 4,
						"readAt": "2026-12-29T13:14:00.000Z",
						"user": {"id": 4, "name": "Daniela"},
					},
					{
						"userId": 3,
						"readAt": "2026-12-29T13:12:00.000Z",
						"user": {"id": 3, "name": "Carla"},
					},
					{
						"userId": 2,
						"readAt": "2026-12-29T13:09:00.000Z",
						"user": {"id": 2, "name": "Bruno"},
					},
				],
			},
			engine_user_id=1,
		)
		self.assertEqual([r["user"]["id"] for r in msg["reads"]], [4, 3, 2])
		self.assertEqual([r["user"]["name"] for r in msg["reads"]], ["Daniela", "Carla", "Bruno"])
		self.assertEqual(
			msg["reads"][2]["user"]["avatar"],
			"/flask/internal-chat/api/media/avatars/bruno.png",
		)
		self.assertEqual(msg["reads"][2]["readAt"], "2026-12-29T13:10:00.000Z")

