"use client";

import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { PrimaryButton, UnderlineField } from "@/components/ui/UnderlineField";
import { MarkdownEditor } from "@/components/knowledge/MarkdownEditor";
import { flask } from "@/lib/api";
import type { TimeEntry } from "@/lib/format";
import { TicketImagePicker } from "@/components/tickets/TicketImages";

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

type TicketTimes = {
  id?: number;
  in_progress_started_at?: string | null;
  created_at_input?: string | null;
  helpdesk_linked_at?: string | null;
};

export function TimeEntryDialog({
  open,
  onClose,
  ticketId,
  mode,
  entry,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  ticketId: number;
  mode: "stop" | "add" | "edit";
  entry?: TimeEntry | null;
  onSaved: () => void;
}) {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [comment, setComment] = useState("");
  const [images, setImages] = useState<File[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [loadingTimes, setLoadingTimes] = useState(false);
  const loadGeneration = useRef(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const generation = ++loadGeneration.current;
    const requestedTicketId = ticketId;
    const now = localDatetime(new Date());
    setError("");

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
        if (isCurrent()) {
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
  }, [open, mode, ticketId, entry]);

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

  return (
    <Modal open={open} onClose={onClose} title={title} wide>
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <UnderlineField label="Início" type="datetime-local" value={start} onChange={setStart} />
          <UnderlineField label="Fim" type="datetime-local" value={end} onChange={setEnd} />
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
            disabled={saving}
            placeholder="O que foi feito nesta sessão (suporta **negrito**, *itálico*, listas, checklist…)"
            ariaLabel="Descrição do apontamento em Markdown"
          />
        </div>
        {mode !== "edit" ? <TicketImagePicker files={images} onChange={setImages} disabled={saving} /> : null}
        {loadingTimes ? <p className="text-xs text-muted">Carregando horários…</p> : null}
        {error ? <p className="text-sm text-open">{error}</p> : null}
        <PrimaryButton onClick={() => void save()} disabled={saving || loadingTimes}>
          {saveLabel}
        </PrimaryButton>
      </div>
    </Modal>
  );
}
