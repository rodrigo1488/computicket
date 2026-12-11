"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { PrimaryButton, UnderlineField } from "@/components/ui/UnderlineField";
import { asItems, flask, type PageRes } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatBRL, parseMoney } from "@/lib/format";

type AdditionalSuggestion = {
  id: number;
  name: string;
  description?: string;
  hourly_rate: number;
  is_additional?: boolean;
};

function parseDescriptionParts(text: string): string[] {
  return text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function formatMoneyInput(amount: number): string {
  const safe = Math.max(0, Math.round(amount * 100) / 100);
  if (safe === 0) return "";
  return safe.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function AdditionalServiceDialog({
  open,
  onClose,
  ticketId,
  initial,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  ticketId: number;
  initial?: { id?: number; description: string; value: number };
  onSaved: () => void;
}) {
  const qc = useQueryClient();
  const [description, setDescription] = useState(initial?.description || "");
  const [value, setValue] = useState(
    initial?.value != null ? initial.value.toLocaleString("pt-BR", { minimumFractionDigits: 2 }) : "",
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  // Cadastro rápido de nova sugestão de serviço adicional
  const [addingSuggestion, setAddingSuggestion] = useState(false);
  const [newSuggestionName, setNewSuggestionName] = useState("");
  const [newSuggestionValue, setNewSuggestionValue] = useState("");
  const [suggestionError, setSuggestionError] = useState("");

  useEffect(() => {
    if (!open) return;
    setDescription(initial?.description || "");
    setValue(
      initial?.value != null ? initial.value.toLocaleString("pt-BR", { minimumFractionDigits: 2 }) : "",
    );
    setError("");
    setAddingSuggestion(false);
    setNewSuggestionName("");
    setNewSuggestionValue("");
    setSuggestionError("");
  }, [open, initial]);

  const suggestionsQuery = useQuery({
    queryKey: ["services", "additional"],
    queryFn: () =>
      flask.get<PageRes<AdditionalSuggestion> | AdditionalSuggestion[]>(
        "/api/web/services?is_additional=true&per_page=200",
      ),
    enabled: open,
  });

  const suggestions = asItems(suggestionsQuery.data);
  const currentParts = parseDescriptionParts(description);
  const currentPartsLower = new Set(currentParts.map((p) => p.toLowerCase()));

  const toggleSuggestion = (item: AdditionalSuggestion) => {
    const label = item.name.trim();
    if (!label) return;
    const lower = label.toLowerCase();
    const exists = currentPartsLower.has(lower);
    const currentAmount = value.trim() ? parseMoney(value.startsWith("R$") ? value : `R$ ${value}`) : 0;
    const rate = Number(item.hourly_rate || 0);

    if (exists) {
      const nextParts = currentParts.filter((p) => p.toLowerCase() !== lower);
      setDescription(nextParts.join(", "));
      if (rate > 0) {
        setValue(formatMoneyInput(Math.max(0, currentAmount - rate)));
      }
    } else {
      const nextParts = [...currentParts, label];
      setDescription(nextParts.join(", "));
      if (rate > 0) {
        setValue(formatMoneyInput(currentAmount + rate));
      }
    }
  };

  const createSuggestion = useMutation({
    mutationFn: async () => {
      const name = newSuggestionName.trim();
      if (!name) throw new Error("Informe o nome da sugestão.");
      const rate = newSuggestionValue.trim()
        ? parseMoney(newSuggestionValue.startsWith("R$") ? newSuggestionValue : `R$ ${newSuggestionValue}`)
        : 0;
      return flask.post<AdditionalSuggestion>("/api/web/services", {
        name,
        description: "",
        hourly_rate: rate,
        is_additional: true,
      });
    },
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: ["services"] });
      setNewSuggestionName("");
      setNewSuggestionValue("");
      setSuggestionError("");
      setAddingSuggestion(false);
      if (created?.name) {
        toggleSuggestion(created);
      }
    },
    onError: (e) => {
      setSuggestionError(e instanceof Error ? e.message : "Erro ao cadastrar sugestão");
    },
  });

  const save = async () => {
    setError("");
    setSaving(true);
    try {
      const payload = { description: description.trim(), value: parseMoney(value.startsWith("R$") ? value : `R$ ${value}`) };
      if (initial?.id) {
        await flask.patch(`/tickets/api/${ticketId}/addons/${initial.id}`, payload);
      } else {
        await flask.post(`/tickets/api/${ticketId}/addons`, payload);
      }
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro ao salvar");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Serviço adicional">
      <div className="space-y-5">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium tracking-[0.08em] text-muted uppercase">
              Sugestões
            </span>
            <button
              type="button"
              onClick={() => {
                setSuggestionError("");
                setAddingSuggestion((v) => !v);
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-brand hover:bg-wash"
            >
              {addingSuggestion ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              {addingSuggestion ? "Cancelar" : "Nova sugestão"}
            </button>
          </div>

          {addingSuggestion ? (
            <div className="space-y-3 rounded-xl border border-line bg-canvas/60 p-3">
              <UnderlineField
                label="Nome da sugestão"
                value={newSuggestionName}
                onChange={setNewSuggestionName}
                placeholder="Ex.: Deslocamento, Manutenção, Verificação"
              />
              <UnderlineField
                label="Valor sugerido (opcional)"
                value={newSuggestionValue}
                onChange={setNewSuggestionValue}
                placeholder="R$ 0,00"
              />
              {suggestionError ? <p className="text-xs text-open">{suggestionError}</p> : null}
              <button
                type="button"
                disabled={createSuggestion.isPending || !newSuggestionName.trim()}
                onClick={() => createSuggestion.mutate()}
                className="w-full rounded-lg bg-inverse px-3 py-2 text-xs font-medium text-on-inverse disabled:opacity-40"
              >
                {createSuggestion.isPending ? "Cadastrando…" : "Cadastrar sugestão"}
              </button>
            </div>
          ) : null}

          {suggestionsQuery.isLoading ? (
            <p className="text-xs text-muted">Carregando sugestões…</p>
          ) : suggestions.length ? (
            <div className="flex flex-wrap gap-1.5">
              {suggestions.map((item) => {
                const selected = currentPartsLower.has(item.name.trim().toLowerCase());
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => toggleSuggestion(item)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                      selected
                        ? "border-brand bg-progress-bg text-brand"
                        : "border-line bg-canvas/60 text-ink hover:bg-wash",
                    )}
                  >
                    {selected ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3 text-muted" />}
                    <span>{item.name}</span>
                    {Number(item.hourly_rate || 0) > 0 ? (
                      <span className="text-[11px] opacity-75">· {formatBRL(item.hourly_rate)}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-muted">
              Nenhuma sugestão cadastrada ainda. Clique em &ldquo;Nova sugestão&rdquo; ou cadastre em /servicos com a opção Adicional.
            </p>
          )}
        </div>

        <UnderlineField
          label="Descrição"
          value={description}
          onChange={setDescription}
          placeholder="Ex.: Deslocamento, Manutenção, Verificação"
        />
        <UnderlineField
          label="Valor"
          value={value}
          onChange={setValue}
          placeholder="R$ 0,00"
        />
        {error ? <p className="text-sm text-open">{error}</p> : null}
        <PrimaryButton onClick={save} disabled={saving || !description.trim()}>
          Salvar
        </PrimaryButton>
      </div>
    </Modal>
  );
}
