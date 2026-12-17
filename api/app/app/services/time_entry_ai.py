"""Geração assistida de apontamentos de tickets com Gemini (texto ou áudio)."""

from __future__ import annotations

import json
import re
from datetime import datetime, timedelta
from typing import Any

from ..models import HelpDeskAiInsight, HelpDeskTicketLink, Ticket, TimeEntry
from ..timezone_utils import get_brasilia_now, utc_to_brasilia
from .gemini_client import GeminiConfigError, api_key, generation_model, get_client

MIN_PROMPT_LEN = 5
MAX_PROMPT_CHARS = 4000
MAX_AUDIO_BYTES = 15 * 1024 * 1024
MAX_DURATION_MINUTES = 24 * 60 * 14
TIME_ENTRY_AI_TIMEOUT_MS = 60_000

_WEEKDAYS_PT = (
	"segunda-feira",
	"terça-feira",
	"quarta-feira",
	"quinta-feira",
	"sexta-feira",
	"sábado",
	"domingo",
)

ALLOWED_AUDIO_MIMES = {
	"audio/webm",
	"audio/ogg",
	"audio/mp4",
	"audio/m4a",
	"audio/x-m4a",
	"audio/mpeg",
	"audio/mp3",
	"audio/wav",
	"audio/x-wav",
	"audio/aac",
	"audio/flac",
	"audio/amr",
}

TIME_ENTRY_JSON_SCHEMA: dict[str, Any] = {
	"type": "object",
	"properties": {
		"comment": {"type": "string"},
		"transcript": {"type": "string", "nullable": True},
		"duration_minutes": {"type": "integer", "nullable": True},
		"explicit_start_time": {"type": "string", "nullable": True},
		"explicit_end_time": {"type": "string", "nullable": True},
		"time_source": {
			"type": "string",
			"enum": ["explicit_range", "duration", "not_informed"],
		},
	},
	"required": ["comment", "time_source"],
}

SYSTEM_INSTRUCTION = """Você é um assistente técnico de uma empresa de TI, sistemas de gestão (ERP/PDV) e infraestrutura.
Sua tarefa é transformar o relato informal (texto e/ou áudio) de um técnico sobre o atendimento realizado em um apontamento de horas estruturado e profissional em português do Brasil.

Regras obrigatórias:
1. comment:
   - Redija um registro técnico claro, objetivo e profissional em português do Brasil (texto puro, SEM tags HTML e SEM Markdown como ** ou #).
   - Preserve todos os fatos técnicos, equipamentos, sistemas, testes e resultados citados pelo técnico.
   - Se várias atividades foram feitas na mesma sessão, organize-as de forma coesa e legível (texto corrido ou tópicos simples com "- ").
   - NUNCA invente procedimentos, comandos, peças ou diagnósticos que o técnico não mencionou.
2. transcript:
   - Se houver áudio anexado, transcreva fielmente em português o que foi falado no áudio.
   - Se não houver áudio, retorne null.
3. Extração de tempo e horários (use a data/hora atual de referência em Brasília informada no prompt):
   - Se o técnico informou apenas a duração (ex.: "levei 45 min", "1h30", "umas 2 horas", "meia hora", "90 minutos"):
     * Preencha duration_minutes com o total inteiro em minutos (ex.: 45, 90, 120, 30).
     * Deixe explicit_start_time = null e explicit_end_time = null.
     * Use time_source = "duration".
   - Se o técnico informou horários específicos de início e/ou fim (ex.: "das 14h às 15h30", "comecei 09:10 e terminei 10:00", "ontem das 16h às 17h"):
     * Preencha explicit_start_time e/ou explicit_end_time no formato exato "YYYY-MM-DDTHH:mm" (horário de Brasília).
     * Se não citou o dia, use a data atual de referência; se citou "ontem" ou outra data relativa, calcule a data correta.
     * Preencha duration_minutes se possível.
     * Use time_source = "explicit_range".
   - Se o técnico NÃO informou duração nem horários:
     * Deixe duration_minutes = null, explicit_start_time = null, explicit_end_time = null.
     * Use time_source = "not_informed".
"""


class TimeEntryAIConfigError(Exception):
	"""Chave ou configuração do Gemini ausente/inválida."""


class TimeEntryAIGenerationError(Exception):
	"""Falha ao gerar o apontamento com a IA."""


