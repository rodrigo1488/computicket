"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { PageTitle } from "@/components/layout/AppShell";
import { DataTable } from "@/components/ui/DataTable";
import { Modal } from "@/components/ui/Modal";
import { Pagination } from "@/components/ui/Pagination";
import { EditAction, RowActions, ViewAction } from "@/components/ui/RowActions";
import { PrimaryButton, UnderlineField } from "@/components/ui/UnderlineField";
import { CardsView, EntityCard, useViewMode, ViewModeToggle } from "@/components/ui/ViewMode";
import { flask, type PageRes } from "@/lib/api";
import { useColFilters } from "@/lib/use-col-filters";

type Client = {
  id: number;
  idclienteuniplus?: number;
  name: string;
  phone?: string;
  document?: string;
  email?: string;
  contract_type?: string;
  address?: string;
  address_number?: string;
  notes?: string;
};

type ClientsPageRes = PageRes<Client> & {
  source?: "mirror" | "uniplus";
  synced_at?: string | null;
};

function formatSync(iso?: string | null) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("pt-BR");
}

const emptyForm = {
  name: "",
  document: "",
  phone: "",
  email: "",
  address: "",
  address_number: "",
  notes: "",
};

export default function ClientesPage() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [view, setView] = useState<Client | null>(null);
  const [edit, setEdit] = useState<Client | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState("");
  const [viewMode, setViewMode] = useViewMode("computicket.clientes.viewMode");
  const { colQuery, colFilters, onFiltersChange } = useColFilters();

  useEffect(() => setPage(1), [q, colFilters]);

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ["clients-page", q, page, colQuery],
    queryFn: () =>
      flask.get<ClientsPageRes>(`/api/web/clients?q=${encodeURIComponent(q)}&page=${page}&per_page=25${colQuery}`),
    placeholderData: (previousData) => previousData,
  });

  const syncClients = useMutation({
    mutationFn: () => flask.post<{ status?: string; synced?: number; active?: number }>("/api/uniplus/clients/sync", {}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["clients-page"] });
      qc.invalidateQueries({ queryKey: ["uniplus-clients-sync"] });
    },
  });

  const save = useMutation({
    mutationFn: () => {
      if (!form.name.trim()) throw new Error("Nome é obrigatório");
      if (creating) return flask.post<Client>("/api/web/clients", form);
      if (!edit) throw new Error("Nenhum cliente selecionado");
      return flask.patch<Client>(`/api/web/clients/${edit.id}`, form);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["clients-page"] });
      setEdit(null);
      setCreating(false);
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : "Erro ao salvar"),
  });

  const openCreate = () => {
    setForm(emptyForm);
    setFormError("");
    setCreating(true);
    setEdit(null);
  };

  const openEdit = (c: Client) => {
    setForm({
      name: c.name || "",
      document: c.document || "",
      phone: c.phone || "",
      email: c.email || "",
      address: c.address || "",
      address_number: c.address_number || "",
      notes: c.notes || "",
    });
    setFormError("");
    setCreating(false);
    setEdit(c);
  };

  const renderClientActions = (c: Client) => (
    <RowActions key={c.id}>
      <ViewAction onClick={() => setView(c)} />
      <EditAction onClick={() => openEdit(c)} />
    </RowActions>
  );

  return (
    <div>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <PageTitle className="mb-0">Clientes</PageTitle>
        <div className="flex flex-wrap items-center gap-2">
          <ViewModeToggle value={viewMode} onChange={setViewMode} />
          <button
            type="button"
            onClick={() => syncClients.mutate()}
            disabled={syncClients.isPending}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-line px-4 text-sm font-medium text-ink hover:bg-wash focus:outline-none focus:ring-2 focus:ring-brand/40 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${syncClients.isPending ? "animate-spin" : ""}`} />
            {syncClients.isPending ? "Sincronizando…" : "Sincronizar Uniplus"}
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-inverse px-4 text-sm font-medium text-on-inverse hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-brand/40"
          >
            <Plus className="h-4 w-4" />
            Novo cliente
          </button>
        </div>
      </div>
      {error ? <p className="mb-4 text-sm text-open">{(error as Error).message}</p> : null}
      {syncClients.error ? (
        <p className="mb-4 text-sm text-open">{(syncClients.error as Error).message}</p>
      ) : null}
      {data?.source === "mirror" ? (
        <p className="mb-4 text-sm text-muted">
          Espelho local do Uniplus
          {data.synced_at ? ` · atualizado em ${formatSync(data.synced_at)}` : ""}. O id exibido no detalhe é o{" "}
          <span className="font-medium text-ink">idclienteuniplus</span>.
        </p>
      ) : data && !isLoading ? (
        <p className="mb-4 text-sm text-muted">
          Listagem ao vivo do Uniplus. Sincronize para gravar o espelho local.
        </p>
      ) : null}
      {!isLoading && !error && (data?.total || 0) === 0 ? (
        <p className="mb-4 text-sm text-muted">
          {data?.source === "mirror"
            ? "Nenhum cliente no espelho para este filtro."
            : "Nenhum cliente retornado. Sincronize o Uniplus ou confira o Postgres em Configurações → Uniplus."}
        </p>
      ) : null}
      {viewMode === "table" ? (
        <DataTable
          id="clientes"
          loading={isLoading}
          refreshing={isFetching}
          searchPlaceholder="Buscar por nome, documento…"
          searchValue={q}
          onSearch={setQ}
          onFiltersChange={onFiltersChange}
          columns={["Nome", "Documento", "Telefone", "Contrato", "Ações"]}
          rows={(data?.items || []).map((c) => [
            c.name,
            c.document || "—",
            c.phone || "—",
            c.contract_type || "—",
            renderClientActions(c),
          ])}
        />
      ) : (
        <CardsView
          items={data?.items || []}
          loading={isLoading}
          refreshing={isFetching}
          searchPlaceholder="Buscar por nome, documento…"
          searchValue={q}
          onSearch={setQ}
          empty="Nenhum cliente encontrado"
          keyExtractor={(c) => c.id}
          renderCard={(c) => {
            const addr = [c.address, c.address_number].filter(Boolean).join(", ");
            return (
              <EntityCard
                headerLeft={
                  <span className="text-xs font-semibold text-muted">
                    #{c.idclienteuniplus || c.id}
                  </span>
                }
                actions={renderClientActions(c)}
                title={
                  <button
                    type="button"
                    onClick={() => setView(c)}
                    className="block text-left text-navy hover:text-brand hover:underline"
                  >
                    {c.name}
                  </button>
                }
                fields={[
                  { label: "Documento", value: c.document || "—" },
                  { label: "Telefone", value: c.phone || "—" },
                  { label: "E-mail", value: c.email || "—" },
                  { label: "Contrato", value: c.contract_type || "—" },
                ]}
                footer={addr ? <span className="truncate">{addr}</span> : undefined}
              />
            );
          }}
        />
      )}
      <Pagination page={data?.page || page} perPage={data?.per_page || 25} total={data?.total || 0} onPage={setPage} />

      <Modal open={!!view} onClose={() => setView(null)} title="Detalhes do cliente" wide>
        {view ? (
          <div className="grid gap-3 text-sm md:grid-cols-2">
            <p>
              <span className="text-muted">ID Uniplus</span>
              <br />
              {view.idclienteuniplus || view.id}
            </p>
            <p>
              <span className="text-muted">Nome</span>
              <br />
              <strong>{view.name}</strong>
            </p>
            <p>
              <span className="text-muted">Documento</span>
              <br />
              {view.document || "—"}
            </p>
            <p>
              <span className="text-muted">Telefone</span>
              <br />
              {view.phone || "—"}
            </p>
            <p>
              <span className="text-muted">E-mail</span>
              <br />
              {view.email || "—"}
            </p>
            <p className="md:col-span-2">
              <span className="text-muted">Contrato</span>
              <br />
              {view.contract_type || "—"}
            </p>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={!!edit || creating}
        onClose={() => {
          setEdit(null);
          setCreating(false);
        }}
        title={creating ? "Novo cliente" : "Editar cliente"}
        wide
      >
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <UnderlineField label="Nome" value={form.name} onChange={(v) => setForm((f) => ({ ...f, name: v }))} />
          <UnderlineField label="Documento" value={form.document} onChange={(v) => setForm((f) => ({ ...f, document: v }))} />
          <UnderlineField label="Telefone" value={form.phone} onChange={(v) => setForm((f) => ({ ...f, phone: v }))} />
          <UnderlineField label="E-mail" value={form.email} onChange={(v) => setForm((f) => ({ ...f, email: v }))} />
          <UnderlineField label="Endereço" value={form.address} onChange={(v) => setForm((f) => ({ ...f, address: v }))} />
          <UnderlineField label="Número" value={form.address_number} onChange={(v) => setForm((f) => ({ ...f, address_number: v }))} />
          {formError ? <p className="text-sm text-open">{formError}</p> : null}
          <PrimaryButton type="submit" disabled={save.isPending}>
            {save.isPending ? "Salvando…" : creating ? "Cadastrar" : "Salvar"}
          </PrimaryButton>
        </form>
      </Modal>
    </div>
  );
}
