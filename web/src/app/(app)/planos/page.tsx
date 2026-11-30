"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { PageTitle } from "@/components/layout/AppShell";
import { DataTable, Kpi } from "@/components/ui/DataTable";
import { Modal } from "@/components/ui/Modal";
import { Pagination } from "@/components/ui/Pagination";
import { EditAction, RowActions, ViewAction } from "@/components/ui/RowActions";
import { PrimaryButton, UnderlineField } from "@/components/ui/UnderlineField";
import { CardsView, EntityCard, useViewMode, ViewModeToggle } from "@/components/ui/ViewMode";
import { flask } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatBRL } from "@/lib/format";
import { useColFilters } from "@/lib/use-col-filters";

type PlanItem = {
  id: number;
  name: string;
  description?: string;
  monthly_hours?: number;
  additional_hour_rate?: number;
  monthly_value?: number;
  setup_fee?: number;
  priority_text?: string;
  sla_text?: string;
  support_types?: string[];
  is_active: boolean;
  is_featured?: boolean;
};

type Sys = {
  id: number;
  name: string;
  description: string;
  version?: string;
  company?: string;
  is_active: boolean;
  plans_count: number;
  plans?: PlanItem[];
};

type Plans = {
  total_plans: number;
  active_client_plans: number;
  items?: Sys[];
  systems?: Sys[];
  total?: number;
  page?: number;
  per_page?: number;
};