def normalize_audio_mime(raw_mime: str | None, filename: str | None = None) -> str:
	base = (raw_mime or "").split(";")[0].strip().lower()
	if base in ALLOWED_AUDIO_MIMES:
		return "audio/mp4" if base in {"audio/m4a", "audio/x-m4a"} else base
	ext = (filename or "").rsplit(".", 1)[-1].strip().lower() if filename and "." in filename else ""
	by_ext = {
		"weba": "audio/webm",
		"webm": "audio/webm",
		"ogg": "audio/ogg",
		"oga": "audio/ogg",
		"opus": "audio/ogg",
		"m4a": "audio/mp4",
		"mp4": "audio/mp4",
		"mp3": "audio/mpeg",
		"wav": "audio/wav",
		"aac": "audio/aac",
		"flac": "audio/flac",
		"amr": "audio/amr",
	}
	return by_ext.get(ext, "")


def _format_hours_label(hours: float) -> str:
	total_minutes = max(0, int(round(hours * 60)))
	if total_minutes < 60:
		return f"{total_minutes}min"
	hours_int, minutes = divmod(total_minutes, 60)
	if minutes == 0:
		return f"{hours_int}h"
	return f"{hours_int}h {minutes}m"


def _to_brasilia_naive(dt: datetime | None) -> datetime | None:
	if dt is None:
		return None
	try:
		converted = utc_to_brasilia(dt)
		return converted.replace(tzinfo=None)
	except Exception:
		return dt.replace(tzinfo=None) if getattr(dt, "tzinfo", None) else dt


def _parse_dt_string(raw: Any) -> datetime | None:
	text = str(raw or "").strip()
	if not text:
		return None
	formats = (
		"%Y-%m-%dT%H:%M:%S",
		"%Y-%m-%dT%H:%M",
		"%Y-%m-%d %H:%M:%S",
		"%Y-%m-%d %H:%M",
		"%d/%m/%Y %H:%M",
	)
	for fmt in formats:
		try:
			return datetime.strptime(text, fmt).replace(second=0, microsecond=0)
		except ValueError:
			continue
	try:
		parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
		if parsed.tzinfo is not None:
			parsed = _to_brasilia_naive(parsed) or parsed.replace(tzinfo=None)
		return parsed.replace(second=0, microsecond=0)
	except ValueError:
		return None


def _clean_comment(raw: Any) -> str:
	text = str(raw or "").strip()
	if not text:
		return ""
	# Remove cercas markdown ou tags HTML simples caso escapem do prompt.
	text = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", text).strip()
	text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
	text = re.sub(r"</p\s*>", "\n", text, flags=re.I)
	text = re.sub(r"<[^>]+>", "", text)
	lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.splitlines()]
	cleaned = "\n".join(lines)
	cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
	return cleaned[:4000]


def _safe_duration_minutes(value: Any) -> int | None:
	if value is None or value == "":
		return None
	try:
		minutes = int(round(float(value)))
	except (TypeError, ValueError):
		return None
	if minutes <= 0 or minutes > MAX_DURATION_MINUTES:
		return None
	return minutes


def _resolve_time_window(
	raw: dict[str, Any],
	*,
	now_brasilia: datetime,
	in_progress_started_at: datetime | None = None,
	mode: str = "add",
) -> dict[str, Any]:
	"""Calcula start_time/end_time em Brasília de forma determinística a partir da extração da IA."""
	ref_now = now_brasilia.replace(tzinfo=None, second=0, microsecond=0)
	exp_start = _parse_dt_string(raw.get("explicit_start_time"))
	exp_end = _parse_dt_string(raw.get("explicit_end_time"))
	duration_minutes = _safe_duration_minutes(raw.get("duration_minutes"))

	start_dt: datetime | None = None
	end_dt: datetime | None = None
	time_detected = False
	time_note: str | None = None

	if exp_start and exp_end and exp_end > exp_start:
		start_dt, end_dt = exp_start, exp_end
		time_detected = True
	elif exp_start and duration_minutes:
		start_dt = exp_start
		end_dt = exp_start + timedelta(minutes=duration_minutes)
		time_detected = True
	elif exp_end and duration_minutes:
		end_dt = exp_end
		start_dt = exp_end - timedelta(minutes=duration_minutes)
		time_detected = True
	elif duration_minutes:
		end_dt = ref_now
		start_dt = ref_now - timedelta(minutes=duration_minutes)
		time_detected = True
	elif mode == "stop" and in_progress_started_at is not None:
		started = in_progress_started_at.replace(tzinfo=None, second=0, microsecond=0)
		if ref_now > started:
			start_dt = started
			end_dt = ref_now
			time_note = "Tempo não informado no relato; mantido o início da sessão em andamento."

	if start_dt and end_dt and end_dt > start_dt:
		resolved_minutes = max(1, int(round((end_dt - start_dt).total_seconds() / 60.0)))
		if resolved_minutes > MAX_DURATION_MINUTES:
			start_dt = None
			end_dt = None
			resolved_minutes = None
			time_detected = False
			time_note = "Intervalo extraído excede o limite permitido; ajuste os horários manualmente."
		else:
			hours = resolved_minutes / 60.0
			return {
				"start_time": start_dt.strftime("%Y-%m-%dT%H:%M"),
				"end_time": end_dt.strftime("%Y-%m-%dT%H:%M"),
				"duration_minutes": resolved_minutes,
				"hours_label": _format_hours_label(hours),
				"time_detected": time_detected,
				"time_note": time_note,
			}

	return {
		"start_time": None,
		"end_time": None,
		"duration_minutes": None,
		"hours_label": None,
		"time_detected": False,
		"time_note": time_note or "Tempo não informado no relato; confira os campos Início e Fim.",
	}


