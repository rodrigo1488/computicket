"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@/components/tabs/navigation";
import { useEffect, useState } from "react";
import { PageTitle } from "@/components/layout/AppShell";
import { DataTable } from "@/components/ui/DataTable";
import { Modal } from "@/components/ui/Modal";
import { Pagination } from "@/components/ui/Pagination";
import { EditAction, RowActions, ViewAction } from "@/components/ui/RowActions";
import { PrimaryButton, UnderlineField } from "@/components/ui/UnderlineField";
import { CardsView, EntityCard, useViewMode, ViewModeToggle } from "@/components/ui/ViewMode";
import { flask, type PageRes } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/cn";
import { useColFilters } from "@/lib/use-col-filters";

type Service = { id?: number; name?: string; hourly_rate?: number };
type Contract = {
  name?: string;
  contract_name?: string;
  tipo?: string;
  services?: Service[];
  services_count?: number;
  clients_count?: number;
  status?: string;
};

export default function ContratosPage() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const isAdmin = ["admin", "administrador", "administrator"].includes((user?.role || "").toLowerCase());
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [formError, setFormError] = useState("");
  const [viewMode, setViewMode] = useViewMode("computicket.contratos.viewMode");
  const { colQuery, colFilters, onFiltersChange } = useColFilters();

  useEffect(() => setPage(1), [q, colFilters]);

  const { data, error, isLoading, isFetching } = useQuery({
    queryKey: ["contracts", q, page, colQuery],
    queryFn: () =>
      flask.get<PageRes<Contract> & { error?: string }>(
        `/api/web/contracts?q=${encodeURIComponent(q)}&page=${page}&per_page=25${colQuery}`,
      ),
    placeholderData: (previousData) => previousData,
  });
  const items = data?.items || [];

  const save = useMutation({
    mutationFn: () => {
      if (!edit) throw new Error("Nenhum contrato selecionado");
      if (!newName.trim()) throw new Error("Nome é obrigatório");
      return flask.patch(`/api/web/contracts/${encodeURIComponent(edit)}`, { name: newName.trim() });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["contracts"] });
      setEdit(null);
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : "Erro ao salvar"),
  });

  const formatContract = (c: Contract) => {
    const name = String(c.name || c.contract_name || c.tipo || "—");
    const href = `/contratos/${encodeURIComponent(name)}`;
    const services = c.services || [];
    const servicesLabel =
      c.services_count != null
        ? `${c.services_count} serviço(s)`
        : services.length
          ? services.map((s) => s.name).filter(Boolean).join(", ")
          : "Nenhum";
    const status = c.status || "Ativo";
    const actions = (
      <RowActions key={name}>
        <ViewAction href={href} />
        {isAdmin ? (
          <EditAction
            onClick={() => {
              setNewName(name);
              setFormError("");
              setEdit(name);
            }}
          />
        ) : null}
      </RowActions>
    );
    return { name, href, servicesLabel, status, actions };
  };

  return (
    <div>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <PageTitle className="mb-0">Contratos</PageTitle>
        <ViewModeToggle value={viewMode} onChange={setViewMode} />
      </div>
      {error ? (
        <p className="mb-4 text-sm text-open">
          Não foi possível listar os contratos. {(error as Error).message}
        </p>
      ) : (
        <>
          {viewMode === "table" ? (
            <DataTable
              id="contratos"
              loading={isLoading}
              refreshing={isFetching}
              searchPlaceholder="Buscar por contrato…"
              searchValue={q}
              onSearch={setQ}
              onFiltersChange={onFiltersChange}
              columnMeta={{
                Contrato: { field: "name" },
                Clientes: { field: "clients_count" },
                Serviços: { field: "services_count" },
                Status: { filter: "select" },
                Ações: { sortable: false, filter: false },
              }}
              columns={["Contrato", "Clientes", "Serviços", "Status", "Ações"]}
              rows={items.map((c) => {
                const { name, servicesLabel, status, actions } = formatContract(c);
                return [name, String(c.clients_count ?? "—"), servicesLabel, status, actions];
              })}
              empty="Nenhum contrato cadastrado no PostgreSQL"
            />
          ) : (
            <CardsView
              items={items}
              loading={isLoading}
              refreshing={isFetching}
              searchPlaceholder="Buscar por contrato…"
              searchValue={q}
              onSearch={setQ}
              empty="Nenhum contrato cadastrado no PostgreSQL"
              keyExtractor={(c, idx) => String(c.name || c.contract_name || c.tipo || idx)}
              renderCard={(c) => {
                const { name, href, servicesLabel, status, actions } = formatContract(c);
                const isActive = status.toLowerCase() === "ativo";
                return (
                  <EntityCard
                    headerLeft={
                      <span
                        className={cn(
                          "rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                          isActive ? "bg-done-bg text-done" : "bg-wash text-muted",
                        )}
                      >
                        {status}
                      </span>
                    }
                    actions={actions}
                    title={
                      <Link href={href} className="block text-navy hover:text-brand hover:underline">
                        {name}
                      </Link>
                    }
                    fields={[
                      { label: "Clientes", value: String(c.clients_count ?? "—") },
                      { label: "Serviços", value: servicesLabel },
                    ]}
                  />
                );
              }}
            />
          )}
          <Pagination page={data?.page || page} perPage={data?.per_page || 25} total={data?.total || 0} onPage={setPage} />
        </>
      )}

      <Modal open={!!edit} onClose={() => setEdit(null)} title="Editar contrato">
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <UnderlineField label="Nome do contrato" value={newName} onChange={setNewName} />
          {formError ? <p className="text-sm text-open">{formError}</p> : null}
          <PrimaryButton type="submit" disabled={save.isPending}>
            {save.isPending ? "Salvando…" : "Salvar"}
          </PrimaryButton>
        </form>
      </Modal>
    </div>
  );
}