export default function PlanosPage() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<Sys | null>(null);
  const [viewId, setViewId] = useState<number | null>(null);
  const [form, setForm] = useState({ name: "", description: "", version: "", company: "", is_active: true });
  const [formError, setFormError] = useState("");
  const [viewMode, setViewMode] = useViewMode("computicket.planos.viewMode");
  const { colQuery, colFilters, onFiltersChange } = useColFilters();

  useEffect(() => setPage(1), [q, colFilters]);

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ["plans", q, page, colQuery],
    queryFn: () => flask.get<Plans>(`/api/web/plans?q=${encodeURIComponent(q)}&page=${page}&per_page=25${colQuery}`),
    placeholderData: (previousData) => previousData,
  });
  const systems = data?.items || data?.systems || [];

  const viewQuery = useQuery({
    queryKey: ["plans", "system", viewId],
    queryFn: () => flask.get<Sys>(`/api/web/plans/systems/${viewId}`),
    enabled: viewId != null,
  });
  const view = viewQuery.data;

  const save = useMutation({
    mutationFn: () => {
      if (!edit) throw new Error("Nenhum sistema");
      return flask.patch(`/api/web/plans/systems/${edit.id}`, form);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["plans"] });
      setEdit(null);
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : "Erro ao salvar"),
  });

  const renderSystemActions = (s: Sys) => (
    <RowActions key={s.id}>
      <ViewAction onClick={() => setViewId(s.id)} />
      <EditAction
        onClick={() => {
          setForm({
            name: s.name,
            description: s.description || "",
            version: s.version || "",
            company: s.company || "",
            is_active: s.is_active,
          });
          setFormError("");
          setEdit(s);
        }}
      />
    </RowActions>
  );

  return (
    <div>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <PageTitle className="mb-0">Planos</PageTitle>
        <ViewModeToggle value={viewMode} onChange={setViewMode} />
      </div>
      <div className="mb-8 grid grid-cols-2 gap-4">
        <Kpi label="Planos ativos" value={data?.total_plans ?? 0} />
        <Kpi label="Clientes com plano" value={data?.active_client_plans ?? 0} />
      </div>
      {viewMode === "table" ? (
        <DataTable
          id="planos"
          loading={isLoading}
          refreshing={isFetching}
          searchPlaceholder="Buscar por sistema, descrição…"
          searchValue={q}
          onSearch={setQ}
          onFiltersChange={onFiltersChange}
          columns={["Sistema", "Descrição", "Planos", "Ações"]}
          rows={systems.map((s) => [
            s.name,
            s.description || "—",
            String(s.plans_count),
            renderSystemActions(s),
          ])}
        />
      ) : (
        <CardsView
          items={systems}
          loading={isLoading}
          refreshing={isFetching}
          searchPlaceholder="Buscar por sistema, descrição…"
          searchValue={q}
          onSearch={setQ}
          empty="Nenhum sistema encontrado"
          keyExtractor={(s) => s.id}
          renderCard={(s) => (
            <EntityCard
              headerLeft={
                <>
                  <span
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                      s.is_active ? "bg-done-bg text-done" : "bg-wash text-muted",
                    )}
                  >
                    {s.is_active ? "Ativo" : "Inativo"}
                  </span>
                  {s.version ? (
                    <span className="rounded bg-wash px-1.5 py-0.5 text-[10px] text-muted">
                      v{s.version}
                    </span>
                  ) : null}
                </>
              }
              actions={renderSystemActions(s)}
              title={
                <button
                  type="button"
                  onClick={() => setViewId(s.id)}
                  className="block text-left text-navy hover:text-brand hover:underline"
                >
                  {s.name}
                </button>
              }
              subtitle={s.description || "Sem descrição"}
              fields={[
                { label: "Planos", value: `${s.plans_count} plano(s)` },
                { label: "Empresa", value: s.company || "—" },
              ]}
            />
          )}
        />
      )}
      <Pagination page={data?.page || page} perPage={data?.per_page || 25} total={data?.total || systems.length} onPage={setPage} />

      <Modal open={viewId != null} onClose={() => setViewId(null)} title={view?.name || "Sistema"} wide>
        {viewQuery.isLoading ? (
          <p className="text-sm text-muted">Carregando planos…</p>
        ) : viewQuery.isError ? (
          <p className="text-sm text-open">Não foi possível carregar os planos.</p>
        ) : view ? (
          <div className="space-y-4 text-sm">
            <div className="space-y-1">
              <p className="text-ink">{view.description || "—"}</p>
              <p className="text-muted">
                {(view.plans?.length ?? view.plans_count)} plano(s) · {view.is_active ? "Ativo" : "Inativo"}
                {view.version ? ` · v${view.version}` : ""}
                {view.company ? ` · ${view.company}` : ""}
              </p>
            </div>

            {(view.plans || []).length === 0 ? (
              <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-muted">
                Nenhum plano cadastrado neste sistema.
              </p>
            ) : (
              <ul className="space-y-3">
                {(view.plans || []).map((plan) => (
                  <li key={plan.id} className="rounded-xl border border-line bg-canvas/60 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-navy">{plan.name}</p>
                        {plan.description ? (
                          <p className="mt-1 text-xs leading-5 text-muted">{plan.description}</p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                            plan.is_active ? "bg-progress-bg text-progress" : "bg-line text-muted"
                          }`}
                        >
                          {plan.is_active ? "Ativo" : "Inativo"}
                        </span>
                        {plan.is_featured ? (
                          <span className="text-[11px] font-medium text-muted">Destaque</span>
                        ) : null}
                      </div>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-muted sm:grid-cols-4">
                      <div>
                        <p className="uppercase tracking-wide">Mensal</p>
                        <p className="mt-0.5 font-semibold text-ink">{formatBRL(plan.monthly_value)}</p>
                      </div>
                      <div>
                        <p className="uppercase tracking-wide">Horas</p>
                        <p className="mt-0.5 font-semibold text-ink">{plan.monthly_hours ?? 0}h</p>
                      </div>
                      <div>
                        <p className="uppercase tracking-wide">Hora extra</p>
                        <p className="mt-0.5 font-semibold text-ink">{formatBRL(plan.additional_hour_rate)}</p>
                      </div>
                      <div>
                        <p className="uppercase tracking-wide">Prioridade</p>
                        <p className="mt-0.5 font-semibold text-ink">{plan.priority_text || "—"}</p>
                      </div>
                    </div>
                    {plan.sla_text || (plan.support_types && plan.support_types.length > 0) ? (
                      <p className="mt-3 text-xs text-muted">
                        {plan.sla_text || ""}
                        {plan.sla_text && plan.support_types?.length ? " · " : ""}
                        {plan.support_types?.join(", ") || ""}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </Modal>

      <Modal open={!!edit} onClose={() => setEdit(null)} title="Editar sistema" wide>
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
          <UnderlineField label="Versão" value={form.version} onChange={(v) => setForm((f) => ({ ...f, version: v }))} />
          <UnderlineField label="Empresa" value={form.company} onChange={(v) => setForm((f) => ({ ...f, company: v }))} />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.is_active}
              onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))}
            />
            Sistema ativo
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