def _collect_ticket_context(ticket: Ticket, now_brasilia: datetime) -> dict[str, Any]:
	client_name = ""
	try:
		client_name = (ticket.display_client_name() or "").strip()
	except Exception:
		client_name = (ticket.external_client_name or "").strip()

	service_name = ""
	try:
		service_name = (ticket.service.name if ticket.service else "") or ""
	except Exception:
		service_name = ""

	started_local = _to_brasilia_naive(ticket.in_progress_started_at)
	recent_entries: list[str] = []
	try:
		entries = (
			TimeEntry.query.filter_by(ticket_id=ticket.id)
			.order_by(TimeEntry.id.desc())
			.limit(4)
			.all()
		)
		for entry in reversed(entries):
			comment = (entry.comment or "").strip()
			if comment:
				recent_entries.append(f"- ({entry.formatted_hours()}) {comment[:250]}")
	except Exception:
		recent_entries = []

	helpdesk_summary = ""
	try:
		link = HelpDeskTicketLink.query.filter_by(ticket_id=ticket.id).first()
		if link:
			insight = HelpDeskAiInsight.query.filter_by(
				engine_ticket_id=link.engine_ticket_id
			).first()
			if insight and (insight.summary_text or "").strip():
				helpdesk_summary = insight.summary_text.strip()[:800]
	except Exception:
		helpdesk_summary = ""

	return {
		"ticket_id": ticket.id,
		"title": (ticket.title or "").strip()[:200],
		"description": (ticket.description or "").strip()[:1200],
		"client_name": client_name[:200],
		"service_name": service_name[:120],
		"in_progress_started_at": started_local.strftime("%Y-%m-%dT%H:%M") if started_local else None,
		"started_dt": started_local,
		"recent_entries": recent_entries,
		"helpdesk_summary": helpdesk_summary,
		"now_str": now_brasilia.strftime("%Y-%m-%dT%H:%M"),
		"weekday_pt": _WEEKDAYS_PT[now_brasilia.weekday()],
	}


def _build_user_prompt(
	prompt: str,
	ctx: dict[str, Any],
	*,
	has_audio: bool,
	mode: str,
) -> str:
	parts = [
		f"Data/hora atual de referência (Brasília): {ctx['now_str']} ({ctx['weekday_pt']})",
		f"Modo do apontamento: {'encerramento de sessão' if mode == 'stop' else 'inclusão de apontamento'}",
		f"Ticket #{ctx['ticket_id']}: {ctx['title'] or '(sem título)'}",
	]
	if ctx["client_name"]:
		parts.append(f"Cliente: {ctx['client_name']}")
	if ctx["service_name"]:
		parts.append(f"Categoria/Serviço: {ctx['service_name']}")
	if ctx["in_progress_started_at"]:
		parts.append(f"Sessão em andamento iniciada em: {ctx['in_progress_started_at']}")
	if ctx["description"]:
		parts.append(f"Descrição do ticket:\n{ctx['description']}")
	if ctx["helpdesk_summary"]:
		parts.append(f"Resumo da conversa vinculada:\n{ctx['helpdesk_summary']}")
	if ctx["recent_entries"]:
		parts.append("Apontamentos anteriores do ticket:\n" + "\n".join(ctx["recent_entries"]))

	parts.append("")
	if prompt:
		parts.append(f"Relato em texto do técnico:\n{prompt}")
	if has_audio:
		parts.append(
			"O técnico também enviou um áudio anexo com o relato. "
			"Considere o áudio (e o texto, se houver) para gerar o apontamento e extrair o tempo."
		)
	parts.append(
		"Gere o JSON estruturado com comment, transcript, duration_minutes, "
		"explicit_start_time, explicit_end_time e time_source."
	)
	return "\n".join(parts)


def _response_text(response: Any) -> str:
	try:
		text = response.text
		if text:
			return str(text).strip()
	except Exception:
		pass
	parsed = getattr(response, "parsed", None)
	if isinstance(parsed, dict):
		return json.dumps(parsed, ensure_ascii=False)
	try:
		for candidate in getattr(response, "candidates", None) or []:
			content = getattr(candidate, "content", None)
			chunks: list[str] = []
			for part in getattr(content, "parts", None) or []:
				part_text = getattr(part, "text", None)
				if part_text:
					chunks.append(str(part_text))
			if chunks:
				return "".join(chunks).strip()
	except Exception:
		pass
	return ""


