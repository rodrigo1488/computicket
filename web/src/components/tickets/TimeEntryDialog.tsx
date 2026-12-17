"use client";

import { LoaderCircle, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import {
  ComposerMicButton,
  ComposerRecordingBar,
  audioRecorderErrorMessage,
  useAudioRecorder,
} from "@/components/ui/ComposerAudioRecorder";
import { PrimaryButton, UnderlineField } from "@/components/ui/UnderlineField";
import { MarkdownEditor } from "@/components/knowledge/MarkdownEditor";
import { flask } from "@/lib/api";
import type { TimeEntry } from "@/lib/format";
import { TicketImagePicker } from "@/components/tickets/TicketImages";

const MIN_AI_PROMPT_LEN = 5;

function pad(n: number) {
  return String(n).padStart(2, "0");
}

/** Valor para input datetime-local: YYYY-MM-DDTHH:mm (fuso local) */
function localDatetime(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Normaliza ISO / datetime-local para YYYY-MM-DDTHH:mm */
function toDatetimeLocal(value: string) {
  const text = (value || "").trim();
  if (!text) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(text);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return "";
  return localDatetime(new Date(parsed));
}

function formatDurationRange(start: string, end: string): string | null {
  if (!start || !end) return null;
  const s = Date.parse(start);
  const e = Date.parse(end);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null;
  const totalMinutes = Math.round((e - s) / 60000);
  if (totalMinutes <= 0) return null;
  if (totalMinutes < 60) return `${totalMinutes}min`;
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

type TicketTimes = {
  id?: number;
  in_progress_started_at?: string | null;
  created_at_input?: string | null;
  helpdesk_linked_at?: string | null;
};

type TimeEntryAiDraft = {
  comment: string;
  transcript?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  duration_minutes?: number | null;
  hours_label?: string | null;
  time_detected?: boolean;
  time_note?: string | null;
};

type TimeEntryAiRes = {
  success?: boolean;
  data?: TimeEntryAiDraft;
  error?: string;
};

export function TimeEntryDialog({
  open,
  onClose,
  ticketId,
  mode,
  entry,
  initialAiOpen = false,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  ticketId: number;
  mode: "stop" | "add" | "edit";
  entry?: TimeEntry | null;
  initialAiOpen?: boolean;
  onSaved: () => void;
}) {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [comment, setComment] = useState("");
  const [images, setImages] = useState<File[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [loadingTimes, setLoadingTimes] = useState(false);

  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState("");
  const [aiFeedback, setAiFeedback] = useState("");
  const [aiTimeWarning, setAiTimeWarning] = useState("");
  const [aiTranscript, setAiTranscript] = useState("");

  const loadGeneration = useRef(0);
  const aiAppliedTimesRef = useRef(false);
  const aiTextareaRef = useRef<HTMLTextAreaElement>(null);

  const generateRef = useRef<(audioFile?: File) => Promise<void>>(async () => {});
  const recorder = useAudioRecorder({
    onAutoStop: (file) => {
      void generateRef.current(file);
    },
  });
  const recorderCancelRef = useRef(recorder.cancel);
  recorderCancelRef.current = recorder.cancel;

  useEffect(() => {
    if (!open) {
      recorderCancelRef.current();
      return;
    }
    let cancelled = false;
    const generation = ++loadGeneration.current;
    const requestedTicketId = ticketId;
    const now = localDatetime(new Date());

    setError("");
    setAiOpen(Boolean(initialAiOpen));
    setAiPrompt("");
    setAiBusy(false);
    setAiError("");
    setAiFeedback("");
    setAiTimeWarning("");
    setAiTranscript("");
    aiAppliedTimesRef.current = false;

    if (mode === "edit" && entry) {
      setStart(toDatetimeLocal(entry.start_time_input || "") || now);
      setEnd(toDatetimeLocal(entry.end_time_input || "") || now);
      setComment(entry.comment || "");
      setImages([]);
      setLoadingTimes(false);
      return () => {
        cancelled = true;
      };
    }

    setEnd(now);
    setStart(now);
    setComment(mode === "stop" ? "Encerrado pelo botão" : "");
    setImages([]);
    setLoadingTimes(true);

    const isCurrent = () =>
      !cancelled && generation === loadGeneration.current && requestedTicketId === ticketId;

    void flask
      .get<TicketTimes>(`/tickets/api/${requestedTicketId}?_=${generation}`)
      .then((ticket) => {
        if (!isCurrent()) return;
        if (ticket.id != null && ticket.id !== requestedTicketId) return;
        if (aiAppliedTimesRef.current) return;
        if (mode === "stop" && ticket.in_progress_started_at) {
          setStart(toDatetimeLocal(ticket.in_progress_started_at) || now);
        } else if (mode === "add" && ticket.helpdesk_linked_at) {
          setStart(toDatetimeLocal(ticket.helpdesk_linked_at) || now);
        } else {
          setStart(now);
        }
        setEnd(now);
      })
      .catch(() => {
        if (isCurrent() && !aiAppliedTimesRef.current) {
          setStart(now);
          setEnd(now);
        }
      })
      .finally(() => {
        if (isCurrent()) setLoadingTimes(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, mode, ticketId, entry, initialAiOpen]);

  useEffect(() => {
    if (!open || !aiOpen) return;
    const t = window.setTimeout(() => aiTextareaRef.current?.focus(), 50);
    return () => window.clearTimeout(t);
  }, [open, aiOpen]);

  const title =
    mode === "stop" ? "Encerrar sessão" : mode === "edit" ? "Editar apontamento" : "Incluir apontamento";
  const saveLabel =
    saving
      ? "Salvando…"
      : mode === "stop"
        ? "Encerrar e apontar"
        : mode === "edit"
          ? "Salvar alterações"
          : "Registrar apontamento";

  const durationBadge = useMemo(() => formatDurationRange(start, end), [start, end]);

  const generateWithAi = async (audioFile?: File) => {
    if (aiBusy || saving) return;
    const text = aiPrompt.trim();
    if (!audioFile && text.length < MIN_AI_PROMPT_LEN) {
      setAiError(`Descreva o que foi feito (mínimo ${MIN_AI_PROMPT_LEN} caracteres) ou grave um áudio.`);
      return;
    }

    setAiError("");
    setAiFeedback("");
    setAiTimeWarning("");
    setAiTranscript("");
    setError("");
    setAiBusy(true);

    try {
      let body: FormData | { prompt: string; mode: string };
      if (audioFile) {
        const form = new FormData();
        form.append("audio", audioFile);
        if (text) form.append("prompt", text);
        form.append("mode", mode === "stop" ? "stop" : "add");
        body = form;
      } else {
        body = { prompt: text, mode: mode === "stop" ? "stop" : "add" };
      }

      const res = await flask.post<TimeEntryAiRes>(`/tickets/api/${ticketId}/time-entries/ai`, body);
      const draft = res.data;
      if (!draft?.comment) {
        throw new Error("A IA não retornou uma descrição utilizável.");
      }

      setComment(draft.comment);
      if (draft.transcript) {
        setAiTranscript(draft.transcript);
        if (!text) setAiPrompt(draft.transcript);
      }

      const nextStart = draft.start_time ? toDatetimeLocal(draft.start_time) : "";
      const nextEnd = draft.end_time ? toDatetimeLocal(draft.end_time) : "";
      if (nextStart && nextEnd) {
        aiAppliedTimesRef.current = true;
        setStart(nextStart);
        setEnd(nextEnd);
      }

      if (draft.time_detected && nextStart && nextEnd) {
        setAiFeedback(
          `Campos preenchidos com IA${draft.hours_label ? ` (${draft.hours_label})` : ""}. Revise e clique em "${mode === "stop" ? "Encerrar e apontar" : mode === "edit" ? "Salvar alterações" : "Registrar apontamento"}".`,
        );
      } else {
        setAiFeedback("Descrição preenchida com IA.");
        setAiTimeWarning(draft.time_note || "Tempo não informado no relato — confira Início e Fim.");
      }
    } catch (e) {
      setAiError(
        e instanceof Error
          ? e.message
          : "Não foi possível gerar o apontamento. Confira a chave Gemini em Configurações → IA.",
      );
    } finally {
      setAiBusy(false);
    }
  };
  generateRef.current = generateWithAi;

  const startRecording = async () => {
    setAiError("");
    try {
      await recorder.start();
    } catch (e) {
      setAiError(audioRecorderErrorMessage(e));
    }
  };

  const stopAndGenerateAudio = async () => {
    const file = await recorder.stop();
    if (file) {
      await generateWithAi(file);
    } else {
      setAiError("Gravação muito curta. Tente falar novamente.");
    }
  };

  const save = async () => {
    setError("");
    if (!start || !end) {
      setError("Informe horário inicial e final.");
      return;
    }
    if (start > end) {
      setError("Horário final deve ser após o início.");
      return;
    }
    setSaving(true);
    try {
      if (mode === "edit" && entry) {
        await flask.patch(`/tickets/api/${ticketId}/time-entries/${entry.id}`, {
          start_time: start,
          end_time: end,
          comment: comment.trim(),
        });
      } else {
        const body = new FormData();
        body.append("start_time", start);
        body.append("end_time", end);
        body.append("comment", comment.trim() || (mode === "stop" ? "Encerrado pelo botão" : ""));
        images.forEach((file) => body.append("images", file));
        if (mode === "stop") {
          await flask.post(`/tickets/api/${ticketId}/stop`, body);
        } else {
          await flask.post(`/tickets/${ticketId}/apontar`, body);
        }
      }
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro ao salvar apontamento");
    } finally {
      setSaving(false);
    }
  };

  const busy = saving || aiBusy;

  return (
    <Modal open={open} onClose={busy ? () => undefined : onClose} title={title} wide>
      <div className="space-y-5">
        <div className="rounded-xl border border-line bg-wash/60 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-navy">
              <Sparkles className="h-3.5 w-3.5 text-brand" />
              Preencher com IA
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => setAiOpen((prev) => !prev)}
              className="text-xs font-medium text-brand hover:underline disabled:opacity-50"
            >
              {aiOpen ? "Ocultar" : "Descrever ou gravar áudio"}
            </button>
          </div>

          {aiOpen ? (
            <div className="mt-3 space-y-3">
              <p className="text-xs text-muted">
                Descreva por cima o que foi executado e informe o tempo gasto (ex.: &ldquo;configurei impressora fiscal e
                testei cupom, levei 45 min&rdquo; ou &ldquo;das 14h às 15h30&rdquo;). Você também pode gravar um áudio.
              </p>

              {recorder.recording ? (
                <div className="rounded-lg border border-line bg-surface px-3 py-2">
                  <ComposerRecordingBar
                    elapsedMs={recorder.elapsedMs}
                    sending={aiBusy}
                    onCancel={recorder.cancel}
                    onSend={() => void stopAndGenerateAudio()}
                  />
                </div>
              ) : (
                <>
                  <textarea
                    ref={aiTextareaRef}
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                        e.preventDefault();
                        void generateWithAi();
                      }
                    }}
                    rows={3}
                    disabled={busy}
                    placeholder="Ex: atualizei o PDV no caixa 2, ajustei porta COM3 da impressora e emiti NFC-e de teste, levei 1h15"
                    className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted disabled:opacity-60"
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {recorder.supported ? (
                        <ComposerMicButton disabled={busy} onClick={() => void startRecording()} />
                      ) : null}
                      <a href="/configuracoes?tab=ia" className="text-xs text-muted hover:text-ink">
                        Configurar Gemini
                      </a>
                    </div>
                    <button
                      type="button"
                      disabled={busy || aiPrompt.trim().length < MIN_AI_PROMPT_LEN}
                      onClick={() => void generateWithAi()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-inverse px-3.5 py-2 text-xs font-medium text-on-inverse disabled:opacity-45"
                    >
                      {aiBusy ? (
                        <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      {aiBusy ? "Gerando…" : "Gerar apontamento"}
                    </button>
                  </div>
                </>
              )}

              {aiTranscript ? (
                <p className="rounded-lg bg-surface px-2.5 py-1.5 text-xs text-muted">
                  <span className="font-medium text-ink">Áudio transcrito:</span> {aiTranscript}
                </p>
              ) : null}
              {aiFeedback ? <p className="text-xs font-medium text-done">{aiFeedback}</p> : null}
              {aiTimeWarning ? <p className="text-xs text-open">{aiTimeWarning}</p> : null}
              {aiError ? <p className="text-xs text-open">{aiError}</p> : null}
            </div>
          ) : null}
        </div>

        <div>
          <div className="grid gap-4 sm:grid-cols-2">
            <UnderlineField label="Início" type="datetime-local" value={start} onChange={setStart} />
            <UnderlineField label="Fim" type="datetime-local" value={end} onChange={setEnd} />
          </div>
          {durationBadge ? (
            <p className="mt-1.5 text-xs text-muted">
              Duração calculada: <span className="font-medium text-ink">{durationBadge}</span>
            </p>
          ) : null}
        </div>

        <div className="block space-y-2">
          <span className="block text-[11px] font-medium tracking-[0.08em] text-muted uppercase">
            Descrição (Markdown)
          </span>
          <MarkdownEditor
            compact
            enableImageUpload={false}
            value={comment}
            onChange={setComment}
            disabled={busy}
            placeholder="O que foi feito nesta sessão (suporta **negrito**, *itálico*, listas, checklist…)"
            ariaLabel="Descrição do apontamento em Markdown"
          />
        </div>
        {mode !== "edit" ? <TicketImagePicker files={images} onChange={setImages} disabled={busy} /> : null}
        {loadingTimes ? <p className="text-xs text-muted">Carregando horários…</p> : null}
        {error ? <p className="text-sm text-open">{error}</p> : null}
        <PrimaryButton onClick={() => void save()} disabled={busy || loadingTimes}>
          {saveLabel}
        </PrimaryButton>
      </div>
    </Modal>
  );
}
