"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, CheckCircle, FileText, Plus, Printer, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { PageTitle } from "@/components/layout/AppShell";
import { CancelServiceOrderDialog } from "@/components/service-orders/CancelServiceOrderDialog";
import { ProductPicker, type PickedProduct } from "@/components/tickets/ProductPicker";
import { DataTable } from "@/components/ui/DataTable";
import { Modal } from "@/components/ui/Modal";
import { Pagination } from "@/components/ui/Pagination";
import { IconAction, ViewAction, PrimaryRowAction, RowActions } from "@/components/ui/RowActions";
import { PrimaryButton, UnderlineField } from "@/components/ui/UnderlineField";
import { CardsView, EntityCard, useViewMode, ViewModeToggle } from "@/components/ui/ViewMode";
import { flask } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/cn";
import { formatBRL, parseMoney } from "@/lib/format";
import { useColFilters } from "@/lib/use-col-filters";

type OsRow = {
  id: number;
  codigo: string;
  client_name: string;
  technician_name: string;
  value: number;
  products_value?: number;
  dav_id?: number | null;
  dav_codigo?: number | null;
  status?: number;
  status_text: string;
  completion_date: string;
  ps_number?: string | null;
  ps_file?: string | null;
  delivery_file?: string | null;
  has_contract?: boolean;
  no_charge?: boolean;
  cancelled?: boolean;
  cancelled_at?: string | null;
  cancelled_by_name?: string | null;
  cancellation_reason?: string;
  cancelled_ps_number?: string | null;
  cancelled_value?: number | null;
};

type Res = { items: OsRow[]; total?: number; page?: number; per_page?: number };

type Cliente = {
  nome?: string;
  cnpjcpf?: string;
  celular?: string;
  endereco?: string;
  extra9?: string;
};

type OsSearch = {
  codigo: string;
  data_abertura?: string;
  data_conclusao?: string;
  equipamento?: string;
  problema_descrito?: string;
  tecnico?: string;
  valor?: number;
  servico_executado?: string;
  no_charge?: boolean;
  orphan?: boolean;
  ps_number?: string | null;
  status?: number;
  cliente?: Cliente;
};

type Picked = PickedProduct;

