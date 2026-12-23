"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { PageTitle } from "@/components/layout/AppShell";
import { DataTable } from "@/components/ui/DataTable";
import { Modal } from "@/components/ui/Modal";
import { Pagination } from "@/components/ui/Pagination";
import { EditAction, RowActions } from "@/components/ui/RowActions";
import { PrimaryButton, UnderlineField } from "@/components/ui/UnderlineField";
import { CardsView, EntityCard, useViewMode, ViewModeToggle } from "@/components/ui/ViewMode";
import { flask, type PageRes } from "@/lib/api";
import { formatBRL } from "@/lib/format";
import { useColFilters } from "@/lib/use-col-filters";

type S = {
  id: number;
  name: string;
  description: string;
  hourly_rate: number;
  is_additional?: boolean;
  is_routine?: boolean;
};

export default function ServicosPage() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<S | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    name: "",
    description: "",
    hourly_rate: "",
    is_additional: false,
    is_routine: false,
  });
  const [formError, setFormError] = useState("");
  const [viewMode, setViewMode] = useViewMode("computicket.servicos.viewMode");
  const { colQuery, colFilters, onFiltersChange } = useColFilters();

  useEffect(() => setPage(1), [q, colFilters]);

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ["services", q, page, colQuery],
    queryFn: () =>
      flask.get<PageRes<S>>(`/api/web/services?q=${encodeURIComponent(q)}&page=${page}&per_page=25${colQuery}`),
    placeholderData: (previousData) => previousData,
  });

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        name: form.name.trim(),
        description: form.description,
        hourly_rate: Number(form.hourly_rate.replace(",", ".")) || 0,
        is_additional: form.is_additional,
        is_routine: form.is_routine,
      };
      if (!payload.name) throw new Error("Nome é obrigatório");
      if (creating) return flask.post("/api/web/services", payload);
      if (!edit) throw new Error("Nenhum serviço selecionado");
      return flask.patch(`/api/web/services/${edit.id}`, payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["services"] });
      setEdit(null);
      setCreating(false);
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : "Erro ao salvar"),
  });

  const renderServiceActions = (s: S) => (
    <RowActions key={s.id}>
      <EditAction
        onClick={() => {
          setForm({
            name: s.name,
            description: s.description || "",
            hourly_rate: String(s.hourly_rate ?? ""),
            is_additional: Boolean(s.is_additional),
            is_routine: Boolean(s.is_routine),
          });
          setFormError("");
          setCreating(false);
          setEdit(s);
        }}
      />
    </RowActions>
  );

  return (
    <div>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <PageTitle className="mb-0">Serviços</PageTitle>
        <div className="flex flex-wrap items-center gap-2">
          <ViewModeToggle value={viewMode} onChange={setViewMode} />
          <button
            type="button"
            onClick={() => {
              setForm({ name: "", description: "", hourly_rate: "", is_additional: false, is_routine: false });
              setFormError("");
              setCreating(true);
              setEdit(null);
            }}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-inverse px-4 text-sm font-medium text-on-inverse"
          >
            <Plus className="h-4 w-4" />
            Novo serviço
          </button>
        </div>
      </div>
      {viewMode === "table" ? (
        <DataTable
          id="servicos"
          loading={isLoading}
          refreshing={isFetching}
          searchPlaceholder="Buscar por nome, descrição…"
          searchValue={q}
          onSearch={setQ}
          onFiltersChange={onFiltersChange}
          columns={["Nome", "Descrição", "Tipo", "Valor", "Ações"]}
          rows={(data?.items || []).map((s) => [
            s.name,
            s.description || "—",
            <div key={`type-${s.id}`} className="flex flex-wrap items-center gap-1.5">
              <span
                className={
                  s.is_additional
                    ? "inline-flex rounded-full bg-progress-bg px-2.5 py-0.5 text-xs font-medium text-brand"
                    : "inline-flex rounded-full bg-wash px-2.5 py-0.5 text-xs font-medium text-muted"
                }
              >
                {s.is_additional ? "Adicional" : "Padrão"}
              </span>
              {s.is_routine ? (
                <span className="inline-flex rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                  Rotineiro (não contabiliza)
                </span>
              ) : null}
            </div>,
            formatBRL(s.hourly_rate),
            renderServiceActions(s),
          ])}
        />
      ) : (
        <CardsView
          items={data?.items || []}
          loading={isLoading}
          refreshing={isFetching}
          searchPlaceholder="Buscar por nome, descrição…"
          searchValue={q}
          onSearch={setQ}
          empty="Nenhum serviço encontrado"
          keyExtractor={(s) => s.id}
          renderCard={(s) => (
            <EntityCard
              headerLeft={
                <span className="flex flex-wrap items-center gap-2 text-xs font-semibold text-muted">
                  <span>#{s.id}</span>
                  <span
                    className={
                      s.is_additional
                        ? "rounded-full bg-progress-bg px-2 py-0.5 text-[11px] font-medium text-brand"
                        : "rounded-full bg-wash px-2 py-0.5 text-[11px] font-medium text-muted"
                    }
                  >
                    {s.is_additional ? "Adicional" : "Padrão"}
                  </span>
                  {s.is_routine ? (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                      Rotineiro
                    </span>
                  ) : null}
                </span>
              }
              actions={renderServiceActions(s)}
              title={s.name}
              subtitle={s.description || "Sem descrição"}
              footer={
                <>
                  <span>{s.is_additional ? "Valor sugerido" : "Valor hora"}</span>
                  <span className="font-semibold text-ink">{formatBRL(s.hourly_rate)}</span>
                </>
              }
            />
          )}
        />
      )}
      <Pagination page={data?.page || page} perPage={data?.per_page || 25} total={data?.total || 0} onPage={setPage} />

      <Modal
        open={!!edit || creating}
        onClose={() => {
          setEdit(null);
          setCreating(false);
        }}
        title={creating ? "Novo serviço" : "Editar serviço"}
      >
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <UnderlineField label="Nome" value={form.name} onChange={(v) => setForm((f) => ({ ...f, name: v }))} />
          <UnderlineField
            label="Descrição"
            value={form.description}
            onChange={(v) => setForm((f) => ({ ...f, description: v }))}
          />
          <UnderlineField
            label={form.is_additional ? "Valor sugerido (R$)" : "Valor hora (R$)"}
            value={form.hourly_rate}
            onChange={(v) => setForm((f) => ({ ...f, hourly_rate: v }))}
            placeholder="0,00"
          />
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-canvas/50 p-3">
            <input
              type="checkbox"
              checked={form.is_additional}
              onChange={(e) => setForm((f) => ({ ...f, is_additional: e.target.checked }))}
              className="mt-0.5 h-4 w-4 accent-brand"
            />
            <span className="text-sm">
              <span className="block font-medium text-ink">Serviço adicional</span>
              <span className="block text-xs text-muted">
                Aparece como sugestão em Serviços adicionais e não é listado na abertura do ticket.
              </span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-canvas/50 p-3">
            <input
              type="checkbox"
              checked={form.is_routine}
              onChange={(e) => setForm((f) => ({ ...f, is_routine: e.target.checked }))}
              className="mt-0.5 h-4 w-4 accent-brand"
            />
            <span className="text-sm">
              <span className="block font-medium text-ink">Atividade rotineira (não contabiliza)</span>
              <span className="block text-xs text-muted">
                Ex.: ir ao banco, receber uma notinha. Quando for o serviço principal de um ticket finalizado, ele não entra nos relatórios, rankings ou contadores.
              </span>
            </span>
          </label>
          {formError ? <p className="text-sm text-open">{formError}</p> : null}
          <PrimaryButton type="submit" disabled={save.isPending}>
            {save.isPending ? "Salvando…" : "Salvar"}
          </PrimaryButton>
        </form>
      </Modal>
    </div>
  );
}
