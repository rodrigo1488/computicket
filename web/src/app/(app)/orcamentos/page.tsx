"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileDown, Link2, Plus, Sparkles } from "lucide-react";
import { Link, useRouter } from "@/components/tabs/navigation";
import { useEffect, useState } from "react";
import { PageTitle } from "@/components/layout/AppShell";
import { DataTable } from "@/components/ui/DataTable";
import { Pagination } from "@/components/ui/Pagination";
import { DeleteAction, EditAction, IconAction, RowActions, ViewAction } from "@/components/ui/RowActions";
import { CardsView, EntityCard, useViewMode, ViewModeToggle } from "@/components/ui/ViewMode";
import { flask, type PageRes } from "@/lib/api";
import { exportBudgetPdf, generateBudgetPublicLink } from "@/lib/budget-share";
import { cn } from "@/lib/cn";
import { formatBRL } from "@/lib/format";
import { useColFilters } from "@/lib/use-col-filters";

type B = {
  id: number;
  title: string;
  status: string;
  client_name: string;
  updated_at: string | null;
  total?: number;
  public_token?: string;
  has_file?: boolean;
  items_count?: number;
};

function budgetStatus(s?: string) {
  if (s === "draft") return "Rascunho";
  if (s === "sent") return "Enviado";
  if (s === "approved") return "Aprovado";
  if (s === "rejected") return "Rejeitado";
  return s || "—";
}

function budgetStatusClass(s?: string) {
  if (s === "approved") return "bg-done-bg text-done";
  if (s === "rejected") return "bg-open-bg text-open";
  if (s === "sent") return "bg-progress-bg text-progress";
  return "bg-wash text-muted";
}

export default function OrcamentosPage() {
  const qc = useQueryClient();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [viewMode, setViewMode] = useViewMode("computicket.orcamentos.viewMode");
  const { colQuery, colFilters, onFiltersChange } = useColFilters();

  useEffect(() => setPage(1), [q, colFilters]);

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ["budgets", q, page, colQuery],
    queryFn: () => flask.get<PageRes<B>>(`/api/web/budgets?q=${encodeURIComponent(q)}&page=${page}&per_page=12${colQuery}`),
    placeholderData: (previousData) => previousData,
  });

  const remove = useMutation({
    mutationFn: (id: number) => flask.delete(`/api/web/budgets/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["budgets"] }),
  });

  const renderBudgetActions = (b: B) => (
    <RowActions key={b.id}>
      <ViewAction href={`/orcamentos/${b.id}`} />
      <EditAction href={`/orcamentos/${b.id}/editar`} />
      <IconAction
        label="Exportar PDF"
        icon={FileDown}
        onClick={() => {
          void exportBudgetPdf(b.id).catch((e) =>
            window.alert(e instanceof Error ? e.message : "Erro ao exportar PDF"),
          );
        }}
      />
      <IconAction
        label={b.public_token ? "Copiar link público" : "Gerar link público"}
        icon={Link2}
        onClick={() => {
          void generateBudgetPublicLink(b.id, b.public_token || "")
            .then(() => qc.invalidateQueries({ queryKey: ["budgets"] }))
            .catch((e) => window.alert(e instanceof Error ? e.message : "Erro ao gerar link"));
        }}
      />
      <DeleteAction
        onClick={() => {
          if (window.confirm(`Excluir o orçamento ${b.title}?`)) remove.mutate(b.id);
        }}
      />
    </RowActions>
  );

  return (
    <div>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <div>
          <PageTitle className="mb-1">Orçamentos</PageTitle>
          <p className="text-sm text-muted">Gerencie orçamentos e propostas comerciais</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ViewModeToggle value={viewMode} onChange={setViewMode} />
          <button
            type="button"
            onClick={() => router.push("/orcamentos/novo?ia=1")}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-line px-4 text-sm font-medium text-ink hover:bg-wash"
          >
            <Sparkles className="h-4 w-4" />
            Gerar com IA
          </button>
          <button
            type="button"
            onClick={() => router.push("/orcamentos/novo")}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-inverse px-4 text-sm font-medium text-on-inverse"
          >
            <Plus className="h-4 w-4" />
            Novo orçamento
          </button>
        </div>
      </div>
      {viewMode === "table" ? (
        <DataTable
          id="orcamentos"
          loading={isLoading}
          refreshing={isFetching}
          searchPlaceholder="Buscar por título, cliente, status…"
          searchValue={q}
          onSearch={setQ}
          onFiltersChange={onFiltersChange}
          columnMeta={{ Status: { filter: "select" }, Ações: { sortable: false, filter: false } }}
          columns={["Título", "Cliente", "Status", "Total", "Atualizado", "Ações"]}
          rows={(data?.items || []).map((b) => [
            b.title,
            b.client_name || "—",
            budgetStatus(b.status),
            formatBRL(b.total),
            b.updated_at || "—",
            renderBudgetActions(b),
          ])}
        />
      ) : (
        <CardsView
          items={data?.items || []}
          loading={isLoading}
          refreshing={isFetching}
          searchPlaceholder="Buscar por título, cliente, status…"
          searchValue={q}
          onSearch={setQ}
          empty="Nenhum orçamento encontrado"
          keyExtractor={(b) => b.id}
          renderCard={(b) => (
            <EntityCard
              headerLeft={
                <>
                  <span className="text-xs font-semibold text-muted">#{b.id}</span>
                  <span
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                      budgetStatusClass(b.status),
                    )}
                  >
                    {budgetStatus(b.status)}
                  </span>
                </>
              }
              actions={renderBudgetActions(b)}
              title={
                <Link href={`/orcamentos/${b.id}`} className="block text-navy hover:text-brand hover:underline">
                  {b.title}
                </Link>
              }
              fields={[
                { label: "Cliente", value: b.client_name || "—" },
                {
                  label: b.items_count != null ? "Itens" : "Link público",
                  value:
                    b.items_count != null
                      ? `${b.items_count} item(ns)`
                      : b.public_token
                        ? "Ativo"
                        : "Não gerado",
                },
              ]}
              footer={
                <>
                  <span>{b.updated_at || "—"}</span>
                  <span className="font-semibold text-ink">{formatBRL(b.total)}</span>
                </>
              }
            />
          )}
        />
      )}
      <Pagination page={data?.page || page} perPage={data?.per_page || 12} total={data?.total || 0} onPage={setPage} />
    </div>
  );
}