export default function OSPage() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const isAdmin = ["admin", "administrador", "administrator"].includes((user?.role || "").toLowerCase());
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [view, setView] = useState<OsRow | null>(null);
  const [cancelTarget, setCancelTarget] = useState<OsRow | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelError, setCancelError] = useState("");
  const [viewMode, setViewMode] = useViewMode("computicket.ordens-servico.viewMode");
  const { colQuery, colFilters, onFiltersChange } = useColFilters();
  useEffect(() => setPage(1), [q, colFilters]);
  const { data, error, isLoading, isFetching } = useQuery({
    queryKey: ["os", q, page, colQuery],
    queryFn: () => flask.get<Res>(`/api/web/service-orders?q=${encodeURIComponent(q)}&page=${page}&per_page=20${colQuery}`),
    placeholderData: (previousData) => previousData,
  });

  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<OsSearch[]>([]);
  const [selected, setSelected] = useState<OsSearch | null>(null);
  const [servico, setServico] = useState("");
  const [valor, setValor] = useState("");
  const [forceCharge, setForceCharge] = useState(false);
  const [formError, setFormError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [openCreate, setOpenCreate] = useState(false);
  const [clientQ, setClientQ] = useState("");
  const [clientId, setClientId] = useState("");
  const [equipamento, setEquipamento] = useState("");
  const [problema, setProblema] = useState("");
  const [senha, setSenha] = useState("");
  const [solicitante, setSolicitante] = useState("");
  const [serial, setSerial] = useState("");
  const [caracteristicas, setCaracteristicas] = useState("");
  const [observacao, setObservacao] = useState("");
  const [createError, setCreateError] = useState("");
  const [printOpen, setPrintOpen] = useState(false);
  const [printFormat, setPrintFormat] = useState<"termica" | "a4">("termica");
  const [printError, setPrintError] = useState("");
  const [printJob, setPrintJob] = useState<{
    codigo: string;
    nomecliente: string;
    equipamento: string;
    problema: string;
    senha?: string;
    solicitante: string;
    serial: string;
    caracteristicas: string;
    observacao: string;
    technician_name?: string;
  } | null>(null);

  type ClientOpt = { id: number; name: string };
  const clients = useQuery({
    queryKey: ["os-clients", clientQ],
    queryFn: () => flask.get<{ items: ClientOpt[] }>(`/api/web/clients?q=${encodeURIComponent(clientQ)}&per_page=30`),
    enabled: openCreate,
  });

  const resetForm = () => {
    setTerm("");
    setResults([]);
    setSelected(null);
    setServico("");
    setValor("");
    setForceCharge(false);
    setFormError("");
    setPicked([]);
  };

  const search = async () => {
    setFormError("");
    setSuccessMsg("");
    setSearching(true);
    try {
      const res = await flask.get<{
        results?: OsSearch[];
        already_in_computicket?: boolean;
        error?: string;
      }>(`/ordens-servico/search?q=${encodeURIComponent(term.trim())}`);
      const list = res.results || [];
      setResults(list);
      if (!list.length) {
        setFormError(
          res.already_in_computicket
            ? "Esta OS já está no Computicket."
            : "Ordem de serviço não encontrada.",
        );
      }
    } catch (e) {
      setResults([]);
      setFormError(e instanceof Error ? e.message : "Erro ao buscar ordem de serviço");
    } finally {
      setSearching(false);
    }
  };

  const pickOs = (os: OsSearch) => {
    setSelected(os);
    setServico(os.servico_executado || "");
    setValor(os.no_charge ? "0" : os.valor != null ? String(os.valor) : "");
    setForceCharge(false);
    setFormError("");
  };

  const openFinalize = async (codigo?: string) => {
    resetForm();
    setSuccessMsg("");
    setOpen(true);
    if (!codigo) return;
    setTerm(codigo);
    setSearching(true);
    try {
      const res = await flask.get<{
        results?: OsSearch[];
        already_in_computicket?: boolean;
        error?: string;
      }>(`/ordens-servico/search?q=${encodeURIComponent(codigo)}`);
      const list = res.results || [];
      setResults(list);
      const match = list.find((x) => String(x.codigo) === String(codigo)) || list[0];
      if (match) pickOs(match);
      else {
        setFormError(
          res.already_in_computicket
            ? "Esta OS já está no Computicket."
            : "Ordem de serviço não encontrada.",
        );
      }
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Erro ao buscar ordem de serviço");
    } finally {
      setSearching(false);
    }
  };

  const resetCreateForm = () => {
    setClientQ("");
    setClientId("");
    setEquipamento("");
    setProblema("");
    setSenha("");
    setSolicitante("");
    setSerial("");
    setCaracteristicas("");
    setObservacao("");
    setCreateError("");
  };

  const abrirOs = useMutation({
    mutationFn: async () => {
      if (!clientId) throw new Error("Selecione o cliente");
      if (!equipamento.trim()) throw new Error("Equipamento é obrigatório");
      if (!problema.trim()) throw new Error("Problema descrito é obrigatório");
      if (!senha.trim()) throw new Error("Senha é obrigatória");
      return flask.post<{
        message?: string;
        codigo?: number | string;
        nomecliente?: string;
        technician_name?: string;
      }>("/ordens-servico/abrir", {
        client_id: Number(clientId),
        descricaoitem: equipamento.trim(),
        problemadescrito: problema.trim(),
        senha: senha.trim(),
        solicitante: solicitante.trim(),
        numerofabricacao: serial.trim(),
        caracteristicas: caracteristicas.trim(),
        observacao: observacao.trim(),
      });
    },
    onSuccess: (res) => {
      setSuccessMsg(res.message || `Ordem de serviço ${res.codigo} aberta no Uniplus`);
      setPrintJob({
        codigo: String(res.codigo || ""),
        nomecliente: res.nomecliente || "",
        equipamento: equipamento.trim(),
        problema: problema.trim(),
        senha: senha.trim(),
        solicitante: solicitante.trim(),
        serial: serial.trim(),
        caracteristicas: caracteristicas.trim(),
        observacao: observacao.trim(),
        technician_name: res.technician_name,
      });
      setPrintFormat("termica");
      setPrintError("");
      resetCreateForm();
      setOpenCreate(false);
      setPrintOpen(true);
    },
    onError: (e) => setCreateError(e instanceof Error ? e.message : "Erro ao abrir ordem"),
  });

  const imprimirAbertura = useMutation({
    mutationFn: async () => {
      if (!printJob?.codigo) throw new Error("Nenhuma OS para imprimir");
      return flask.post<{ pdf_file?: string; message?: string }>("/ordens-servico/imprimir-abertura", {
        codigo: printJob.codigo,
        formato: printFormat,
        client_name: printJob.nomecliente,
        descricaoitem: printJob.equipamento,
        problemadescrito: printJob.problema,
        senha: printJob.senha,
        solicitante: printJob.solicitante,
        numerofabricacao: printJob.serial,
        caracteristicas: printJob.caracteristicas,
        observacao: printJob.observacao,
        technician_name: printJob.technician_name,
      });
    },
    onSuccess: async (res) => {
      setPrintError("");
      if (res.pdf_file) {
        try {
          await flask.open(`/ordens-servico/pdf/${encodeURIComponent(res.pdf_file)}`);
        } catch (e) {
          setPrintError(e instanceof Error ? e.message : "PDF gerado, mas não foi possível abrir");
        }
      }
    },
    onError: (e) => setPrintError(e instanceof Error ? e.message : "Erro ao imprimir"),
  });

  const openCancel = (o: OsRow) => {
    setCancelReason("");
    setCancelError("");
    setView(null);
    setCancelTarget(o);
  };

  const cancelarOs = useMutation({
    mutationFn: ({ id, reason }: { id: number; reason: string }) =>
      flask.post<{ message?: string }>(`/ordens-servico/${id}/cancel`, { reason }),
    onSuccess: (res) => {
      setCancelTarget(null);
      setCancelReason("");
      setCancelError("");
      setView(null);
      setSuccessMsg(res.message || "Ordem de serviço cancelada com sucesso");
      qc.invalidateQueries({ queryKey: ["os"] });
    },
    // Mantém o diálogo aberto e mostra o erro do backend (inclui falha do Unico: OS preservada).
    onError: (e) => setCancelError(e instanceof Error ? e.message : "Erro ao cancelar a ordem de serviço"),
  });

  const finalizar = useMutation({
    mutationFn: async () => {
      if (!selected) throw new Error("Nenhuma ordem selecionada");
      if (!servico.trim()) throw new Error("Serviço executado é obrigatório");
      let amount = parseMoney(valor);
      if (selected.no_charge && !forceCharge) amount = 0;
      return flask.post<{
        message?: string;
        ps_file?: string | null;
        delivery_file?: string | null;
        ps_number?: string | null;
      }>("/ordens-servico/processar-finalizacao", {
        codigo: selected.codigo,
        servico_executado: servico.trim(),
        valor: amount,
        produtos: picked.map((p) => ({ id: p.id, quantidade: p.quantidade })),
      });
    },
    onSuccess: async (res) => {
      setSuccessMsg(res.message || "Ordem de serviço finalizada com sucesso");
      try {
        if (res.ps_file) await flask.open(`/ordens-servico/pdf/${encodeURIComponent(res.ps_file)}`);
        if (res.delivery_file && res.delivery_file !== res.ps_file) {
          await flask.open(`/ordens-servico/pdf/${encodeURIComponent(res.delivery_file)}`);
        }
      } catch (e) {
        setFormError(e instanceof Error ? e.message : "OS gravada, mas não foi possível abrir o PDF");
      }
      qc.invalidateQueries({ queryKey: ["os"] });
      resetForm();
      setOpen(false);
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : "Erro ao finalizar"),
  });

  const renderOsActions = (o: OsRow) => (
    <RowActions key={o.id}>
      <ViewAction onClick={() => setView(o)} />
      {!o.cancelled ? (
        <PrimaryRowAction onClick={() => void openFinalize(o.codigo)}>
          <CheckCircle className="h-3.5 w-3.5" />
          Finalizar
        </PrimaryRowAction>
      ) : null}
      {isAdmin && !o.cancelled ? (
        <IconAction label="Cancelar OS" icon={Ban} danger onClick={() => openCancel(o)} />
      ) : null}
    </RowActions>
  );

  return (
    <div>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <PageTitle className="mb-0">Ordens de Serviço</PageTitle>
        <div className="flex flex-wrap items-center gap-2">
          <ViewModeToggle value={viewMode} onChange={setViewMode} />
          <button
            type="button"
            onClick={() => {
              resetCreateForm();
              setSuccessMsg("");
              setOpenCreate(true);
            }}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-line bg-surface px-4 text-sm font-medium text-ink"
          >
            <Plus className="h-4 w-4" />
            Abrir ordem
          </button>
          <button
            type="button"
            onClick={() => void openFinalize()}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-inverse px-4 text-sm font-medium text-on-inverse"
          >
            <CheckCircle className="h-4 w-4" />
            Finalizar ordem
          </button>
        </div>
      </div>
      {error ? <p className="mb-4 text-sm text-open">{(error as Error).message}</p> : null}
      {successMsg ? <p className="mb-4 text-sm text-done">{successMsg}</p> : null}
      {viewMode === "table" ? (
        <DataTable
          id="ordens-servico"
          loading={isLoading}
          refreshing={isFetching}
          searchPlaceholder="Buscar por código, cliente, técnico…"
          searchValue={q}
          onSearch={setQ}
          onFiltersChange={onFiltersChange}
          columnMeta={{ Status: { filter: "select" }, Ações: { sortable: false, filter: false } }}
          columns={["Código", "Cliente", "Técnico", "Valor", "Status", "Conclusão", "Ações"]}
          rows={(data?.items || []).map((o) => [
            o.codigo,
            o.client_name,
            o.technician_name,
            formatBRL(o.value),
            o.status_text,
            o.completion_date,
            renderOsActions(o),
          ])}
          empty="Nenhuma ordem finalizada"
        />
      ) : (
        <CardsView
          items={data?.items || []}
          loading={isLoading}
          refreshing={isFetching}
          searchPlaceholder="Buscar por código, cliente, técnico…"
          searchValue={q}
          onSearch={setQ}
          empty="Nenhuma ordem finalizada"
          keyExtractor={(o) => o.id}
          renderCard={(o) => (
            <EntityCard
              headerLeft={
                <>
                  <span className="text-xs font-semibold text-muted">#{o.codigo}</span>
                  <span
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                      o.cancelled ? "bg-open-bg text-open" : "bg-done-bg text-done",
                    )}
                  >
                    {o.status_text}
                  </span>
                  {o.ps_number ? (
                    <span className="rounded bg-wash px-1.5 py-0.5 text-[10px] text-muted">
                      PS {o.ps_number}
                    </span>
                  ) : null}
                </>
              }
              actions={renderOsActions(o)}
              title={
                <button
                  type="button"
                  onClick={() => setView(o)}
                  className="block text-left text-navy hover:text-brand hover:underline"
                >
                  {o.client_name}
                </button>
              }
              fields={[
                {
                  label: "Técnico",
                  value: (
                    <span className="inline-flex items-center gap-1">
                      <UserRound className="h-3 w-3 shrink-0 text-muted" />
                      <span className="truncate">{o.technician_name || "—"}</span>
                    </span>
                  ),
                },
                { label: "PS", value: o.ps_number || "—" },
                {
                  label: "Contrato",
                  value: o.has_contract ? (o.no_charge ? "Sim · isento" : "Sim") : "Não",
                },
                {
                  label: "Produtos",
                  value: Number(o.products_value || 0) > 0 ? formatBRL(o.products_value) : "—",
                },
              ]}
              footer={
                <>
                  <span>{o.completion_date || "—"}</span>
                  <span className="font-semibold text-ink">{formatBRL(o.value)}</span>
                </>
              }
            />
          )}
        />
      )}
      <Pagination page={data?.page || page} perPage={data?.per_page || 20} total={data?.total || 0} onPage={setPage} />

      <CancelServiceOrderDialog
        order={cancelTarget}
        reason={cancelReason}
        pending={cancelarOs.isPending}
        error={cancelError}
        onReason={setCancelReason}
        onClose={() => setCancelTarget(null)}
        onConfirm={() => {
          if (!cancelTarget) return;
          cancelarOs.mutate({ id: cancelTarget.id, reason: cancelReason.trim() });
        }}
      />

      <Modal open={!!view} onClose={() => setView(null)} title={`OS ${view?.codigo || ""}`} wide>
        {view ? (
          <div className="grid gap-3 text-sm md:grid-cols-2">
            <p>
              <span className="text-muted">Cliente</span>
              <br />
              <strong>{view.client_name}</strong>
            </p>
            <p>
              <span className="text-muted">Técnico</span>
              <br />
              {view.technician_name}
            </p>
            <p>
              <span className="text-muted">Valor serviço</span>
              <br />
              {formatBRL(view.value)}
            </p>
            {Number(view.products_value || 0) > 0 ? (
              <p>
                <span className="text-muted">Valor produtos (Pedido{view.dav_codigo ? ` #${view.dav_codigo}` : ""})</span>
                <br />
                <strong>{formatBRL(view.products_value)}</strong>
              </p>
            ) : null}
            <p>
              <span className="text-muted">Status</span>
              <br />
              {view.status_text}
            </p>
            <p>
              <span className="text-muted">Conclusão</span>
              <br />
              {view.completion_date}
            </p>
            <p>
              <span className="text-muted">PS</span>
              <br />
              {view.ps_number || "—"}
            </p>
            <p>
              <span className="text-muted">Contrato</span>
              <br />
              {view.has_contract ? "Sim" : "Não"}
              {view.no_charge ? " · sem cobrança" : ""}
            </p>
            {view.cancelled ? (
              <div className="md:col-span-2 rounded-xl bg-open-bg p-3 text-open">
                <p className="font-semibold">OS cancelada</p>
                <p className="mt-1">
                  {view.cancelled_at ? `Em ${view.cancelled_at}` : ""}
                  {view.cancelled_by_name ? ` por ${view.cancelled_by_name}` : ""}
                </p>
                {view.cancellation_reason ? <p className="mt-1">Motivo: {view.cancellation_reason}</p> : null}
                {view.cancelled_ps_number ? (
                  <p className="mt-1">
                    PS {view.cancelled_ps_number} excluída do Unico e do Computicket
                    {view.cancelled_value != null ? ` (valor original ${formatBRL(view.cancelled_value)})` : ""}.
                  </p>
                ) : null}
              </div>
            ) : null}
            {isAdmin && !view.cancelled ? (
              <div className="md:col-span-2">
                <button
                  type="button"
                  onClick={() => openCancel(view)}
                  className="inline-flex items-center gap-2 rounded-xl border border-open px-4 py-2 text-sm font-medium text-open hover:bg-open/10"
                >
                  <Ban className="h-4 w-4" />
                  Cancelar OS
                </button>
              </div>
            ) : null}
            {(view.ps_file || view.delivery_file) ? (
              <div className="md:col-span-2 flex flex-wrap gap-3">
                {view.ps_file ? (
                  <button
                    type="button"
                    className="text-sm text-navy underline"
                    onClick={() => void flask.open(`/ordens-servico/pdf/${encodeURIComponent(view.ps_file!)}`)}
                  >
                    {view.no_charge && Number(view.products_value || 0) > 0
                      ? view.delivery_file === view.ps_file
                        ? "Abrir pedido de faturamento e recibo"
                        : "Abrir pedido de faturamento"
                      : view.delivery_file === view.ps_file
                        ? "Abrir PS e recibo"
                        : "Abrir PS"}
                  </button>
                ) : null}
                {view.delivery_file && view.delivery_file !== view.ps_file ? (
                  <button
                    type="button"
                    className="text-sm text-navy underline"
                    onClick={() => void flask.open(`/ordens-servico/pdf/${encodeURIComponent(view.delivery_file!)}`)}
                  >
                    {Number(view.products_value || 0) > 0 || view.dav_codigo || view.delivery_file.startsWith("pedido-recibo-")
                      ? "Abrir pedido de faturamento e recibo"
                      : "Abrir recibo"}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Finalizar ordem de serviço"
        wide
        onBack={selected ? () => setSelected(null) : undefined}
      >
        {!selected ? (
          <div className="space-y-5">
            <p className="text-sm text-muted">Busque pelo código da OS ou pelo nome do cliente.</p>
            <UnderlineField label="Buscar OS" value={term} onChange={setTerm} placeholder="Código ou cliente" />
            <PrimaryButton
              type="button"
              disabled={searching || !term.trim()}
              onClick={() => void search()}
            >
              {searching ? "Buscando…" : "Buscar OS"}
            </PrimaryButton>
            {formError ? <p className="text-sm text-open">{formError}</p> : null}
            {results.length > 0 ? (
              <ul className="space-y-2">
                {results.map((os) => (
                  <li key={os.codigo}>
                    <button
                      type="button"
                      onClick={() => pickOs(os)}
                      className="w-full rounded-xl border border-line px-4 py-3 text-left hover:bg-wash"
                    >
                      <p className="text-sm font-medium text-ink">
                        #{os.codigo} · {os.cliente?.nome || "Cliente"}
                      </p>
                      <p className="text-xs text-muted">{os.equipamento || "Equipamento não informado"}</p>
                      {os.orphan ? (
                        <p className="mt-1 text-[11px] font-medium text-navy">
                          Já finalizada no Uniplus — gravar no Computicket
                        </p>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : (
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              finalizar.mutate();
            }}
          >
            <div className="grid gap-3 rounded-2xl border border-line p-4 text-sm md:grid-cols-2">
              {selected.orphan ? (
                <p className="md:col-span-2 rounded-xl bg-progress-bg px-3 py-2 text-sm text-navy">
                  Já finalizada no Uniplus — gravar no Computicket. O ERP não será alterado.
                </p>
              ) : null}
              <p>
                <span className="text-muted">Código</span>
                <br />
                <strong>{selected.codigo}</strong>
              </p>
              <p>
                <span className="text-muted">Abertura</span>
                <br />
                {selected.data_abertura || "—"}
              </p>
              {selected.orphan ? (
                <>
                  <p>
                    <span className="text-muted">Conclusão (Uniplus)</span>
                    <br />
                    {selected.data_conclusao || "—"}
                  </p>
                  <p>
                    <span className="text-muted">Técnico (Uniplus)</span>
                    <br />
                    {selected.tecnico || "—"}
                  </p>
                </>
              ) : null}
              <p>
                <span className="text-muted">Cliente</span>
                <br />
                {selected.cliente?.nome || "—"}
              </p>
              <p>
                <span className="text-muted">Documento</span>
                <br />
                {selected.cliente?.cnpjcpf || "—"}
              </p>
              <p className="md:col-span-2">
                <span className="text-muted">Problema</span>
                <br />
                {selected.problema_descrito || "—"}
              </p>
              <p className="md:col-span-2">
                <span className="text-muted">Equipamento</span>
                <br />
                {selected.equipamento || "—"}
              </p>
              {selected.orphan && selected.ps_number ? (
                <p className="md:col-span-2">
                  <span className="text-muted">PS no Uniplus</span>
                  <br />
                  {selected.ps_number}
                </p>
              ) : null}
              {selected.cliente?.extra9 ? (
                <p className="md:col-span-2">
                  <span className="text-muted">Contrato (extra9)</span>
                  <br />
                  {selected.cliente.extra9}
                </p>
              ) : null}
            </div>
            <label className="block">
              <span className="text-[11px] font-medium tracking-[0.08em] text-muted uppercase">Serviço executado</span>
              <textarea
                value={servico}
                onChange={(e) => setServico(e.target.value)}
                rows={4}
                required
                readOnly={!!selected.orphan}
                placeholder="Descreva o serviço executado…"
                className="mt-1 w-full border-0 border-b border-line bg-transparent py-2 text-[15px] text-ink"
              />
            </label>
            <UnderlineField
              label="Valor (R$)"
              value={valor}
              onChange={selected.orphan ? () => undefined : setValor}
              placeholder="0,00"
            />
            {selected.no_charge && !selected.orphan ? (
              <div className="rounded-xl bg-warn-bg p-3 text-sm">
                <p className="text-ink">
                  Cliente com contrato “não cobra atendimento”. A mão de obra será R$ 0,00
                  {picked.length > 0
                    ? " — os produtos selecionados gerarão apenas o Pedido de Faturamento (impresso junto ao recibo de entrega)."
                    : " (se incluir produtos, será gerado e impresso o Pedido de Faturamento junto ao recibo de entrega)."}
                </p>
                <button
                  type="button"
                  className="mt-2 text-xs font-medium text-navy underline"
                  onClick={() => setForceCharge((v) => !v)}
                >
                  {forceCharge ? "Restaurar isenção automática" : "Cobrar mesmo assim (manual)"}
                </button>
              </div>
            ) : null}
            {selected.orphan ? null : (
              <ProductPicker searchPath="/ordens-servico/produtos" picked={picked} onChange={setPicked} />
            )}
            {formError ? <p className="text-sm text-open">{formError}</p> : null}
            <PrimaryButton type="submit" disabled={finalizar.isPending}>
              {finalizar.isPending
                ? selected.orphan
                  ? "Gravando…"
                  : "Finalizando…"
                : selected.orphan
                  ? "Gravar no sistema"
                  : "Finalizar ordem"}
            </PrimaryButton>
          </form>
        )}
      </Modal>

      <Modal
        open={openCreate}
        onClose={() => setOpenCreate(false)}
        title="Abrir ordem de serviço"
        wide
      >
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            abrirOs.mutate();
          }}
        >
          <p className="text-sm text-muted">
            A OS é gravada direto no Uniplus, em aberto, para aparecer na tela de ordens do ERP.
          </p>
          <UnderlineField label="Buscar cliente" value={clientQ} onChange={setClientQ} placeholder="Nome do cliente" />
          <label className="block">
            <span className="text-[11px] font-medium tracking-[0.08em] text-muted uppercase">Cliente</span>
            <select
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              required
              className="mt-1 w-full border-0 border-b border-line bg-transparent py-2 text-[15px] text-ink"
            >
              <option value="">Selecione</option>
              {(clients.data?.items || []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <UnderlineField
            label="Equipamento"
            value={equipamento}
            onChange={setEquipamento}
            placeholder="Ex.: notebook acer aspire"
            required
          />
          <UnderlineField
            label="Senha do equipamento"
            value={senha}
            onChange={setSenha}
            placeholder="Senha de acesso, PIN ou padrão"
            required
          />
          <label className="block">
            <span className="text-[11px] font-medium tracking-[0.08em] text-muted uppercase">Problema descrito</span>
            <textarea
              value={problema}
              onChange={(e) => setProblema(e.target.value)}
              rows={3}
              required
              placeholder="Descreva o problema relatado…"
              className="mt-1 w-full border-0 border-b border-line bg-transparent py-2 text-[15px] text-ink"
            />
          </label>
          <UnderlineField label="Solicitante" value={solicitante} onChange={setSolicitante} placeholder="Quem deixou o equipamento" />
          <UnderlineField label="Número de série" value={serial} onChange={setSerial} placeholder="Opcional" />
          <UnderlineField label="Características" value={caracteristicas} onChange={setCaracteristicas} placeholder="Opcional" />
          <label className="block">
            <span className="text-[11px] font-medium tracking-[0.08em] text-muted uppercase">Observação</span>
            <textarea
              value={observacao}
              onChange={(e) => setObservacao(e.target.value)}
              rows={2}
              placeholder="Opcional"
              className="mt-1 w-full border-0 border-b border-line bg-transparent py-2 text-[15px] text-ink"
            />
          </label>
          {createError ? <p className="text-sm text-open">{createError}</p> : null}
          <PrimaryButton type="submit" disabled={abrirOs.isPending}>
            {abrirOs.isPending ? "Abrindo…" : "Abrir no Uniplus"}
          </PrimaryButton>
        </form>
      </Modal>

      <Modal
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title={printJob ? `Imprimir OS ${printJob.codigo}` : "Imprimir ordem"}
      >
        <div className="space-y-5">
          <p className="text-sm text-muted">
            A ordem {printJob?.codigo} foi aberta para {printJob?.nomecliente || "o cliente"}. Escolha o formato do comprovante.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setPrintFormat("termica")}
              className={cn(
                "rounded-xl border px-4 py-4 text-left",
                printFormat === "termica" ? "border-ink bg-wash" : "border-line",
              )}
            >
              <Printer className="mb-2 h-5 w-5 text-ink" />
              <p className="text-sm font-medium text-ink">Térmica</p>
              <p className="mt-1 text-xs text-muted">Bobina 80 mm</p>
            </button>
            <button
              type="button"
              onClick={() => setPrintFormat("a4")}
              className={cn(
                "rounded-xl border px-4 py-4 text-left",
                printFormat === "a4" ? "border-ink bg-wash" : "border-line",
              )}
            >
              <FileText className="mb-2 h-5 w-5 text-ink" />
              <p className="text-sm font-medium text-ink">A4</p>
              <p className="mt-1 text-xs text-muted">Folha normal</p>
            </button>
          </div>
          {printError ? <p className="text-sm text-open">{printError}</p> : null}
          <PrimaryButton
            type="button"
            disabled={imprimirAbertura.isPending || !printJob}
            onClick={() => imprimirAbertura.mutate()}
          >
            {imprimirAbertura.isPending ? "Gerando…" : "Imprimir"}
          </PrimaryButton>
          <button
            type="button"
            onClick={() => setPrintOpen(false)}
            className="w-full rounded-xl border border-line py-3.5 text-[15px] font-medium text-ink"
          >
            Agora não
          </button>
        </div>
      </Modal>
    </div>
  );
}