def _audio_part(audio_bytes: bytes, mime_type: str) -> Any:
	try:
		from google.genai import types

		return types.Part.from_bytes(data=audio_bytes, mime_type=mime_type)
	except Exception:
		import base64

		return {
			"inline_data": {
				"mime_type": mime_type,
				"data": base64.b64encode(audio_bytes).decode("ascii"),
			}
		}


def _call_gemini(
	contents: Any,
	*,
	use_schema: bool,
) -> Any:
	client = get_client()
	config: dict[str, Any] = {
		"system_instruction": SYSTEM_INSTRUCTION,
		"response_mime_type": "application/json",
		"temperature": 0.25,
		"http_options": {"timeout": TIME_ENTRY_AI_TIMEOUT_MS},
	}
	if use_schema:
		config["response_json_schema"] = TIME_ENTRY_JSON_SCHEMA
	return client.models.generate_content(
		model=generation_model(),
		contents=contents,
		config=config,
	)


def _parse_json_response(text: str) -> dict[str, Any]:
	cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", (text or "").strip(), flags=re.I)
	try:
		data = json.loads(cleaned)
	except json.JSONDecodeError as exc:
		raise TimeEntryAIGenerationError("A IA retornou uma resposta inválida.") from exc
	if not isinstance(data, dict):
		raise TimeEntryAIGenerationError("Formato de resposta da IA inesperado.")
	return data


def generate_time_entry_draft(
	ticket: Ticket,
	prompt: str = "",
	*,
	audio_bytes: bytes | None = None,
	audio_mime: str | None = None,
	mode: str = "add",
	now_brasilia: datetime | None = None,
) -> dict[str, Any]:
	"""Gera rascunho estruturado de apontamento (comentário + janela de tempo) via Gemini."""
	clean_prompt = (prompt or "").strip()[:MAX_PROMPT_CHARS]
	has_audio = bool(audio_bytes)

	if not has_audio and len(clean_prompt) < MIN_PROMPT_LEN:
		raise TimeEntryAIGenerationError(
			f"Descreva o que foi executado com pelo menos {MIN_PROMPT_LEN} caracteres ou grave um áudio."
		)
	if has_audio:
		if len(audio_bytes or b"") > MAX_AUDIO_BYTES:
			raise TimeEntryAIGenerationError("O áudio excede o tamanho máximo de 15 MB.")
		normalized_mime = normalize_audio_mime(audio_mime)
		if not normalized_mime:
			raise TimeEntryAIGenerationError("Formato de áudio não suportado.")
	else:
		normalized_mime = ""

	if not api_key():
		raise TimeEntryAIConfigError(
			"GEMINI_API_KEY não configurada. Defina a chave em Configurações → IA."
		)

	if now_brasilia is None:
		ref_now = get_brasilia_now().replace(tzinfo=None)
	elif now_brasilia.tzinfo is not None:
		ref_now = _to_brasilia_naive(now_brasilia) or now_brasilia.replace(tzinfo=None)
	else:
		ref_now = now_brasilia
	ctx = _collect_ticket_context(ticket, ref_now)
	user_prompt = _build_user_prompt(clean_prompt, ctx, has_audio=has_audio, mode=mode)

	if has_audio and audio_bytes:
		contents: Any = [user_prompt, _audio_part(audio_bytes, normalized_mime)]
	else:
		contents = user_prompt

	text = ""
	last_error: Exception | None = None
	for use_schema in (True, False):
		try:
			response = _call_gemini(contents, use_schema=use_schema)
			text = _response_text(response)
			if text:
				break
			last_error = TimeEntryAIGenerationError("A IA retornou uma resposta vazia.")
		except GeminiConfigError as exc:
			raise TimeEntryAIConfigError(str(exc)) from exc
		except Exception as exc:
			last_error = exc
			continue

	if not text:
		raise TimeEntryAIGenerationError(
			f"Falha ao consultar o Gemini: {last_error}" if last_error else "A IA retornou uma resposta vazia."
		)

	raw = _parse_json_response(text)
	comment = _clean_comment(raw.get("comment"))
	if not comment:
		raise TimeEntryAIGenerationError(
			"A IA não conseguiu gerar a descrição do apontamento. Tente detalhar o que foi executado."
		)

	transcript = _clean_comment(raw.get("transcript")) if has_audio else ""
	window = _resolve_time_window(
		raw,
		now_brasilia=ref_now,
		in_progress_started_at=ctx["started_dt"],
		mode=mode,
	)

	return {
		"comment": comment,
		"transcript": transcript or None,
		**window,
	}
