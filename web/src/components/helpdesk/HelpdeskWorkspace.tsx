"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Ban,
  BookOpen,
  Bot,
  CalendarClock,
  Check,
  ChevronDown,
  FilePlus2,
  Hand,
  History,
  LoaderCircle,
  Lock,
  MessageSquarePlus,
  MoreVertical,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings,
  Smile,
  Star,
  Ticket,
  Undo2,
  UserPlus,
  UserRound,
  WandSparkles,
  X,
  Zap,
} from "lucide-react";
import { Link, useRouter, useSearchParams } from "@/components/tabs/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { CloseTicketDialog } from "@/components/tickets/CloseTicketDialog";
import { TicketCreateDialog } from "@/components/tickets/TicketCreateDialog";
import { TimeEntryDialog } from "@/components/tickets/TimeEntryDialog";
import { ComposerContextBanner, MessageActions } from "@/components/chat/MessageActions";
import { ShareToChatDialog, type ShareToChatTarget } from "@/components/chat/ShareToChatDialog";
import { AudioTranscript, ThreadMedia } from "@/components/helpdesk/ThreadMedia";
import { WhatsAppFormattedText } from "@/components/helpdesk/WhatsAppFormattedText";
import { ContactShareCard } from "@/components/helpdesk/ContactShareCard";
import { MediaViewer, type MediaViewerItem } from "@/components/media/MediaViewer";
import { ComposerAttachZone, ComposerFilePreview } from "@/components/ui/ComposerAttachZone";
import { audioRecorderErrorMessage, ComposerMicButton, ComposerRecordingBar, useAudioRecorder } from "@/components/ui/ComposerAudioRecorder";
import { ComposerTextarea } from "@/components/ui/ComposerTextarea";
import { FloatingMenu } from "@/components/ui/FloatingMenu";
import { Modal } from "@/components/ui/Modal";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { flask } from "@/lib/api";
import { findAnyDeskIds, openAnyDesk } from "@/lib/anydesk";
import { cn } from "@/lib/cn";
import { useAuth } from "@/lib/auth-context";
import type { TicketDetail } from "@/lib/format";
import {
  dismissHelpdeskNotificationToasts,
  helpdesk,
  helpdeskMediaSizeError,
  publicMediaUrl,
  engineSocketOptions,
  isClosedHelpdeskStatus,
  isEngineSocketSameOrigin,
  resolveEngineSocketUrl,
  unwrapConnections,
  unwrapMessages,
  unwrapQuickMessages,
  type ConversationListRes,
  type EngineSession,
  type HelpdeskAiSource,
  type HelpdeskAiSummary,
  type HelpdeskTriage,
  type HelpdeskAiTicketDraft,
  type HelpdeskAssignee,
  type HelpdeskContact,
  type HelpdeskContactClientLink,
  type HelpdeskConversation,
  type HelpdeskConversationHistoryItem,
  type HelpdeskMessage,
  type HelpdeskQueue,
  type HelpdeskTab,
  type QuickMessage,
  type TransferPayload,
} from "@/lib/helpdesk";
import { isInlinePlayableMedia, isPlaceholderAudioBody, mediaKind } from "@/lib/helpdeskMedia";
import {
  isMediaMessage,
  isTempMessageId,
  mergeMessageIntoThread,
  mergeOlderMessagesPage,
  normalizeMessageCreatedAt,
  retainOptimisticMessages,
  sortMessagesChronologically,
} from "@/lib/helpdeskMessages";
import { rememberHelpdeskConversation } from "@/lib/notification-sounds";
import {
  isContactShareMessage,
  parseVCard,
  vcardSnippet,
  type ParsedVCard,
} from "@/lib/vcard";

const TAB_META: { key: HelpdeskTab; label: string }[] = [
  { key: "pending", label: "Aguardando" },
  { key: "open", label: "Abertas" },
  { key: "closed", label: "Finalizadas" },
];

const FILTER_KEY = "computicket.helpdesk.filters";
const SIGN_SESSION_KEY = "computicket.helpdesk.signEnabled";
const LIST_WIDTH_KEY = "computicket.helpdesk.listWidth";
const LIST_WIDTH_DEFAULT = 340;
const LIST_WIDTH_MIN = 260;
const LIST_WIDTH_MAX = 560;

function clampListWidth(width: number, parentWidth?: number) {
  const room = parentWidth != null ? Math.max(LIST_WIDTH_MIN, parentWidth - 380) : LIST_WIDTH_MAX;
  return Math.round(Math.min(LIST_WIDTH_MAX, room, Math.max(LIST_WIDTH_MIN, width)));
}

function readListWidth() {
  if (typeof window === "undefined") return LIST_WIDTH_DEFAULT;
  const n = Number(window.localStorage.getItem(LIST_WIDTH_KEY));
  if (!Number.isFinite(n)) return LIST_WIDTH_DEFAULT;
  return clampListWidth(n);
}

type AiResult =
  | { kind: "text"; title: string; draft: string; sources: HelpdeskAiSource[] }
  | { kind: "ticket"; title: string; ticket: HelpdeskAiTicketDraft; sources: HelpdeskAiSource[] };

function formatClock(value?: string | null) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function formatDay(value?: string | null) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("pt-BR");
}

function contactName(c?: HelpdeskConversation | null) {
  return c?.contact?.name || c?.contact?.number || "Contato";
}

function ticketDefaultsFromConversation(
  conversation?: HelpdeskConversation | null,
  link?: HelpdeskContactClientLink | null,
  base?: Partial<HelpdeskAiTicketDraft> | null,
): HelpdeskAiTicketDraft {
  const solicitante = (base?.solicitante || contactName(conversation)).trim();
  const linkedName = link?.external_client_name?.trim() || "";
  return {
    title: base?.title || `WhatsApp ${contactName(conversation)}`,
    description: base?.description ?? (snippet(conversation?.lastMessage) || ""),
    solicitante,
    clientQuery: linkedName || base?.clientQuery || solicitante,
    external_client_id: link?.external_client_id ?? base?.external_client_id ?? null,
    external_client_name: linkedName || base?.external_client_name || null,
  };
}

function snippet(text?: string | null) {
  if (!text) return "";
  const contact = vcardSnippet(text);
  if (contact) return contact;
  return text.replace(/\s+/g, " ").trim().slice(0, 90);
}

function phoneDigitsMatch(a?: string | null, b?: string | null) {
  const left = String(a || "").replace(/\D/g, "");
  const right = String(b || "").replace(/\D/g, "");
  if (!left || !right) return false;
  return left === right || left.endsWith(right) || right.endsWith(left);
}

function MessageBodyContent({
  message,
  onChat,
  onAdd,
}: {
  message: HelpdeskMessage;
  onChat?: (contact: ParsedVCard) => Promise<void> | void;
  onAdd?: (contact: ParsedVCard) => Promise<void> | void;
}) {
  if (isContactShareMessage(message.mediaType, message.body)) {
    const multiOnly = /^varios contatos$/i.test((message.body || "").trim());
    const parsed = parseVCard(message.body);
    if (parsed) {
      return (
        <ContactShareCard
          contact={parsed}
          multi={multiOnly}
          onChat={onChat}
          onAdd={onAdd}
        />
      );
    }
    if (multiOnly) {
      return <p className="text-xs text-muted">Vários contatos compartilhados</p>;
    }
  }
  if (!message.body) return null;
  return (
    <p className="whitespace-pre-wrap break-words">
      <WhatsAppFormattedText text={message.body} />
    </p>
  );
}

function withAgentSignature(
  body: string,
  name?: string | null,
  isInternal?: boolean,
  signEnabled = true,
) {
  const text = body.trim();
  if (!signEnabled) return text;
  const agent = name?.trim();
  if (!agent) return text;
  if (isInternal) {
    return text ? `*${agent.toUpperCase()}*\n${text}` : `*${agent.toUpperCase()}*`;
  }
  if (!text) return text;
  return `*${agent.toUpperCase()}*\n${text}`;
}

function readStoredSignEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.sessionStorage.getItem(SIGN_SESSION_KEY);
    if (!raw || raw === "true") return true;
    if (raw === "false") return false;
    const parsed = JSON.parse(raw) as { enabled?: boolean; validDate?: string };
    if (parsed.enabled === false) {
      if (parsed.validDate) {
        const today = new Date().toLocaleDateString("en-CA", {
          timeZone: "America/Sao_Paulo",
        });
        if (parsed.validDate !== today) {
          window.sessionStorage.removeItem(SIGN_SESSION_KEY);
          return true;
        }
      }
      return false;
    }
  } catch {
    /* ignore */
  }
  return true;
}

function statusChip(c: HelpdeskConversation) {
  if (c.status === "pending" || (c.unreadMessages || 0) > 0) {
    return { label: "Aguardando resposta", className: "bg-open-bg text-warn-fg" };
  }
  if (c.status === "closed") return { label: "Finalizada", className: "bg-wash text-muted" };
  return { label: "Em atendimento", className: "bg-progress-bg text-progress" };
}

function asTab(raw: string | null): HelpdeskTab {
  if (raw === "open" || raw === "pending" || raw === "closed") return raw;
  return "pending";
}

type MessagesCache = { messages?: HelpdeskMessage[]; [key: string]: unknown };

type AppMessagePayload = {
  action?: string;
  ticket?: { id?: number | string; status?: string } | null;
  message?: (HelpdeskMessage & { ticketId?: number | string; ticket?: { id?: number | string } | null }) | null;
};

function resolveAppMessageTicketId(payload: AppMessagePayload): number | null {
  const raw =
    payload.ticket?.id ?? payload.message?.ticketId ?? payload.message?.ticket?.id ?? null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function conversationUpdatedAtMs(c: HelpdeskConversation) {
  return Date.parse(c.updatedAt || "") || 0;
}

/** Não lidas primeiro; dentro do grupo, mais recentes no topo. */
function sortInboxConversations(rows: HelpdeskConversation[]) {
  return [...rows].sort((a, b) => {
    const unreadA = a.unreadMessages || 0;
    const unreadB = b.unreadMessages || 0;
    const hasUnreadA = unreadA > 0;
    const hasUnreadB = unreadB > 0;
    if (hasUnreadA !== hasUnreadB) return hasUnreadB ? 1 : -1;
    if (unreadA !== unreadB) return unreadB - unreadA;
    return conversationUpdatedAtMs(b) - conversationUpdatedAtMs(a);
  });
}

type ClosedPhoneGroup = {
  key: string;
  latest: HelpdeskConversation;
  items: HelpdeskConversation[];
};

function conversationPhoneKey(c: HelpdeskConversation) {
  const digits = (c.contact?.number || "").replace(/\D/g, "");
  if (digits.length >= 8) {
    const national = digits.startsWith("55") && digits.length >= 12 ? digits.slice(2) : digits;
    return `n:${national}`;
  }
  if (c.contact?.id) return `c:${c.contact.id}`;
  return `t:${c.id}`;
}

function preferNamedConversation(items: HelpdeskConversation[]) {
  return items.find((c) => (c.contact?.name || "").trim()) || items[0];
}

function groupClosedByPhone(rows: HelpdeskConversation[]): ClosedPhoneGroup[] {
  const map = new Map<string, HelpdeskConversation[]>();
  for (const row of rows) {
    const key = conversationPhoneKey(row);
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  }
  const groups: ClosedPhoneGroup[] = [];
  for (const [key, items] of map) {
    const sorted = [...items].sort((a, b) => conversationUpdatedAtMs(b) - conversationUpdatedAtMs(a));
    groups.push({ key, latest: sorted[0], items: sorted });
  }
  groups.sort((a, b) => conversationUpdatedAtMs(b.latest) - conversationUpdatedAtMs(a.latest));
  return groups;
}

function uniqueQueueChips(items: HelpdeskConversation[]) {
  const seen = new Set<string>();
  const chips: { id: number | "none"; name: string; color?: string }[] = [];
  for (const c of items) {
    const key = c.queue?.id != null ? String(c.queue.id) : "none";
    if (seen.has(key)) continue;
    seen.add(key);
    chips.push(
      c.queue
        ? { id: c.queue.id, name: c.queue.name, color: c.queue.color }
        : { id: "none", name: "Sem fila" },
    );
  }
  return chips;
}

function uniqueWhatsappNames(items: HelpdeskConversation[]) {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const c of items) {
    const name = c.whatsapp?.name?.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

function applyLinkedTicketId(
  qc: ReturnType<typeof useQueryClient>,
  conversationId: number,
  ticketId: number,
) {
  qc.setQueryData<HelpdeskConversation>(["hd-conversation", conversationId], (prev) =>
    prev ? { ...prev, computicket_ticket_id: ticketId } : prev,
  );
  patchConversationInLists(qc, conversationId, (row) => ({
    ...row,
    computicket_ticket_id: ticketId,
  }));
}

function patchConversationInLists(
  qc: ReturnType<typeof useQueryClient>,
  ticketId: number,
  patch: (row: HelpdeskConversation) => HelpdeskConversation,
) {
  const apply = (prev: ConversationListRes | undefined) => {
    if (!prev?.tickets?.length) return prev;
    let changed = false;
    const tickets = prev.tickets.map((row) => {
      if (row.id !== ticketId) return row;
      changed = true;
      return patch(row);
    });
    if (!changed) return prev;
    return { ...prev, tickets: sortInboxConversations(tickets) };
  };
  qc.setQueriesData<ConversationListRes>({ queryKey: ["hd-list"] }, apply);
  qc.setQueriesData<ConversationListRes>({ queryKey: ["hd-list-counts"] }, apply);
}

function removeConversationFromLists(
  qc: ReturnType<typeof useQueryClient>,
  ticketId: number,
) {
  const apply = (prev: ConversationListRes | undefined) => {
    if (!prev?.tickets?.some((row) => row.id === ticketId)) return prev;
    return {
      ...prev,
      tickets: prev.tickets.filter((row) => row.id !== ticketId),
      count: Math.max(0, (prev.count || prev.tickets.length) - 1),
    };
  };
  qc.setQueriesData<ConversationListRes>({ queryKey: ["hd-list"] }, apply);
  qc.setQueriesData<ConversationListRes>({ queryKey: ["hd-list-counts"] }, apply);
}

function extractSentMessage(data: unknown): HelpdeskMessage | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.message && typeof d.message === "object" && !Array.isArray(d.message)) {
    return extractSentMessage(d.message);
  }
  const looksLikeTicket = d.status != null && (d.queueId != null || d.contact != null || d.unreadMessages != null);
  if (looksLikeTicket) return null;
  const body = typeof d.body === "string" ? d.body : undefined;
  const hasMedia = d.mediaUrl != null || d.mediaType != null;
  if (d.id == null || (!body && !hasMedia)) return null;
  return {
    id: String(d.id),
    body,
    fromMe: d.fromMe !== false,
    mediaUrl: (d.mediaUrl as string | null | undefined) ?? null,
    mediaType: (d.mediaType as string | null | undefined) ?? null,
    createdAt: normalizeMessageCreatedAt(d.createdAt),
    ack: typeof d.ack === "number" ? d.ack : undefined,
    isInternal: !!(d.isInternal || d.isPrivate),
    isPrivate: !!(d.isPrivate || d.isInternal),
    quotedMsg: (d.quotedMsg as HelpdeskMessage | null | undefined) ?? null,
    transcription: typeof d.transcription === "string" ? d.transcription : null,
    transcriptionStatus: typeof d.transcriptionStatus === "string" ? d.transcriptionStatus : null,
    transcriptionError: typeof d.transcriptionError === "string" ? d.transcriptionError : null,
  };
}

function readStoredFilters() {
  if (typeof window === "undefined") {
    return { queues: [] as number[], unassigned: true, unassignedOnly: false, mine: false };
  }
  try {
    const raw = window.localStorage.getItem(FILTER_KEY);
    if (!raw) return { queues: [] as number[], unassigned: true, unassignedOnly: false, mine: false };
    const parsed = JSON.parse(raw) as {
      queues?: number[];
      unassigned?: boolean;
      unassignedOnly?: boolean;
      mine?: boolean;
    };
    return {
      queues: Array.isArray(parsed.queues) ? parsed.queues.map(Number).filter((n) => Number.isFinite(n)) : [],
      unassigned: parsed.unassigned !== false,
      unassignedOnly: parsed.unassignedOnly === true,
      mine: parsed.mine === true,
    };
  } catch {
    return { queues: [] as number[], unassigned: true, unassignedOnly: false, mine: false };
  }
}

function isAssignedToEngineUser(c: HelpdeskConversation, engineUserId?: number | null) {
  if (!engineUserId) return false;
  if (c.userId != null && Number(c.userId) === engineUserId) return true;
  if (c.user?.id != null && Number(c.user.id) === engineUserId) return true;
  return false;
}

function applyQueueVisibility(
  rows: HelpdeskConversation[],
  selectedQueues: number[],
  includeUnassigned: boolean,
  unassignedOnly = false,
) {
  if (unassignedOnly) return rows.filter((t) => t.queueId == null);
  if (selectedQueues.length && includeUnassigned) return rows;
  if (selectedQueues.length && !includeUnassigned) return rows.filter((t) => t.queueId != null);
  if (!selectedQueues.length && !includeUnassigned) return rows.filter((t) => t.queueId != null);
  return rows;
}

function InboxConversationRow({
  conversation: c,
  selected,
  nested,
  displayName,
  profilePicUrl,
  queueChips,
  whatsappNames,
  sessionCount,
  expanded,
  onToggleExpand,
  onSelect,
}: {
  conversation: HelpdeskConversation;
  selected: boolean;
  nested?: boolean;
  displayName?: string;
  profilePicUrl?: string | null;
  queueChips?: { id: number | "none"; name: string; color?: string }[];
  whatsappNames?: string[];
  sessionCount?: number;
  expanded?: boolean;
  onToggleExpand?: () => void;
  onSelect: (c: HelpdeskConversation) => void;
}) {
  const chipItem = statusChip(c);
  const name = displayName || contactName(c);
  const queues = queueChips || uniqueQueueChips([c]);
  const connections = whatsappNames || uniqueWhatsappNames([c]);
  const grouped = (sessionCount || 0) > 1;

  return (
    <div
      className={cn(
        "flex w-full border-b border-line hover:bg-wash",
        selected && "bg-progress-bg",
        (c.unreadMessages || 0) > 0 && !selected && "bg-open-bg/40",
        nested && "bg-wash hover:bg-wash",
        nested && selected && "bg-progress-bg",
      )}
    >
      <button
        type="button"
        onClick={() => onSelect(c)}
        className={cn("flex min-w-0 flex-1 gap-3 px-3 py-3 text-left", nested && "pl-8")}
      >
      <span className="relative shrink-0">
        <UserAvatar name={name} src={publicMediaUrl(profilePicUrl ?? c.contact?.profilePicUrl)} size="sm" />
        {c.user?.name ? (
          <span
            className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-inverse text-[8px] font-bold text-on-inverse ring-2 ring-white"
            title={c.user.name}
          >
            {c.user.name.slice(0, 1).toUpperCase()}
          </span>
        ) : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-sm text-ink",
              (c.unreadMessages || 0) > 0 ? "font-bold" : "font-semibold",
            )}
            title={c.contact?.number || name}
          >
            {name}
          </span>
          {grouped ? (
            <span
              className="shrink-0 rounded-full bg-progress-bg px-1.5 py-0.5 text-[10px] font-semibold text-brand"
              title={`${sessionCount} atendimentos neste número`}
              onClick={(e) => {
                if (!onToggleExpand) return;
                e.preventDefault();
                e.stopPropagation();
                onToggleExpand();
              }}
            >
              {sessionCount}
            </span>
          ) : null}
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            <span
              className={cn(
                "text-[11px]",
                (c.unreadMessages || 0) > 0 ? "font-semibold text-open" : "text-muted",
              )}
            >
              {formatClock(c.updatedAt)}
            </span>
            {(c.unreadMessages || 0) > 0 ? (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-open px-1.5 text-[10px] font-bold leading-none text-white">
                {(c.unreadMessages || 0) > 99 ? "99+" : c.unreadMessages}
              </span>
            ) : null}
          </span>
        </span>
        <span className="mt-0.5 block truncate text-[11px] text-muted">
          {grouped
            ? `${sessionCount} atendimentos · ${c.user?.name || "sem atendente"}`
            : `Atendente: ${c.user?.name || "ninguém"}`}
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-1">
          {queues.map((queue) =>
            queue.id === "none" ? (
              <span
                key="none"
                className="rounded bg-wash px-1.5 py-0.5 text-[10px] font-bold uppercase text-muted"
              >
                Sem fila
              </span>
            ) : (
              <span
                key={queue.id}
                className="rounded px-1.5 py-0.5 text-[10px] font-bold uppercase text-white"
                style={{ background: queue.color || "#3b82f6" }}
              >
                {queue.name}
              </span>
            ),
          )}
          {connections.map((name) => (
            <span key={name} className="text-[10px] text-muted">
              {name}
            </span>
          ))}
          {(c.tags || []).map((tag) => (
            <span
              key={tag.id}
              className="rounded px-1.5 py-0.5 text-[10px] font-medium text-white"
              style={{ background: tag.color || "#6b7280" }}
            >
              {tag.name}
            </span>
          ))}
        </span>
        <span className={cn("mt-1 inline-flex rounded px-1.5 py-0.5 text-[10px] font-medium", chipItem.className)}>
          {chipItem.label}
        </span>
        {c.status === "closed" && c.rating?.answered ? (
          <span className="ml-1 inline-flex items-center gap-0.5 rounded bg-open-bg/50 px-1.5 py-0.5 text-[10px] font-semibold text-open">
            <Star className="h-3 w-3 fill-[#f6b91a] text-[#f6b91a]" />
            {c.rating.score}/5
          </span>
        ) : c.status === "closed" && c.rating ? (
          <span className="ml-1 inline-flex rounded bg-wash px-1.5 py-0.5 text-[10px] text-muted">
            Aguardando avaliação
          </span>
        ) : null}
        <span
          className={cn(
            "mt-0.5 block truncate text-xs",
            (c.unreadMessages || 0) > 0 ? "font-semibold text-ink" : "text-muted",
          )}
        >
          {snippet(c.lastMessage)}
        </span>
      </span>
      </button>
      {onToggleExpand ? (
        <button
          type="button"
          aria-label={expanded ? "Ocultar atendimentos deste número" : "Ver atendimentos deste número"}
          title={expanded ? "Ocultar atendimentos" : "Ver atendimentos"}
          onClick={onToggleExpand}
          className="mr-2 mt-3 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted hover:bg-line hover:text-ink"
        >
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", expanded && "rotate-180")} />
        </button>
      ) : null}
    </div>
  );
}

export function HelpdeskWorkspace() {
  const qc = useQueryClient();
  const router = useRouter();
  const params = useSearchParams();
  const { user } = useAuth();
  const isAdmin = ["admin", "administrador", "administrator"].includes((user?.role || "").toLowerCase());

  const [tab, setTab] = useState<HelpdeskTab>(() => asTab(params.get("status")));
  const [activeId, setActiveId] = useState<number | null>(() => {
    const raw = Number(params.get("c") || params.get("conversation") || "");
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  });
  const [selectedQueues, setSelectedQueues] = useState<number[]>(() =>
    (params.get("queues") || "")
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0),
  );
  const [includeUnassigned, setIncludeUnassigned] = useState(() => {
    const raw = params.get("unassigned");
    return raw !== "0" && raw !== "only";
  });
  const [unassignedOnly, setUnassignedOnly] = useState(() => params.get("unassigned") === "only");
  const [mineOnly, setMineOnly] = useState(() => params.get("mine") === "1");
  const [search, setSearch] = useState(() => params.get("q") || "");
  const [filtersReady, setFiltersReady] = useState(false);
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  const [text, setText] = useState("");
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [replyTo, setReplyTo] = useState<HelpdeskMessage | null>(null);
  const [editingMessage, setEditingMessage] = useState<HelpdeskMessage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newConversationOpen, setNewConversationOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [isInternal, setIsInternal] = useState(false);
  const [linkedTicket, setLinkedTicket] = useState<TicketDetail | null>(null);
  const [closeTicketOpen, setCloseTicketOpen] = useState(false);
  const [entryMode, setEntryMode] = useState<"stop" | "add" | null>(null);
  const [ticketFlowLoading, setTicketFlowLoading] = useState(false);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const [knowledgeQuestion, setKnowledgeQuestion] = useState("");
  const [aiAction, setAiAction] = useState<"reply" | "improve" | "query" | "ticket" | "summary" | "triage" | null>(null);
  const [aiMenuAnchor, setAiMenuAnchor] = useState<HTMLElement | null>(null);
  const [aiResult, setAiResult] = useState<AiResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [ticketDefaults, setTicketDefaults] = useState<HelpdeskAiTicketDraft | null>(null);
  const [historyViewId, setHistoryViewId] = useState<number | null>(null);
  const [historyListOpen, setHistoryListOpen] = useState(false);
  const [loadedMsgPage, setLoadedMsgPage] = useState(1);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [olderMessagesError, setOlderMessagesError] = useState<string | null>(null);
  const loadedMsgPageRef = useRef(1);
  const loadingOlderRef = useRef(false);
  const isNearBottomRef = useRef(true);
  const pendingScrollRestoreRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const prevActiveIdRef = useRef<number | null>(null);
  const prevTailIdRef = useRef<string | null>(null);
  const [mediaViewer, setMediaViewer] = useState<MediaViewerItem | null>(null);
  const [shareTarget, setShareTarget] = useState<ShareToChatTarget | null>(null);
  const [expandedPhoneKeys, setExpandedPhoneKeys] = useState<Set<string>>(() => new Set());
  const [listWidth, setListWidth] = useState(LIST_WIDTH_DEFAULT);
  const [mobileListOpen, setMobileListOpen] = useState(false);
  const [signEnabled, setSignEnabled] = useState(true);
  const [signModalOpen, setSignModalOpen] = useState(false);
  const [techPassword, setTechPassword] = useState("");
  const [techPasswordError, setTechPasswordError] = useState<string | null>(null);
  const listPaneRef = useRef<HTMLElement>(null);
  const listDragRef = useRef<{ startX: number; startW: number } | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const socketRef = useRef<Socket | null>(null);
  const triageWatchUntil = useRef(0);
  const ticketInsightsOnRef = useRef(true);
  const activeIdRef = useRef<number | null>(null);
  const tabRef = useRef<HelpdeskTab>(tab);
  const pendingResolveChatId = useRef<number | null>(null);
  const entryContinueRef = useRef(false);
  const justLinkedTicketId = useRef<number | null>(null);
  const [linkedFallback, setLinkedFallback] = useState<{ conversationId: number; ticketId: number } | null>(
    null,
  );
  activeIdRef.current = activeId;
  tabRef.current = tab;

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (params.get("queues") || params.get("unassigned") || params.get("mine")) {
      setFiltersReady(true);
      return;
    }
    const stored = readStoredFilters();
    if (stored.queues.length) setSelectedQueues(stored.queues);
    setIncludeUnassigned(stored.unassignedOnly ? true : stored.unassigned);
    setUnassignedOnly(stored.unassignedOnly);
    setMineOnly(stored.mine);
    setFiltersReady(true);
    // URL vazia: hidrata do localStorage só no cliente
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!filtersReady) return;
    const q = new URLSearchParams();
    q.set("status", tab);
    if (selectedQueues.length) q.set("queues", selectedQueues.join(","));
    if (unassignedOnly) q.set("unassigned", "only");
    else if (!includeUnassigned) q.set("unassigned", "0");
    if (mineOnly) q.set("mine", "1");
    if (debouncedSearch.trim()) q.set("q", debouncedSearch.trim());
    if (activeId) q.set("c", String(activeId));
    router.replace(`/helpdesk?${q}`, { scroll: false });
    window.localStorage.setItem(
      FILTER_KEY,
      JSON.stringify({
        queues: selectedQueues,
        unassigned: includeUnassigned,
        unassignedOnly,
        mine: mineOnly,
      }),
    );
  }, [
    tab,
    selectedQueues,
    includeUnassigned,
    unassignedOnly,
    mineOnly,
    debouncedSearch,
    activeId,
    router,
    filtersReady,
  ]);

  useEffect(() => {
    setListWidth(readListWidth());
    setSignEnabled(readStoredSignEnabled());
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = listDragRef.current;
      if (!drag) return;
      const parentW = listPaneRef.current?.parentElement?.clientWidth;
      setListWidth(clampListWidth(drag.startW + (e.clientX - drag.startX), parentW));
    };
    const onUp = () => {
      if (!listDragRef.current) return;
      listDragRef.current = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setListWidth((w) => {
        window.localStorage.setItem(LIST_WIDTH_KEY, String(w));
        return w;
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  useEffect(() => {
    setAiResult(null);
    setAiError(null);
    setKnowledgeOpen(false);
    setTicketDefaults(null);
    justLinkedTicketId.current = null;
    setLinkedFallback(null);
    setHistoryViewId(null);
  }, [activeId]);

  const health = useQuery({ queryKey: ["hd-health"], queryFn: helpdesk.health, retry: 1 });
  const session = useQuery({
    queryKey: ["hd-engine-token"],
    queryFn: helpdesk.token,
    enabled: !!health.data?.ok,
    refetchInterval: 8 * 60 * 1000,
  });

  const overview = useQuery({
    queryKey: ["hd-overview"],
    queryFn: helpdesk.overview,
    enabled: !!health.data?.ok,
    refetchInterval: 15000,
  });

  const queues = useQuery({
    queryKey: ["hd-queues"],
    queryFn: helpdesk.queues,
    enabled: !!health.data?.ok,
  });

  const connections = useQuery({
    queryKey: ["hd-connections"],
    queryFn: async () => unwrapConnections(await helpdesk.connections()),
    enabled: !!health.data?.ok,
    refetchInterval: 20000,
  });

  const assignees = useQuery({
    queryKey: ["hd-assignees"],
    queryFn: helpdesk.assignees,
    enabled: !!health.data?.ok,
  });

  const quicks = useQuery({
    queryKey: ["hd-quick-messages"],
    queryFn: async () => unwrapQuickMessages(await helpdesk.quickMessages()),
    enabled: !!health.data?.ok,
  });

  const countSource = useQuery({
    queryKey: ["hd-list-counts", tab, debouncedSearch],
    queryFn: () => helpdesk.inbox(tab, debouncedSearch),
    enabled: !!health.data?.ok && tab !== "closed",
    refetchInterval: 15000,
  });

  const list = useQuery({
    queryKey: ["hd-list", tab, selectedQueues, includeUnassigned, debouncedSearch],
    queryFn: () =>
      helpdesk.inbox(tab, debouncedSearch, selectedQueues.length ? selectedQueues : undefined),
    enabled: !!health.data?.ok && tab !== "closed",
    refetchInterval: 12000,
  });

  const closedList = useInfiniteQuery({
    queryKey: ["hd-list-closed", selectedQueues, includeUnassigned, debouncedSearch],
    queryFn: ({ pageParam }) =>
      helpdesk.conversations(
        "closed",
        String(pageParam),
        debouncedSearch,
        selectedQueues.length ? selectedQueues : undefined,
      ),
    initialPageParam: 1,
    getNextPageParam: (lastPage, allPages) =>
      lastPage.hasMore && (lastPage.tickets || []).length > 0 ? allPages.length + 1 : undefined,
    enabled: !!health.data?.ok && tab === "closed",
    refetchOnWindowFocus: false,
  });

  const seededExistingConversations = useRef(false);
  useEffect(() => {
    if (seededExistingConversations.current || !list.data?.tickets?.length) return;
    seededExistingConversations.current = true;
    for (const row of list.data.tickets) rememberHelpdeskConversation(row.id);
  }, [list.data?.tickets]);

  const businessHours = useQuery({
    queryKey: ["hd-business-hours"],
    queryFn: helpdesk.businessHours,
    enabled: !!health.data?.ok,
    staleTime: 30_000,
  });
  const ticketInsightsOn =
    businessHours.isError ||
    (businessHours.isSuccess && businessHours.data?.autoAnalysisEnabled !== false);
  ticketInsightsOnRef.current = ticketInsightsOn;

  const aiSummary = useQuery({
    queryKey: ["hd-ai-summary", activeId],
    queryFn: () => helpdesk.aiSummary(activeId as number),
    enabled: !!activeId && !!health.data?.ok && ticketInsightsOn,
    refetchInterval: query => {
      const data = query.state.data;
      if (data?.status === "pending" || data?.triage?.status === "pending") return 4000;
      if (Date.now() < triageWatchUntil.current) return 4000;
      return false;
    },
  });

  const conversation = useQuery({
    queryKey: ["hd-conversation", activeId],
    queryFn: async () => {
      const data = await helpdesk.conversation(activeId as number);
      const pendingId = justLinkedTicketId.current;
      if (!data.computicket_ticket_id && pendingId) {
        return { ...data, computicket_ticket_id: pendingId };
      }
      if (data.computicket_ticket_id) justLinkedTicketId.current = null;
      return data;
    },
    enabled: !!activeId,
  });

  useEffect(() => {
    const status = conversation.data?.status;
    if (status === "open" || status === "pending") setTab(status);
  }, [conversation.data?.id]);

  useEffect(() => {
    const convId = conversation.data?.id;
    const ticketId = conversation.data?.computicket_ticket_id;
    if (convId && ticketId) {
      setLinkedFallback({ conversationId: convId, ticketId });
    }
  }, [conversation.data?.id, conversation.data?.computicket_ticket_id]);

  const messages = useQuery({
    queryKey: ["hd-messages", activeId],
    queryFn: async () => {
      const ticketId = activeId as number;
      const res = await helpdesk.messages(ticketId, "1");
      const fetched = unwrapMessages(res);
      const prev = qc.getQueryData<MessagesCache>(["hd-messages", ticketId]);
      const preserveOlder = activeIdRef.current === ticketId && loadedMsgPageRef.current > 1;
      return {
        ...res,
        hasMore: preserveOlder
          ? ((prev?.hasMore as boolean | undefined) ?? res.hasMore)
          : res.hasMore,
        messages: retainOptimisticMessages(fetched, prev?.messages, { preserveOlder }),
      };
    },
    enabled: !!activeId,
    refetchOnMount: false,
    staleTime: 4_000,
    refetchInterval: activeId ? 5_000 : false,
  });

  useEffect(() => {
    if (loadedMsgPage === 1 && messages.data) {
      setHasMoreMessages(Boolean(messages.data.hasMore));
    }
  }, [loadedMsgPage, messages.data, activeId]);

  const loadOlderMessages = async () => {
    const ticketId = activeIdRef.current;
    if (!ticketId || loadingOlderRef.current || !hasMoreMessages) return;
    const nextPage = loadedMsgPageRef.current + 1;
    loadingOlderRef.current = true;
    setLoadingOlderMessages(true);
    setOlderMessagesError(null);
    const el = threadRef.current;
    if (el) {
      pendingScrollRestoreRef.current = {
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
      };
    }
    try {
      const res = await helpdesk.messages(ticketId, String(nextPage));
      if (activeIdRef.current !== ticketId) return;
      const older = unwrapMessages(res);
      const nextHasMore = Boolean(res.hasMore) && older.length > 0;
      loadedMsgPageRef.current = nextPage;
      setLoadedMsgPage(nextPage);
      setHasMoreMessages(nextHasMore);
      qc.setQueryData<MessagesCache>(["hd-messages", ticketId], (prev) => ({
        ...prev,
        count: res.count ?? (prev?.count as number | undefined),
        hasMore: nextHasMore,
        messages: mergeOlderMessagesPage(prev?.messages, older),
      }));
    } catch (e) {
      pendingScrollRestoreRef.current = null;
      setOlderMessagesError((e as Error).message || "Não foi possível carregar mensagens anteriores.");
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlderMessages(false);
    }
  };

  const scheduledMessages = useQuery({
    queryKey: ["hd-schedules", activeId],
    queryFn: async () => {
      const res = await helpdesk.schedules(activeId as number);
      return res.schedules || [];
    },
    enabled: !!activeId,
    staleTime: 10_000,
    refetchInterval: activeId ? 30_000 : false,
  });

  const contactId = conversation.data?.contact?.id;
  const contact = useQuery({
    queryKey: ["hd-contact", contactId],
    queryFn: () => helpdesk.contact(contactId as number),
    enabled: !!contactId && contactOpen,
  });
  const contactClientLink = useQuery({
    queryKey: ["hd-contact-client-link", contactId],
    queryFn: () => helpdesk.contactClientLink(contactId as number),
    enabled: !!contactId,
  });

  const engineUserId = session.data?.engineUserId ?? null;

  const rawListTickets = useMemo(() => {
    if (tab !== "closed") return list.data?.tickets || [];
    const seen = new Set<number>();
    const rows: HelpdeskConversation[] = [];
    for (const page of closedList.data?.pages || []) {
      for (const t of page.tickets || []) {
        if (seen.has(t.id)) continue;
        seen.add(t.id);
        rows.push(t);
      }
    }
    return rows;
  }, [tab, list.data?.tickets, closedList.data?.pages]);

  const closedTotalCount = closedList.data?.pages?.[0]?.count ?? rawListTickets.length;

  const visibleTickets = useMemo(
    () =>
      sortInboxConversations(
        applyQueueVisibility(rawListTickets, selectedQueues, includeUnassigned, unassignedOnly),
      ),
    [rawListTickets, selectedQueues, includeUnassigned, unassignedOnly],
  );

  const mineTickets = useMemo(() => {
    if (tab === "pending") return visibleTickets;
    return visibleTickets.filter((t) => isAssignedToEngineUser(t, engineUserId));
  }, [visibleTickets, tab, engineUserId]);

  const tickets = useMemo(() => (mineOnly ? mineTickets : visibleTickets), [mineOnly, mineTickets, visibleTickets]);

  const countBaseTickets = tab === "closed" ? rawListTickets : countSource.data?.tickets || [];

  const scopeAllCount = useMemo(() => {
    const rows = applyQueueVisibility(countBaseTickets, selectedQueues, includeUnassigned, unassignedOnly);
    return rows.length;
  }, [countBaseTickets, selectedQueues, includeUnassigned, unassignedOnly]);

  const scopeMineCount = useMemo(() => {
    const rows = applyQueueVisibility(countBaseTickets, selectedQueues, includeUnassigned, unassignedOnly);
    if (tab === "pending") return rows.length;
    return rows.filter((t) => isAssignedToEngineUser(t, engineUserId)).length;
  }, [countBaseTickets, selectedQueues, includeUnassigned, unassignedOnly, tab, engineUserId]);

  const closedGroups = useMemo(
    () => (tab === "closed" ? groupClosedByPhone(tickets) : []),
    [tab, tickets],
  );

  useEffect(() => {
    if (tab !== "closed" || activeId == null) return;
    const group = closedGroups.find((g) => g.items.some((item) => item.id === activeId));
    if (!group || group.items.length < 2 || group.latest.id === activeId) return;
    setExpandedPhoneKeys((prev) => {
      if (prev.has(group.key)) return prev;
      const next = new Set(prev);
      next.add(group.key);
      return next;
    });
  }, [tab, activeId, closedGroups]);

  useEffect(() => {
    setReplyTo(null);
    setEditingMessage(null);
    setPendingFile(null);
    setScheduleOpen(false);
    setHistoryListOpen(false);
    setLoadedMsgPage(1);
    loadedMsgPageRef.current = 1;
    setHasMoreMessages(false);
    setLoadingOlderMessages(false);
    loadingOlderRef.current = false;
    setOlderMessagesError(null);
    isNearBottomRef.current = true;
    pendingScrollRestoreRef.current = null;
  }, [activeId]);

  const selectConversation = (c: HelpdeskConversation) => {
    setActiveId(c.id);
    setError(null);
    setContactOpen(false);
    setMobileListOpen(false);
    if ((c.unreadMessages || 0) > 0) {
      patchConversationInLists(qc, c.id, (row) => ({ ...row, unreadMessages: 0 }));
    }
  };

  async function addSharedContact(contact: ParsedVCard) {
    const phone = contact.phones[0];
    if (!phone?.digits) throw new Error("Contato sem telefone");
    await helpdesk.createContact({
      name: contact.name || phone.number,
      number: phone.digits,
    });
  }

  async function openSharedContactChat(contact: ParsedVCard) {
    const phone = contact.phones[0];
    if (!phone?.digits) throw new Error("Contato sem telefone");
    const listed = await helpdesk.contacts({ search: phone.digits });
    let found =
      (listed.contacts || []).find((row) => phoneDigitsMatch(row.number, phone.digits)) || null;
    if (!found?.id) {
      found = await helpdesk.createContact({
        name: contact.name || phone.number,
        number: phone.digits,
      });
    }
    if (!found?.id) throw new Error("Não foi possível resolver o contato");
    const started = await helpdesk.startConversation({
      contactId: found.id,
      ...(conversation.data?.queueId ? { queueId: conversation.data.queueId } : {}),
    });
    setTab("open");
    setMineOnly(false);
    setActiveId(started.id);
    setError(null);
    setContactOpen(false);
    qc.invalidateQueries({ queryKey: ["hd-list"] });
    qc.invalidateQueries({ queryKey: ["hd-overview"] });
    qc.invalidateQueries({ queryKey: ["hd-list-counts"] });
    qc.setQueryData(["hd-conversation", started.id], started);
  }

  const togglePhoneGroup = (key: string) => {
    setExpandedPhoneKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const listIsError = tab === "closed" ? closedList.isError : list.isError;
  const listErrorMessage = ((tab === "closed" ? closedList.error : list.error) as Error | null)?.message;

  const queueCounts = useMemo(() => {
    const map = new Map<number | "none", number>();
    for (const t of countBaseTickets) {
      const key = t.queueId ?? "none";
      map.set(key, (map.get(key) || 0) + 1);
    }
    return map;
  }, [countBaseTickets]);

  const counts = {
    open: overview.data?.summary?.active ?? list.data?.count ?? 0,
    pending: overview.data?.summary?.pending ?? 0,
    closed: 0,
  };
  if (tab === "open") counts.open = list.data?.count ?? counts.open;
  if (tab === "pending") counts.pending = list.data?.count ?? counts.pending;
  if (tab === "closed") counts.closed = closedTotalCount;

  const unread = overview.data?.summary?.newMessages || 0;
  const waitingReply = tickets.filter((t) => (t.unreadMessages || 0) > 0).length;
  const allSelected = selectedQueues.length === 0 && includeUnassigned && !unassignedOnly;
  const queueFilterValue = unassignedOnly
    ? "none"
    : selectedQueues.length >= 1
      ? String(selectedQueues[0])
      : "all";
  const selectedQueueMeta = (queues.data || []).find((q) => String(q.id) === queueFilterValue);
  const queueFilterCount = unassignedOnly
    ? (queueCounts.get("none") ?? 0)
    : selectedQueues.length >= 1
      ? (queueCounts.get(selectedQueues[0]) ?? 0)
      : countBaseTickets.length;
  const connected = (connections.data || []).some((c) => (c.status || "").toLowerCase() === "connected");
  const connectionLabel = connections.isError
    ? "Status da conexão indisponível"
    : connected
      ? "WhatsApp conectado"
      : (connections.data || []).length
        ? "WhatsApp desconectado"
        : "Sem conexão WhatsApp";

  const invalidateInbox = (id?: number) => {
    qc.invalidateQueries({ queryKey: ["hd-list"] });
    qc.invalidateQueries({ queryKey: ["hd-list-closed"] });
    qc.invalidateQueries({ queryKey: ["hd-list-counts"] });
    qc.invalidateQueries({ queryKey: ["hd-overview"] });
    qc.invalidateQueries({ queryKey: ["dashboard-helpdesk-ratings"] });
    if (id) {
      qc.invalidateQueries({ queryKey: ["hd-conversation", id] });
      qc.invalidateQueries({ queryKey: ["hd-messages", id] });
    }
  };

  const assume = useMutation({
    mutationFn: (id: number) => helpdesk.assume(id),
    onSuccess: (ticket) => {
      setTab("open");
      setActiveId(ticket.id);
      invalidateInbox(ticket.id);
    },
    onError: (e: Error) => setError(e.message),
  });
  const resolve = useMutation({
    mutationFn: (id: number) => helpdesk.resolve(id),
    onSuccess: (ticket) => {
      const closedId = ticket?.id || activeId;
      if (closedId) removeConversationFromLists(qc, closedId);
      setActiveId(null);
      invalidateInbox();
      if (ticket.rating_warning) setError(ticket.rating_warning);
    },
    onError: (e: Error) => setError(e.message),
  });
  const resendRating = useMutation({
    mutationFn: (id: number) => helpdesk.resendRating(id),
    onSuccess: (_, id) => {
      invalidateInbox(id);
      setError(null);
    },
    onError: (e: Error) => setError(e.message),
  });

  const abortTicketCloseFlow = () => {
    pendingResolveChatId.current = null;
    entryContinueRef.current = false;
    setEntryMode(null);
    setCloseTicketOpen(false);
    setLinkedTicket(null);
  };

  const openCloseTicketFlow = async (conversationId: number, ticketId: number) => {
    setTicketFlowLoading(true);
    setError(null);
    try {
      const ticket = await flask.get<TicketDetail>(`/tickets/api/${ticketId}`);
      if (ticket.status === "fechado" || ticket.status === "cancelado") {
        if (window.confirm("Resolver esta conversa? O chamado vinculado já está encerrado.")) {
          resolve.mutate(conversationId);
        }
        return;
      }
      pendingResolveChatId.current = conversationId;
      setLinkedTicket(ticket);
      const entries = ticket.time_entries || [];
      if (ticket.status === "em_andamento") {
        setCloseTicketOpen(false);
        setEntryMode("stop");
      } else if (entries.length === 0) {
        setCloseTicketOpen(false);
        setEntryMode("add");
      } else {
        setEntryMode(null);
        setCloseTicketOpen(true);
      }
    } catch (e) {
      abortTicketCloseFlow();
      setError(e instanceof Error ? e.message : "Erro ao carregar chamado vinculado");
    } finally {
      setTicketFlowLoading(false);
    }
  };

  const handleResolverClick = () => {
    const conv = conversation.data;
    if (!conv || conv.status !== "open") return;
    const ticketId =
      conv.computicket_ticket_id ??
      (linkedFallback?.conversationId === conv.id ? linkedFallback.ticketId : null);
    if (!ticketId) {
      if (window.confirm("Resolver esta conversa?")) resolve.mutate(conv.id);
      return;
    }
    void openCloseTicketFlow(conv.id, ticketId);
  };

  const onLinkedTicketClosed = () => {
    const chatId = pendingResolveChatId.current;
    pendingResolveChatId.current = null;
    if (chatId) resolve.mutate(chatId);
  };
  const reopen = useMutation({
    mutationFn: (id: number) => helpdesk.reopen(id),
    onSuccess: (ticket) => {
      setTab(ticket?.status === "pending" ? "pending" : "open");
      if (ticket?.id) setActiveId(ticket.id);
      invalidateInbox(ticket?.id);
    },
    onError: (e: Error) => setError(e.message),
  });
  const giveBack = useMutation({
    mutationFn: (id: number) => helpdesk.pending(id),
    onSuccess: () => {
      setActiveId(null);
      setTab("pending");
      invalidateInbox();
    },
    onError: (e: Error) => setError(e.message),
  });
  const reject = useMutation({
    mutationFn: (id: number) => helpdesk.reject(id),
    onSuccess: (ticket) => {
      dismissHelpdeskNotificationToasts(ticket?.id);
      removeConversationFromLists(qc, ticket?.id || activeId || 0);
      setActiveId(null);
      setTab("closed");
      invalidateInbox(ticket?.id);
    },
    onError: (e: Error) => setError(e.message),
  });
  const transfer = useMutation({
    mutationFn: (payload: TransferPayload) => helpdesk.transfer(activeId as number, payload),
    onSuccess: (ticket) => {
      setTransferOpen(false);
      if (ticket?.status === "pending") {
        setTab("pending");
        setActiveId(ticket.id);
      } else if (ticket?.id) {
        setTab("open");
        setActiveId(ticket.id);
      }
      invalidateInbox(ticket?.id);
      if (ticket?.id) qc.invalidateQueries({ queryKey: ["hd-ai-summary", ticket.id] });
    },
    onError: (e: Error) => setError(e.message),
  });
  const createSchedule = useMutation({
    mutationFn: (payload: { body: string; sendAt: string }) =>
      helpdesk.createSchedule(activeId as number, payload),
    onSuccess: () => {
      setScheduleOpen(false);
      setError(null);
      if (activeId) qc.invalidateQueries({ queryKey: ["hd-schedules", activeId] });
    },
    onError: (e: Error) => setError(e.message),
  });
  const cancelSchedule = useMutation({
    mutationFn: (scheduleId: number) => helpdesk.cancelSchedule(activeId as number, scheduleId),
    onSuccess: () => {
      if (activeId) qc.invalidateQueries({ queryKey: ["hd-schedules", activeId] });
    },
    onError: (e: Error) => setError(e.message),
  });
  const verifyTechPassword = useMutation({
    mutationFn: (password: string) => helpdesk.verifyTechnicalPassword(password),
    onSuccess: (res) => {
      setSignEnabled(false);
      if (typeof window !== "undefined") {
        window.sessionStorage.setItem(
          SIGN_SESSION_KEY,
          JSON.stringify({ enabled: false, validDate: res?.valid_date }),
        );
      }
      setTechPassword("");
      setTechPasswordError(null);
      setSignModalOpen(false);
    },
    onError: (e: Error) => {
      setTechPasswordError(e.message || "Senha técnica inválida.");
    },
  });
  const send = useMutation({
    mutationFn: (vars: {
      ticketId: number;
      body: string;
      isInternal: boolean;
      rawText: string;
      quotedMsg?: HelpdeskMessage | null;
    }) =>
      helpdesk.send(vars.ticketId, vars.body, {
        isInternal: vars.isInternal,
        quotedMsg:
          vars.quotedMsg && !isTempMessageId(vars.quotedMsg.id) ? { id: vars.quotedMsg.id } : undefined,
      }),
    onMutate: async (vars) => {
      // Limpa o draft antes do await para bloquear reenvio (Enter duplo) no mesmo ciclo.
      setText("");
      setIsInternal(false);
      setReplyTo(null);
      setError(null);
      const previous = qc.getQueryData<MessagesCache>(["hd-messages", vars.ticketId]);
      const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const optimistic: HelpdeskMessage = {
        id: tempId,
        body: vars.body,
        fromMe: true,
        createdAt: new Date().toISOString(),
        ack: 0,
        quotedMsg: vars.quotedMsg || undefined,
        ...(vars.isInternal ? { isInternal: true, isPrivate: true } : {}),
      };
      qc.setQueryData<MessagesCache>(["hd-messages", vars.ticketId], (prev) => ({
        ...prev,
        messages: mergeMessageIntoThread(prev?.messages, optimistic),
      }));
      return { previous, ticketId: vars.ticketId, tempId, rawText: vars.rawText, wasInternal: vars.isInternal };
    },
    onSuccess: (data, vars, ctx) => {
      const sent = extractSentMessage(data);
      if (sent) {
        qc.setQueryData<MessagesCache>(["hd-messages", vars.ticketId], (prev) => ({
          ...prev,
          messages: mergeMessageIntoThread(
            (prev?.messages || []).map((m) => (ctx?.tempId && m.id === ctx.tempId ? { ...m, ...sent } : m)),
            sent,
          ),
        }));
      }
      // Não invalidar hd-messages aqui: o POST costuma retornar antes do job persistir a msg.
      qc.invalidateQueries({ queryKey: ["hd-list"] });
      qc.invalidateQueries({ queryKey: ["hd-list-counts"] });
      qc.invalidateQueries({ queryKey: ["hd-overview"] });
    },
    onError: (e: Error, vars, ctx) => {
      if (ctx?.previous && ctx.ticketId) {
        qc.setQueryData(["hd-messages", ctx.ticketId], ctx.previous);
      }
      if (ctx?.rawText != null) setText(ctx.rawText);
      if (ctx?.wasInternal) setIsInternal(true);
      if (vars.quotedMsg) setReplyTo(vars.quotedMsg);
      setError(e.message);
    },
  });
  const sendFile = useMutation({
    mutationFn: (vars: {
      ticketId: number;
      file: File;
      body: string;
      rawText: string;
      quotedMsg?: HelpdeskMessage | null;
    }) =>
      helpdesk.sendMedia(
        vars.ticketId,
        vars.file,
        vars.body,
        vars.quotedMsg && !isTempMessageId(vars.quotedMsg.id) ? vars.quotedMsg.id : undefined,
      ),
    onMutate: async (vars) => {
      setText("");
      setReplyTo(null);
      setError(null);
      const previous = qc.getQueryData<MessagesCache>(["hd-messages", vars.ticketId]);
      const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const mediaType = vars.file.type || "application/octet-stream";
      const objectUrl = isInlinePlayableMedia(mediaType, vars.file.name)
        ? URL.createObjectURL(vars.file)
        : null;
      const optimistic: HelpdeskMessage = {
        id: tempId,
        body: vars.body || (vars.file.type.startsWith("audio/") ? "Áudio" : vars.file.name),
        fromMe: true,
        createdAt: new Date().toISOString(),
        ack: 0,
        mediaType,
        mediaUrl: objectUrl,
        quotedMsg: vars.quotedMsg || undefined,
      };
      qc.setQueryData<MessagesCache>(["hd-messages", vars.ticketId], (prev) => ({
        ...prev,
        messages: mergeMessageIntoThread(prev?.messages, optimistic),
      }));
      return { previous, ticketId: vars.ticketId, tempId, objectUrl, rawText: vars.rawText };
    },
    onSuccess: (data, vars) => {
      setPendingFile(null);
      if (fileRef.current) fileRef.current.value = "";
      const sent = extractSentMessage(data);
      if (sent) {
        qc.setQueryData<MessagesCache>(["hd-messages", vars.ticketId], (prev) => ({
          ...prev,
          messages: mergeMessageIntoThread(prev?.messages, sent),
        }));
      }
      // Media sync costuma persistir antes do 200; ainda assim evita refetch que apague o otimista.
      qc.invalidateQueries({ queryKey: ["hd-list"] });
    },
    onError: (e: Error, vars, ctx) => {
      if (ctx?.objectUrl) URL.revokeObjectURL(ctx.objectUrl);
      if (ctx?.previous && ctx.ticketId) {
        qc.setQueryData(["hd-messages", ctx.ticketId], ctx.previous);
      }
      if (ctx?.rawText != null) setText(ctx.rawText);
      if (vars.quotedMsg) setReplyTo(vars.quotedMsg);
      setError(e.message);
    },
  });

  function attachComposerFile(file: File) {
    if (!activeId || current?.status !== "open") return;
    const tooBig = helpdeskMediaSizeError(file);
    if (tooBig) {
      setError(tooBig);
      return;
    }
    if (editingMessage) {
      setEditingMessage(null);
    }
    setError(null);
    setPendingFile(file);
  }

  const sendVoiceRef = useRef<(file: File) => void>(() => {});
  sendVoiceRef.current = (voice) => {
    if (!activeId || current?.status !== "open") return;
    sendFile.mutate({
      ticketId: activeId,
      file: voice,
      body: "",
      rawText: "",
      quotedMsg: replyTo,
    });
  };
  const recorder = useAudioRecorder({
    onAutoStop: (voice) => sendVoiceRef.current(voice),
  });

  useEffect(() => () => recorder.cancel(), [activeId, recorder.cancel]);

  async function startRecording() {
    if (!activeId || current?.status !== "open" || editingMessage) return;
    setError(null);
    try {
      await recorder.start();
    } catch (err) {
      setError(audioRecorderErrorMessage(err));
    }
  }

  async function sendRecording() {
    const voice = await recorder.stop();
    if (!voice) {
      setError("Gravação muito curta.");
      return;
    }
    sendVoiceRef.current(voice);
  }

  function startReply(m: HelpdeskMessage) {
    setReplyTo(m);
    setEditingMessage(null);
    if (m.isInternal || m.isPrivate) setIsInternal(true);
  }

  function startEdit(m: HelpdeskMessage) {
    setEditingMessage(m);
    setReplyTo(null);
    setText(m.body || "");
    setIsInternal(!!(m.isInternal || m.isPrivate));
  }

  function confirmDeleteMessage(m: HelpdeskMessage) {
    if (!activeId || isTempMessageId(m.id)) return;
    const viaWhatsApp = !!m.fromMe && !(m.isInternal || m.isPrivate);
    const ok = window.confirm(
      viaWhatsApp
        ? "Excluir esta mensagem? Ela também será apagada no WhatsApp."
        : "Excluir esta mensagem?",
    );
    if (!ok) return;
    deleteMessage.mutate({ ticketId: activeId, message: m });
  }

  const editMessage = useMutation({
    mutationFn: (vars: { ticketId: number; messageId: string; body: string; rawText: string }) =>
      helpdesk.edit(vars.ticketId, vars.messageId, vars.body),
    onMutate: async (vars) => {
      setText("");
      setEditingMessage(null);
      setError(null);
      const previous = qc.getQueryData<MessagesCache>(["hd-messages", vars.ticketId]);
      qc.setQueryData<MessagesCache>(["hd-messages", vars.ticketId], (prev) => ({
        ...prev,
        messages: (prev?.messages || []).map((row) =>
          row.id === vars.messageId ? { ...row, body: vars.body, isEdited: true } : row,
        ),
      }));
      return { previous, ticketId: vars.ticketId, rawText: vars.rawText };
    },
    onSuccess: (data, vars) => {
      if (data && typeof data === "object" && "id" in (data as object)) {
        qc.setQueryData<MessagesCache>(["hd-messages", vars.ticketId], (prev) => ({
          ...prev,
          messages: mergeMessageIntoThread(prev?.messages, data as HelpdeskMessage),
        }));
      }
    },
    onError: (e: Error, vars, ctx) => {
      if (ctx?.previous && ctx.ticketId) {
        qc.setQueryData(["hd-messages", ctx.ticketId], ctx.previous);
      }
      if (ctx?.rawText != null) {
        setText(ctx.rawText);
        setEditingMessage({ id: vars.messageId, body: ctx.rawText, fromMe: true });
      }
      setError(e.message);
    },
  });

  const deleteMessage = useMutation({
    mutationFn: (vars: { ticketId: number; message: HelpdeskMessage }) =>
      helpdesk.remove(vars.ticketId, vars.message.id),
    onMutate: async (vars) => {
      setError(null);
      const previous = qc.getQueryData<MessagesCache>(["hd-messages", vars.ticketId]);
      qc.setQueryData<MessagesCache>(["hd-messages", vars.ticketId], (prev) => ({
        ...prev,
        messages: (prev?.messages || []).map((row) =>
          row.id === vars.message.id ? { ...row, isDeleted: true } : row,
        ),
      }));
      return { previous, ticketId: vars.ticketId };
    },
    onSuccess: (data, vars) => {
      if (data && typeof data === "object" && "id" in (data as object)) {
        qc.setQueryData<MessagesCache>(["hd-messages", vars.ticketId], (prev) => ({
          ...prev,
          messages: mergeMessageIntoThread(prev?.messages, data as HelpdeskMessage),
        }));
      }
    },
    onError: (e: Error, _vars, ctx) => {
      if (ctx?.previous && ctx.ticketId) {
        qc.setQueryData(["hd-messages", ctx.ticketId], ctx.previous);
      }
      setError(e.message);
    },
  });

  const saveContact = useMutation({
    mutationFn: (payload: { name: string; email: string; notes: string }) => {
      const extras = [...(contact.data?.extraInfo || [])];
      const idx = extras.findIndex((e) => (e.name || "").toLowerCase() === "observações");
      if (idx >= 0) extras[idx] = { ...extras[idx], name: "Observações", value: payload.notes };
      else extras.push({ name: "Observações", value: payload.notes });
      return helpdesk.updateContact(contactId as number, { name: payload.name, email: payload.email, extraInfo: extras });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["hd-contact", contactId] });
      if (activeId) qc.invalidateQueries({ queryKey: ["hd-conversation", activeId] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const thread = useMemo(
    () => sortMessagesChronologically(messages.data?.messages || []),
    [messages.data?.messages],
  );
  const threadTailId = thread.length ? thread[thread.length - 1]?.id : null;

  const handleThreadScroll = () => {
    const el = threadRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 120;
    if (el.scrollTop <= 60 && hasMoreMessages && !loadingOlderRef.current) {
      void loadOlderMessages();
    }
  };

  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    const pendingRestore = pendingScrollRestoreRef.current;
    if (pendingRestore) {
      pendingScrollRestoreRef.current = null;
      const restore = () => {
        const delta = el.scrollHeight - pendingRestore.scrollHeight;
        el.scrollTop = pendingRestore.scrollTop + Math.max(0, delta);
      };
      restore();
      requestAnimationFrame(restore);
      prevActiveIdRef.current = activeId;
      prevTailIdRef.current = threadTailId;
      return;
    }
    const conversationChanged = prevActiveIdRef.current !== activeId;
    const tailChanged = prevTailIdRef.current !== threadTailId;
    const lastMsg = thread.length ? thread[thread.length - 1] : null;
    const shouldPin =
      conversationChanged ||
      (tailChanged && (isNearBottomRef.current || !!lastMsg?.fromMe));
    prevActiveIdRef.current = activeId;
    prevTailIdRef.current = threadTailId;
    if (!shouldPin) return;
    const pin = () => {
      el.scrollTop = el.scrollHeight;
    };
    pin();
    requestAnimationFrame(pin);
  }, [thread, threadTailId, activeId]);

  useEffect(() => {
    const engine: EngineSession | undefined = session.data;
    if (!engine?.token || !engine.engineUrl) return;
    const socketUrl = resolveEngineSocketUrl(engine.engineUrl);
    const socket = io(
      socketUrl,
      engineSocketOptions(engine.token, { sameOrigin: isEngineSocketSameOrigin(socketUrl) }),
    );
    socketRef.current = socket;
    const refresh = () => {
      qc.invalidateQueries({ queryKey: ["hd-list"] });
      qc.invalidateQueries({ queryKey: ["hd-list-closed"] });
      qc.invalidateQueries({ queryKey: ["hd-list-counts"] });
      qc.invalidateQueries({ queryKey: ["hd-overview"] });
      qc.invalidateQueries({ queryKey: ["hd-conversation"] });
      // Badge: reconciliar com delay para não zerar o bump otimista do NotificationCenter.
      window.setTimeout(() => {
        void qc.invalidateQueries({ queryKey: ["helpdesk-nav-badge"] });
      }, 4000);
    };
    const joinRooms = () => {
      socket.emit("joinTickets", "pending");
      socket.emit("joinTickets", "open");
      socket.emit("joinTickets", "closed");
      socket.emit("joinNotification");
      if (activeIdRef.current) socket.emit("joinChatBox", String(activeIdRef.current));
    };
    // `connect` dispara antes do servidor registrar join*; `ready` é o sinal certo.
    socket.on("connect", joinRooms);
    socket.on("ready", joinRooms);
    socket.on(`company-${engine.companyId}-ticket`, (payload: {
      action?: string;
      ticketId?: number | string;
      ticket?: { id?: number | string; status?: string } | null;
    }) => {
      const support =
        String(payload.ticket?.status || "").toLowerCase() === "support" ||
        Boolean((payload.ticket as { isSupport?: boolean } | null)?.isSupport);
      if (support) return;
      const ticketId = Number(payload.ticket?.id ?? payload.ticketId);
      const status = String(payload.ticket?.status || "").toLowerCase();
      const leftInbox =
        payload.action === "delete" || isClosedHelpdeskStatus(status);
      if (Number.isFinite(ticketId) && ticketId > 0 && leftInbox) {
        removeConversationFromLists(qc, ticketId);
        dismissHelpdeskNotificationToasts(ticketId);
        if (activeIdRef.current === ticketId && isClosedHelpdeskStatus(status)) {
          qc.setQueryData<HelpdeskConversation>(["hd-conversation", ticketId], (prev) =>
            prev ? { ...prev, status: status || "closed" } : prev,
          );
        }
      } else if (Number.isFinite(ticketId) && ticketId > 0 && status && status !== tabRef.current) {
        removeConversationFromLists(qc, ticketId);
        if (status !== "pending") dismissHelpdeskNotificationToasts(ticketId);
      }
      refresh();
    });
    socket.on(`company-${engine.companyId}-appMessage`, (payload: AppMessagePayload) => {
      const ticketId = resolveAppMessageTicketId(payload);
      const openId = activeIdRef.current;
      const incoming = payload.message;
      const ticketStatus = String(payload.ticket?.status || "").toLowerCase();
      if (ticketStatus === "support" || Boolean((payload.ticket as { isSupport?: boolean } | null)?.isSupport)) {
        return;
      }
      if (isClosedHelpdeskStatus(ticketStatus)) {
        if (ticketId) {
          removeConversationFromLists(qc, ticketId);
          dismissHelpdeskNotificationToasts(ticketId);
        }
        refresh();
        return;
      }
      const fromClient = !!incoming && !incoming.fromMe && !(incoming.isInternal || incoming.isPrivate);

      if (ticketId && fromClient && ticketId !== openId) {
        const preview =
          snippet(incoming.body) ||
          (incoming.mediaType ? `[${incoming.mediaType}]` : "") ||
          "Nova mensagem";
        patchConversationInLists(qc, ticketId, (row) => ({
          ...row,
          unreadMessages: Math.max(0, row.unreadMessages || 0) + 1,
          lastMessage: preview || row.lastMessage,
          updatedAt: incoming.createdAt || new Date().toISOString(),
        }));
      }

      refresh();
      if (ticketInsightsOnRef.current && ticketId && fromClient && ticketStatus === "pending") {
        triageWatchUntil.current = Date.now() + 25000;
        void qc.invalidateQueries({ queryKey: ["hd-ai-summary", ticketId] });
      }
      if (ticketId && openId && ticketId === openId && incoming?.id) {
        qc.setQueryData<MessagesCache>(["hd-messages", openId], (prev) => ({
          ...prev,
          messages: mergeMessageIntoThread(prev?.messages, incoming as HelpdeskMessage, {
            insertIfMissing: payload.action !== "update",
          }),
        }));
        patchConversationInLists(qc, ticketId, (row) => ({
          ...row,
          unreadMessages: 0,
          lastMessage: snippet(incoming.body) || row.lastMessage,
          updatedAt: incoming.createdAt || row.updatedAt,
        }));
      }
    });
    socket.on(`company-${engine.companyId}-whatsappSession`, () => {
      qc.invalidateQueries({ queryKey: ["hd-connections"] });
    });
    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [session.data?.token, session.data?.engineUrl, session.data?.companyId, qc]);

  useEffect(() => {
    const socket = socketRef.current;
    if (!socket || !activeId) return;
    socket.emit("joinChatBox", String(activeId));
    return () => {
      socket.emit("leaveChatBox", String(activeId));
    };
  }, [activeId, session.data?.token]);

  const current = conversation.data;
  const linkedTicketId =
    current?.computicket_ticket_id ??
    (linkedFallback && linkedFallback.conversationId === current?.id ? linkedFallback.ticketId : null);
  const canReply = current?.status === "open";
  const assignedName = current?.user?.name;
  const quickItems = quicks.data || [];
  const slash = text.startsWith("/") ? text.slice(1).toLowerCase() : "";
  const quickMatches = slash
    ? quickItems.filter((q) => q.shortcode.toLowerCase().includes(slash) || q.message.toLowerCase().includes(slash))
    : quickOpen
      ? quickItems
      : [];

  const grouped = useMemo(() => {
    const out: { day: string; items: HelpdeskMessage[] }[] = [];
    for (const msg of thread) {
      const day = formatDay(msg.createdAt) || "";
      const last = out[out.length - 1];
      if (!last || last.day !== day) out.push({ day, items: [msg] });
      else last.items.push(msg);
    }
    return out;
  }, [thread]);

  const engineDown = health.isFetched && !health.data?.ok;

  function setQueueFilter(value: string) {
    if (value === "all") {
      setSelectedQueues([]);
      setIncludeUnassigned(true);
      setUnassignedOnly(false);
      return;
    }
    if (value === "none") {
      setSelectedQueues([]);
      setIncludeUnassigned(true);
      setUnassignedOnly(true);
      return;
    }
    const id = Number(value);
    if (!Number.isFinite(id) || id <= 0) return;
    setSelectedQueues([id]);
    setIncludeUnassigned(false);
    setUnassignedOnly(false);
  }

  function insertQuick(item: QuickMessage) {
    setText(item.message);
    setQuickOpen(false);
  }

  function submitComposer() {
    if (recorder.recording) return;
    if (send.isPending || sendFile.isPending || editMessage.isPending || !activeId) return;
    const rawText = text;
    if (editingMessage && !isTempMessageId(editingMessage.id)) {
      const body = rawText.trim();
      if (!body) return;
      editMessage.mutate({
        ticketId: activeId,
        messageId: editingMessage.id,
        body,
        rawText,
      });
      return;
    }
    const quotingInternal = !!(replyTo?.isInternal || replyTo?.isPrivate);
    const sendingInternal = isInternal || quotingInternal;
    if (pendingFile) {
      sendFile.mutate({
        ticketId: activeId,
        file: pendingFile,
        body: withAgentSignature(rawText, user?.name, sendingInternal, signEnabled),
        rawText,
        quotedMsg: replyTo,
      });
      return;
    }
    const body = withAgentSignature(rawText, user?.name, sendingInternal, signEnabled);
    if (!body.trim()) return;
    send.mutate({
      ticketId: activeId,
      body,
      isInternal: sendingInternal,
      rawText,
      quotedMsg: replyTo,
    });
  }

  async function suggestReply() {
    if (!current) return;
    setAiAction("reply");
    setAiError(null);
    try {
      const result = await helpdesk.aiSuggestReply(current.id);
      setAiResult({
        kind: "text",
        title: "Sugestão de resposta",
        draft: result.draft || "",
        sources: result.sources || [],
      });
    } catch (e) {
      setAiError(e instanceof Error ? e.message : "Não foi possível gerar a sugestão");
    } finally {
      setAiAction(null);
    }
  }

  async function improveText() {
    if (!current || !text.trim()) return;
    setAiAction("improve");
    setAiError(null);
    try {
      const result = await helpdesk.aiImprove(current.id, text.trim());
      setAiResult({
        kind: "text",
        title: "Texto melhorado",
        draft: result.draft || "",
        sources: result.sources || [],
      });
    } catch (e) {
      setAiError(e instanceof Error ? e.message : "Não foi possível melhorar o texto");
    } finally {
      setAiAction(null);
    }
  }

  async function askKnowledge() {
    if (!knowledgeQuestion.trim()) return;
    setAiAction("query");
    setAiError(null);
    try {
      const result = await helpdesk.aiQuery(knowledgeQuestion.trim(), current?.id);
      setAiResult({
        kind: "text",
        title: "Consulta ao conhecimento",
        draft: result.draft || "",
        sources: result.sources || [],
      });
      setKnowledgeOpen(false);
      setKnowledgeQuestion("");
    } catch (e) {
      setAiError(e instanceof Error ? e.message : "Não foi possível consultar o conhecimento");
    } finally {
      setAiAction(null);
    }
  }

  async function suggestTicket() {
    if (!current) return;
    setAiAction("ticket");
    setAiError(null);
    try {
      const result = await helpdesk.aiSuggestTicket(current.id);
      const link = contactClientLink.data?.link || null;
      setAiResult({
        kind: "ticket",
        title: "Sugestão de chamado",
        ticket: ticketDefaultsFromConversation(current, link, result.ticket),
        sources: result.sources || [],
      });
    } catch (e) {
      setAiError(e instanceof Error ? e.message : "Não foi possível gerar o rascunho do chamado");
    } finally {
      setAiAction(null);
    }
  }

  return (
    <div
      className="relative flex h-0 min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes("Files")) e.preventDefault();
      }}
    >
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {current && mobileListOpen ? (
          <div
            className="absolute inset-0 z-20 bg-black/45 md:hidden"
            onClick={() => setMobileListOpen(false)}
          />
        ) : null}
        <aside
          ref={listPaneRef}
          style={{ "--hd-list-w": `${listWidth}px` } as React.CSSProperties}
          className={cn(
            "relative min-h-0 min-w-0 shrink-0 flex-col overflow-hidden border-r border-line bg-surface md:flex md:w-[var(--hd-list-w)]",
            !current
              ? "flex w-full"
              : mobileListOpen
                ? "absolute inset-y-0 left-0 z-30 flex w-[min(100%,340px)] shadow-2xl md:static md:z-auto md:shadow-none"
                : "hidden",
          )}
        >
          <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "inline-flex h-2.5 w-2.5 rounded-full",
                  connected ? "bg-done" : "bg-open",
                )}
                title={connectionLabel}
                aria-label={connectionLabel}
              />
              <span className="text-xs font-semibold text-navy md:hidden">Atendimentos</span>
            </div>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => setNewConversationOpen(true)}
                disabled={engineDown}
                className="rounded-md p-1 text-brand hover:bg-progress-bg disabled:cursor-not-allowed disabled:opacity-40"
                title="Nova conversa"
                aria-label="Nova conversa"
              >
                <Plus className="h-4 w-4" />
              </button>
              {isAdmin ? (
                <Link
                  href="/configuracoes?tab=whatsapp&section=conexoes"
                  className="rounded-md p-1 text-brand hover:bg-progress-bg"
                  title="Configurar WhatsApp"
                >
                  <Settings className="h-4 w-4" />
                </Link>
              ) : null}
              {current ? (
                <button
                  type="button"
                  onClick={() => setMobileListOpen(false)}
                  className="ml-1 inline-flex items-center gap-1 rounded-md bg-wash px-2 py-1 text-xs font-medium text-navy hover:bg-line md:hidden"
                  title="Recolher lista de conversas"
                  aria-label="Recolher lista de conversas"
                >
                  <PanelLeftClose className="h-3.5 w-3.5" />
                  Recolher
                </button>
              ) : null}
            </div>
          </div>
          <div className="flex border-b border-line">
            {TAB_META.map((t) => {
              const count = t.key === "open" ? counts.open : t.key === "pending" ? counts.pending : counts.closed;
              const active = tab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => {
                    setTab(t.key);
                    setError(null);
                  }}
                  className={cn(
                    "relative flex-1 truncate px-1 py-3 text-[11px] font-semibold uppercase tracking-wide",
                    active ? "text-brand" : "text-muted hover:text-ink",
                  )}
                >
                  {t.label}
                  {t.key !== "closed" && count > 0 ? (
                    <span className="ml-1 inline-flex min-w-[18px] items-center justify-center rounded-full bg-open px-1.5 text-[10px] text-white">
                      {count}
                    </span>
                  ) : null}
                  {active ? <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-brand" /> : null}
                </button>
              );
            })}
          </div>

          <div className="px-3 py-2">
            <label className="flex items-center gap-2 rounded-lg border border-line bg-wash px-2 py-1.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-muted" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar conversa ou número"
                className="min-w-0 w-full bg-transparent text-sm outline-none placeholder:text-muted"
              />
            </label>
          </div>

          <div className="flex items-stretch gap-1.5 border-b border-line px-3 pb-3">
            {tab !== "pending" ? (
              <div
                className="grid shrink-0 grid-cols-2 gap-0.5 rounded-lg border border-line bg-wash p-0.5"
                role="group"
                aria-label="Atribuição"
              >
                <button
                  type="button"
                  onClick={() => setMineOnly(true)}
                  className={cn(
                    "rounded-md px-1.5 py-1.5 text-[11px] font-semibold transition-colors",
                    mineOnly ? "bg-inverse text-on-inverse shadow-sm" : "text-muted hover:text-ink",
                  )}
                  title="Conversas atribuídas a você nesta aba"
                >
                  Meus
                  <span className="ml-0.5 tabular-nums opacity-80">{scopeMineCount}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMineOnly(false)}
                  className={cn(
                    "rounded-md px-1.5 py-1.5 text-[11px] font-semibold transition-colors",
                    !mineOnly ? "bg-brand text-white shadow-sm" : "text-muted hover:text-ink",
                  )}
                  title="Todas as conversas visíveis nesta aba"
                >
                  Todos
                  <span className="ml-0.5 tabular-nums opacity-80">{scopeAllCount}</span>
                </button>
              </div>
            ) : null}

            <label className="relative min-w-0 flex-1">
              <span className="sr-only">Filtrar por fila</span>
              {selectedQueueMeta?.color || queueFilterValue === "none" ? (
                <span
                  className="pointer-events-none absolute left-2 top-1/2 h-2 w-2 -translate-y-1/2 rounded-full"
                  style={{
                    background:
                      queueFilterValue === "none" ? "#6b7280" : selectedQueueMeta?.color || "#3b82f6",
                  }}
                />
              ) : null}
              <select
                value={queueFilterValue}
                onChange={(e) => setQueueFilter(e.target.value)}
                className={cn(
                  "h-full w-full appearance-none rounded-lg border border-line bg-wash py-1.5 pr-12 text-xs font-medium text-ink outline-none focus:border-brand",
                  selectedQueueMeta?.color || queueFilterValue === "none" ? "pl-5" : "pl-2",
                )}
              >
                <option value="all">
                  Todas as filas ({scopeAllCount})
                </option>
                <option value="none">Sem fila ({queueCounts.get("none") ?? 0})</option>
                {(queues.data || []).map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.name} ({queueCounts.get(q.id) ?? 0})
                  </option>
                ))}
              </select>
              <span className="pointer-events-none absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                <span className="rounded-full bg-progress-bg px-1.5 py-0.5 text-[10px] font-semibold text-brand">
                  {queueFilterCount}
                </span>
                <ChevronDown className="h-3.5 w-3.5 text-muted" />
              </span>
            </label>
          </div>
          <p className="px-3 pb-2 text-[11px] text-muted">
            {mineOnly && tab !== "pending" ? "Filtro Meus · " : ""}
            {tab === "closed"
              ? `${closedGroups.length} contato${closedGroups.length === 1 ? "" : "s"}${
                  tickets.length !== closedGroups.length
                    ? ` · ${tickets.length} atendimento${tickets.length === 1 ? "" : "s"}`
                    : ""
                }`
              : `${tickets.length} conversa${tickets.length === 1 ? "" : "s"}`}
            {unread ? ` · ${unread} não lida` : ""}
            {waitingReply ? ` · ${waitingReply} aguardando resposta` : ""}
          </p>

          {engineDown ? (
            <div className="mx-3 mb-2 rounded-lg bg-open-bg px-3 py-2 text-xs text-open">
              Engine WhatsApp offline. Suba o serviço e recarregue.
            </div>
          ) : null}
          {error ? <p className="px-3 pb-2 text-xs text-open">{error}</p> : null}

          <div className="min-h-0 flex-1 basis-0 overflow-y-auto overscroll-contain">
            {listIsError ? (
              <p className="px-4 py-10 text-center text-sm text-open">
                Não foi possível carregar as conversas. {listErrorMessage}
              </p>
            ) : tickets.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-muted">
                {mineOnly
                  ? tab === "pending"
                    ? "Nenhuma conversa aguardando nas filas selecionadas"
                    : "Nenhuma conversa sua nesta aba"
                  : allSelected
                    ? "Nenhuma conversa nesta aba"
                    : unassignedOnly
                      ? "Nenhuma conversa sem fila"
                      : "Nenhuma conversa nestas filas"}
              </p>
            ) : tab === "closed" ? (
              closedGroups.map((group) => {
                const named = preferNamedConversation(group.items);
                const grouped = group.items.length > 1;
                const expanded = expandedPhoneKeys.has(group.key);
                const anySelected = group.items.some((item) => item.id === activeId);
                return (
                  <div key={group.key}>
                    <InboxConversationRow
                      conversation={group.latest}
                      selected={group.latest.id === activeId || (!expanded && anySelected)}
                      displayName={contactName(named)}
                      profilePicUrl={named.contact?.profilePicUrl}
                      queueChips={uniqueQueueChips(group.items)}
                      whatsappNames={uniqueWhatsappNames(group.items)}
                      sessionCount={grouped ? group.items.length : undefined}
                      expanded={expanded}
                      onToggleExpand={grouped ? () => togglePhoneGroup(group.key) : undefined}
                      onSelect={selectConversation}
                    />
                    {expanded
                      ? group.items.slice(1).map((item) => (
                          <InboxConversationRow
                            key={item.id}
                            conversation={item}
                            selected={activeId === item.id}
                            nested
                            onSelect={selectConversation}
                          />
                        ))
                      : null}
                  </div>
                );
              })
            ) : (
              tickets.map((c) => (
                <InboxConversationRow
                  key={c.id}
                  conversation={c}
                  selected={activeId === c.id}
                  onSelect={selectConversation}
                />
              ))
            )}
            {tab === "closed" && closedList.hasNextPage ? (
              <div className="border-t border-line/60 p-3 text-center">
                <button
                  type="button"
                  disabled={closedList.isFetchingNextPage}
                  onClick={() => void closedList.fetchNextPage()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-wash disabled:opacity-50"
                >
                  {closedList.isFetchingNextPage ? (
                    <>
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                      Carregando…
                    </>
                  ) : (
                    <>
                      Carregar mais conversas ({rawListTickets.length}
                      {closedTotalCount > rawListTickets.length ? `/${closedTotalCount}` : ""})
                    </>
                  )}
                </button>
              </div>
            ) : null}
          </div>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Redimensionar lista de conversas"
            title="Arraste para ajustar a largura"
            className="absolute inset-y-0 right-0 z-10 hidden w-1.5 cursor-col-resize touch-none hover:bg-brand/40 active:bg-brand/50 md:block"
            onPointerDown={(e) => {
              e.preventDefault();
              listDragRef.current = { startX: e.clientX, startW: listWidth };
              document.body.style.cursor = "col-resize";
              document.body.style.userSelect = "none";
            }}
          />
        </aside>

        <section
          className={cn(
            "min-h-0 min-w-0 flex-1 basis-0 flex-col overflow-hidden bg-chat",
            current ? "flex" : "hidden md:flex",
          )}
        >
          {current ? (
            <ComposerAttachZone
              enabled={canReply && !editingMessage && !recorder.recording}
              onFiles={(files) => {
                const file = files[0];
                if (file) attachComposerFile(file);
              }}
              className="flex min-h-0 flex-1 basis-0 flex-col overflow-hidden"
            >
            <div
              key={current.id}
              className="flex min-h-0 flex-1 basis-0 flex-col overflow-hidden"
            >
              <header className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-2 border-b border-chat-border bg-surface px-3 py-2 md:gap-x-3 md:px-4 md:py-2.5">
                <button
                  type="button"
                  onClick={() => setMobileListOpen((v) => !v)}
                  className="relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-wash px-2.5 text-xs font-semibold text-navy hover:bg-line md:hidden"
                  title="Abrir menu de conversas (Aguardando, Abertas, Finalizadas)"
                  aria-label="Abrir menu de conversas"
                  aria-expanded={mobileListOpen}
                >
                  <PanelLeftOpen className="h-4 w-4 text-brand" />
                  <span className="hidden xs:inline">Conversas</span>
                  {counts.pending + unread > 0 ? (
                    <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-open px-1.5 text-[10px] font-bold text-white">
                      {counts.pending + unread > 99 ? "99+" : counts.pending + unread}
                    </span>
                  ) : null}
                </button>
                <div className="flex min-w-0 flex-1 basis-36 flex-col gap-1 overflow-hidden">
                  <button
                    type="button"
                    className="flex min-w-0 items-center gap-2.5 text-left md:gap-3"
                    onClick={() => setContactOpen(true)}
                    title="Ver contato"
                  >
                    <span className="shrink-0">
                      <UserAvatar name={contactName(current)} src={publicMediaUrl(current.contact?.profilePicUrl)} />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-ink">
                        {contactName(current)} #{current.id}
                      </p>
                      <p className="truncate text-xs text-muted">
                        Atribuído à: {assignedName || "ninguém"}
                        {current.queue?.name ? ` · ${current.queue.name}` : " · sem fila"}
                      </p>
                    </div>
                  </button>
                  {linkedTicketId ? (
                    <Link
                      href={`/tickets/${linkedTicketId}`}
                      className="ml-[3.25rem] w-fit max-w-[calc(100%-3.25rem)] truncate rounded-md bg-progress-bg px-2 py-0.5 text-[11px] font-semibold text-brand hover:underline"
                    >
                      Chamado #{linkedTicketId}
                    </Link>
                  ) : null}
                </div>
                <div className="no-scrollbar relative ml-auto flex max-w-full items-center gap-1.5 overflow-x-auto md:flex-wrap md:justify-end md:gap-2">
                  {current.status === "pending" ? (
                    <button
                      type="button"
                      onClick={() => assume.mutate(current.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink hover:bg-wash"
                    >
                      <Hand className="h-3.5 w-3.5 shrink-0" />
                      Assumir
                    </button>
                  ) : null}
                  {current.status === "pending" ? (
                    <button
                      type="button"
                      disabled={reject.isPending}
                      onClick={() => {
                        if (
                          confirm(
                            "Rejeitar esta conversa? Ela será encerrada sem atendimento e sem pesquisa de satisfação.",
                          )
                        ) {
                          reject.mutate(current.id);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-open/40 px-3 py-1.5 text-xs font-medium text-open hover:bg-open-bg disabled:opacity-50"
                    >
                      <Ban className="h-3.5 w-3.5 shrink-0" />
                      {reject.isPending ? "Rejeitando…" : "Rejeitar"}
                    </button>
                  ) : null}
                  {current.status !== "closed" ? (
                    <button
                      type="button"
                      onClick={() => setTransferOpen(true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink hover:bg-wash"
                    >
                      <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" />
                      Transferir
                    </button>
                  ) : null}
                  {current.status !== "closed" ? (
                    <button
                      type="button"
                      onClick={() => setScheduleOpen(true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink hover:bg-wash"
                    >
                      <CalendarClock className="h-3.5 w-3.5 shrink-0" />
                      Agendar
                    </button>
                  ) : null}
                  {current.status === "open" ? (
                    <button
                      type="button"
                      onClick={() => giveBack.mutate(current.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink hover:bg-wash"
                    >
                      <Undo2 className="h-3.5 w-3.5 shrink-0" />
                      Devolver
                    </button>
                  ) : null}
                  {current.status !== "closed" && !linkedTicketId ? (
                    <button
                      type="button"
                      onClick={() => {
                        setTicketDefaults(
                          ticketDefaultsFromConversation(current, contactClientLink.data?.link || null),
                        );
                        setCreateOpen(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink hover:bg-wash"
                    >
                      <Ticket className="h-3.5 w-3.5 shrink-0" />
                      Abrir chamado
                    </button>
                  ) : null}
                  {current.status === "open" ? (
                    <button
                      type="button"
                      disabled={ticketFlowLoading || resolve.isPending}
                      onClick={handleResolverClick}
                      className="inline-flex items-center gap-1 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5 shrink-0" />
                      {ticketFlowLoading ? "Carregando…" : "Resolver"}
                    </button>
                  ) : null}
                  {(current.history?.length || 0) > 0 ? (
                    <button
                      type="button"
                      onClick={() => setHistoryListOpen(true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-wash"
                      title="Ver conversas anteriores deste contato"
                    >
                      <History className="h-3.5 w-3.5 shrink-0" />
                      <span>Histórico ({current.history!.length})</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setContactOpen(true)}
                    className="rounded-lg p-1.5 text-muted hover:bg-wash"
                    title="Dados do contato"
                    aria-label="Dados do contato"
                  >
                    <MoreVertical className="h-4 w-4" />
                  </button>
                </div>
              </header>

              {(scheduledMessages.data || []).length > 0 ? (
                <div className="flex shrink-0 flex-col gap-1.5 border-b border-chat-border bg-wash/40 px-4 py-2">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted">
                    Mensagens agendadas ({scheduledMessages.data?.length})
                  </p>
                  <ul className="space-y-1.5">
                    {(scheduledMessages.data || []).map((item) => (
                      <li
                        key={item.id}
                        className="flex items-start justify-between gap-3 rounded-lg bg-surface px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-ink">{formatScheduleWhen(item.sendAt)}</p>
                          <p className="mt-0.5 line-clamp-2 text-muted">{item.body}</p>
                        </div>
                        <button
                          type="button"
                          disabled={cancelSchedule.isPending}
                          onClick={() => {
                            if (confirm("Cancelar este agendamento?")) {
                              cancelSchedule.mutate(item.id);
                            }
                          }}
                          className="shrink-0 font-semibold text-open hover:underline disabled:opacity-50"
                        >
                          Cancelar
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {current.status === "closed" && current.rating ? (
                <div className="flex shrink-0 items-center justify-between gap-3 border-b border-chat-border bg-open-bg/30 px-4 py-2 text-xs">
                  {current.rating.answered ? (
                    <div className="min-w-0">
                      <span className="inline-flex items-center gap-1 font-semibold text-open">
                        <Star className="h-4 w-4 fill-[#f6b91a] text-[#f6b91a]" />
                        Atendimento avaliado com {current.rating.score}/5
                      </span>
                      {current.rating.comment ? (
                        <span className="ml-2 text-muted">“{current.rating.comment}”</span>
                      ) : null}
                    </div>
                  ) : (
                    <>
                      <span className="text-muted">Pesquisa enviada; aguardando resposta do cliente.</span>
                      <button
                        type="button"
                        onClick={() => resendRating.mutate(current.id)}
                        disabled={resendRating.isPending}
                        className="shrink-0 font-semibold text-brand hover:underline disabled:opacity-50"
                      >
                        {resendRating.isPending ? "Reenviando…" : "Reenviar pesquisa"}
                      </button>
                    </>
                  )}
                </div>
              ) : null}

              {ticketInsightsOn ? (
                <ConversationSummaryCard summary={aiSummary.data} loading={aiSummary.isFetching && aiSummary.data?.status === "pending"} />
              ) : null}
              {ticketInsightsOn ? (
              <ConversationTriageCard
                key={current.id}
                triage={aiSummary.data?.triage}
                loading={aiSummary.data?.triage?.status === "pending"}
                queues={queues.data || []}
                assignees={assignees.data || []}
                ticketHref={linkedTicketId ? `/tickets/${linkedTicketId}` : null}
                onOpenTicket={
                  !linkedTicketId && current.status !== "closed"
                    ? () => {
                        const triage = aiSummary.data?.triage;
                        setTicketDefaults(
                          ticketDefaultsFromConversation(current, contactClientLink.data?.link || null, {
                            title: triage?.categoria
                              ? `${triage.categoria}${triage.sistema ? ` · ${triage.sistema}` : ""}`
                              : undefined,
                            description: triage?.motivo || undefined,
                          }),
                        );
                        setCreateOpen(true);
                      }
                    : undefined
                }
                onSave={async (payload) => {
                  await helpdesk.correctAiTriage(current.id, payload);
                  await qc.invalidateQueries({ queryKey: ["hd-ai-summary", current.id] });
                }}
              />
              ) : null}

              <div
                ref={threadRef}
                onScroll={handleThreadScroll}
                className="min-h-0 flex-1 basis-0 space-y-3 overflow-y-auto overscroll-contain px-4 py-4 [overflow-anchor:none]"
              >
                {hasMoreMessages ? (
                  <div className="flex flex-col items-center gap-1.5 pb-1">
                    <button
                      type="button"
                      disabled={loadingOlderMessages}
                      onClick={() => void loadOlderMessages()}
                      className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/90 px-3.5 py-1.5 text-xs font-medium text-ink shadow-sm hover:bg-wash disabled:opacity-60"
                    >
                      {loadingOlderMessages ? (
                        <>
                          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                          Carregando mensagens anteriores…
                        </>
                      ) : (
                        <>
                          <History className="h-3.5 w-3.5 text-muted" />
                          Carregar mensagens anteriores
                          {typeof messages.data?.count === "number" && messages.data.count > thread.length
                            ? ` (${messages.data.count - thread.length} restante${messages.data.count - thread.length === 1 ? "" : "s"})`
                            : ""}
                        </>
                      )}
                    </button>
                    {olderMessagesError ? (
                      <p className="text-center text-[11px] text-open">{olderMessagesError}</p>
                    ) : null}
                  </div>
                ) : messages.isSuccess && (current.history?.length || 0) > 0 ? (
                  <div className="flex justify-center pb-1">
                    <button
                      type="button"
                      onClick={() => setHistoryListOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/90 px-3.5 py-1 text-[11px] font-medium text-muted shadow-sm hover:border-brand/40 hover:text-ink"
                    >
                      <History className="h-3.5 w-3.5 text-brand" />
                      Início desta conversa · Ver {current.history!.length} conversa
                      {current.history!.length === 1 ? "" : "s"} anterior
                      {current.history!.length === 1 ? "" : "es"}
                    </button>
                  </div>
                ) : null}
                {messages.isError ? (
                  <p className="rounded-lg bg-open-bg px-3 py-2 text-center text-xs text-open">
                    Não foi possível carregar as mensagens. {(messages.error as Error).message}
                  </p>
                ) : null}
                {messages.isSuccess && grouped.length === 0 ? (
                  <p className="py-10 text-center text-sm text-muted">Nenhuma mensagem nesta conversa</p>
                ) : null}
                {grouped.map((group, gi) => (
                  <div key={`${group.day}-${gi}`}>
                    {group.day ? (
                      <p className="mb-3 text-center">
                        <span className="rounded-full bg-surface/80 px-3 py-1 text-[11px] text-muted shadow-sm">{group.day}</span>
                      </p>
                    ) : null}
                    {group.items.map((m, idx) => {
                      const system = m.isInternal || m.isPrivate;
                      const mine = !!m.fromMe && !system;
                      const audio = !!(m.mediaUrl && mediaKind(m.mediaType, m.mediaUrl) === "audio");
                      const persisted = !isTempMessageId(m.id);
                      const canAct = canReply && persisted && !m.isDeleted;
                      const canForward = persisted && !m.isDeleted && !!current;
                      const anydeskId =
                        !m.isDeleted && !isContactShareMessage(m.mediaType, m.body)
                          ? findAnyDeskIds(m.body || "")[0]
                          : undefined;
                      return (
                        <div key={`${m.id}-${idx}`} className={cn("mb-2 flex", system ? "justify-center" : mine ? "justify-end" : "justify-start")}>
                          <div
                            className={cn(
                              "group/msg relative max-w-[75%] rounded-lg text-sm shadow-sm",
                              isContactShareMessage(m.mediaType, m.body) ? "px-1.5 py-1.5" : "px-3 py-1.5",
                              audio && "w-[min(18rem,75%)]",
                              system
                                ? "bg-note text-center text-xs text-note-fg"
                                : mine
                                  ? "rounded-tr-none bg-bubble-out text-ink"
                                  : "rounded-tl-none bg-bubble-in text-ink",
                            )}
                          >
                            {canAct || canForward || anydeskId ? (
                              <MessageActions
                                align={mine || system ? "start" : "end"}
                                canReply={canAct}
                                canForward={canForward}
                                canOpenAnyDesk={!!anydeskId}
                                canEdit={
                                  canAct &&
                                  !!m.fromMe &&
                                  !isMediaMessage(m) &&
                                  !isContactShareMessage(m.mediaType, m.body)
                                }
                                canDelete={canAct && !!m.fromMe}
                                onReply={() => startReply(m)}
                                onForward={() => {
                                  if (!current) return;
                                  const excerpt = snippet(m.body);
                                  setShareTarget({
                                    payload: {
                                      kind: "helpdesk",
                                      id: current.id,
                                      title: contactName(current),
                                      subtitle: excerpt || undefined,
                                      url: `/helpdesk?c=${current.id}`,
                                    },
                                    mediaUrl: publicMediaUrl(m.mediaUrl),
                                    mediaName: m.mediaUrl?.split("/").pop()?.split("?")[0] || "midia",
                                  });
                                }}
                                onOpenAnyDesk={() => anydeskId && openAnyDesk(anydeskId)}
                                onEdit={() => startEdit(m)}
                                onDelete={() => confirmDeleteMessage(m)}
                              />
                            ) : null}
                            {system ? <p className="mb-1 text-[10px] font-semibold uppercase">Nota interna</p> : null}
                            {m.isDeleted ? (
                              <p className="italic text-muted">Esta mensagem foi apagada</p>
                            ) : (
                              <>
                                {m.quotedMsg?.body || m.quotedMsg?.isDeleted ? (
                                  <p className="mb-1 border-l-2 border-brand/50 pl-2 text-[11px] text-muted">
                                    {m.quotedMsg.isDeleted ? (
                                      "Mensagem apagada"
                                    ) : isContactShareMessage(m.quotedMsg.mediaType, m.quotedMsg.body) ? (
                                      snippet(m.quotedMsg.body) || "Contato compartilhado"
                                    ) : (
                                      <WhatsAppFormattedText text={snippet(m.quotedMsg.body)} />
                                    )}
                                  </p>
                                ) : null}
                                {m.mediaUrl ? (
                                  <ThreadMedia
                                    mediaUrl={m.mediaUrl}
                                    mediaType={m.mediaType}
                                    onOpen={setMediaViewer}
                                    onReady={() => {
                                      const el = threadRef.current;
                                      if (el && isNearBottomRef.current) el.scrollTop = el.scrollHeight;
                                    }}
                                  />
                                ) : null}
                                {audio && current?.id ? (
                                  <AudioTranscript message={m} conversationId={current.id} />
                                ) : null}
                                {m.body && !(audio && isPlaceholderAudioBody(m.body)) ? (
                                  isContactShareMessage(m.mediaType, m.body) ? (
                                    <MessageBodyContent
                                      message={m}
                                      onChat={openSharedContactChat}
                                      onAdd={addSharedContact}
                                    />
                                  ) : (
                                    <p className="whitespace-pre-wrap break-words">
                                      <WhatsAppFormattedText text={m.body} />
                                    </p>
                                  )
                                ) : isContactShareMessage(m.mediaType, m.body) ? (
                                  <MessageBodyContent
                                    message={m}
                                    onChat={openSharedContactChat}
                                    onAdd={addSharedContact}
                                  />
                                ) : null}
                              </>
                            )}
                            <p className="mt-0.5 text-right text-[10px] text-muted">
                              {formatClock(m.createdAt)}
                              {m.isEdited && !m.isDeleted ? " · editada" : ""}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>

              {canReply ? (
                <form
                  className="relative shrink-0 border-t border-chat-border bg-chat-composer px-3 py-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitComposer();
                  }}
                >
                  {pendingFile ? (
                    <ComposerFilePreview
                      file={pendingFile}
                      onClear={() => {
                        setPendingFile(null);
                        if (fileRef.current) fileRef.current.value = "";
                      }}
                    />
                  ) : null}
                  {editingMessage ? (
                    <ComposerContextBanner
                      title="Editando mensagem"
                      preview={snippet(editingMessage.body)}
                      onClear={() => {
                        setEditingMessage(null);
                        setText("");
                      }}
                    />
                  ) : replyTo ? (
                    <ComposerContextBanner
                      title="Respondendo"
                      preview={snippet(replyTo.body) || (replyTo.mediaUrl ? "Mídia" : "")}
                      onClear={() => setReplyTo(null)}
                    />
                  ) : null}
                  {quickMatches.length ? (
                    <div className="absolute inset-x-3 bottom-full z-10 mb-1 max-h-48 overflow-y-auto rounded-lg border border-line bg-surface py-1 shadow-lg">
                      {quickMatches.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className="block w-full px-3 py-2 text-left hover:bg-wash"
                          onClick={() => insertQuick(item)}
                        >
                          <span className="text-xs font-semibold text-brand">/{item.shortcode}</span>
                          <span className="mt-0.5 block truncate text-sm text-ink">{item.message}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {aiResult ? (
                    <AiDraftPanel
                      result={aiResult}
                      onDraftChange={(draft) =>
                        setAiResult((value) => (value?.kind === "text" ? { ...value, draft } : value))
                      }
                      onApplyText={() => {
                        if (aiResult.kind === "text") setText(aiResult.draft);
                        setAiResult(null);
                      }}
                      onApplyTicket={() => {
                        if (aiResult.kind !== "ticket") return;
                        if (linkedTicketId) {
                          setAiError("Esta conversa já possui um chamado ativo.");
                          setAiResult(null);
                          return;
                        }
                        setTicketDefaults(
                          ticketDefaultsFromConversation(
                            current,
                            contactClientLink.data?.link || null,
                            aiResult.ticket,
                          ),
                        );
                        setCreateOpen(true);
                      }}
                      onClose={() => setAiResult(null)}
                    />
                  ) : null}
                  {aiError ? (
                    <div className="mb-2 flex items-start justify-between gap-2 rounded-lg bg-open-bg px-3 py-2 text-xs text-open">
                      <span>{aiError}</span>
                      <button type="button" onClick={() => setAiError(null)} aria-label="Fechar erro">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : null}
                  {recorder.recording ? (
                    <ComposerRecordingBar
                      elapsedMs={recorder.elapsedMs}
                      sending={sendFile.isPending || recorder.status === "stopping"}
                      onCancel={() => recorder.cancel()}
                      onSend={() => void sendRecording()}
                    />
                  ) : (
                  <div className="flex items-end gap-1.5 sm:gap-2">
                    <span className="hidden h-9 shrink-0 items-center justify-center text-muted sm:inline-flex">
                      <Smile className="h-5 w-5" />
                    </span>
                    <button
                      type="button"
                      onClick={() => setQuickOpen((v) => !v)}
                      className={cn("inline-flex h-9 shrink-0 items-center justify-center text-muted hover:text-ink", quickOpen && "text-brand")}
                      aria-label="Mensagens rápidas"
                      title="Mensagens rápidas"
                    >
                      <Zap className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => fileRef.current?.click()}
                      className="inline-flex h-9 shrink-0 items-center justify-center text-muted hover:text-ink disabled:opacity-40"
                      aria-label="Anexar"
                      disabled={!!editingMessage}
                    >
                      <Paperclip className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => setAiMenuAnchor((cur) => (cur ? null : e.currentTarget))}
                      className={cn(
                        "inline-flex h-9 shrink-0 items-center justify-center text-muted hover:text-ink",
                        (aiMenuAnchor || aiAction) && "text-brand",
                      )}
                      aria-label="Copiloto"
                      title="Copiloto"
                      aria-expanded={!!aiMenuAnchor}
                      aria-haspopup="menu"
                    >
                      {aiAction ? (
                        <LoaderCircle className="h-5 w-5 animate-spin" />
                      ) : (
                        <Bot className="h-5 w-5" />
                      )}
                    </button>
                    {aiMenuAnchor ? (
                      <FloatingMenu
                        anchor={aiMenuAnchor}
                        width={220}
                        onClose={() => setAiMenuAnchor(null)}
                      >
                        <div className="border-b border-line px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
                          Copiloto
                        </div>
                        <AiMenuItem
                          label="Sugerir resposta"
                          pending={aiAction === "reply"}
                          disabled={aiAction !== null}
                          onClick={() => {
                            setAiMenuAnchor(null);
                            void suggestReply();
                          }}
                        />
                        <AiMenuItem
                          label="Melhorar texto"
                          pending={aiAction === "improve"}
                          disabled={aiAction !== null || !text.trim()}
                          onClick={() => {
                            setAiMenuAnchor(null);
                            void improveText();
                          }}
                        />
                        {ticketInsightsOn ? (
                          <AiMenuItem
                            label="Gerar resumo"
                            pending={aiAction === "summary"}
                            disabled={aiAction !== null}
                            onClick={() => {
                              setAiMenuAnchor(null);
                              setAiAction("summary");
                              void helpdesk.requestAiSummary(current.id)
                                .then(() => qc.invalidateQueries({ queryKey: ["hd-ai-summary", current.id] }))
                                .catch((e: Error) => setAiError(e.message))
                                .finally(() => setAiAction(null));
                            }}
                          />
                        ) : null}
                        {ticketInsightsOn ? (
                          <AiMenuItem
                            label="Classificar"
                            pending={aiAction === "triage"}
                            disabled={aiAction !== null}
                            onClick={() => {
                              setAiMenuAnchor(null);
                              setAiAction("triage");
                              void helpdesk.requestAiTriage(current.id)
                                .then(() => qc.invalidateQueries({ queryKey: ["hd-ai-summary", current.id] }))
                                .catch((e: Error) => setAiError(e.message))
                                .finally(() => setAiAction(null));
                            }}
                          />
                        ) : null}
                        <AiMenuItem
                          label="Consultar conhecimento"
                          icon={<BookOpen className="h-3.5 w-3.5" />}
                          pending={aiAction === "query"}
                          disabled={aiAction !== null}
                          onClick={() => {
                            setAiMenuAnchor(null);
                            setAiError(null);
                            setKnowledgeOpen(true);
                          }}
                        />
                        <AiMenuItem
                          label="Gerar ticket"
                          icon={<FilePlus2 className="h-3.5 w-3.5" />}
                          pending={aiAction === "ticket"}
                          disabled={aiAction !== null}
                          onClick={() => {
                            setAiMenuAnchor(null);
                            void suggestTicket();
                          }}
                        />
                      </FloatingMenu>
                    ) : null}
                    <input
                      ref={fileRef}
                      type="file"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) attachComposerFile(file);
                        e.target.value = "";
                      }}
                    />
                    <ComposerTextarea
                      value={text}
                      onChange={(e) => {
                        setText(e.target.value);
                        if (!e.target.value.startsWith("/")) setQuickOpen(false);
                      }}
                      onSubmitShortcut={submitComposer}
                      className="bg-surface"
                      placeholder={isInternal ? "Nota interna (não vai para o WhatsApp)" : "Digite uma mensagem ou /atalho"}
                      autoComplete="off"
                      title="Cole uma imagem (Ctrl+V) ou arraste um arquivo · Shift+Enter para quebrar linha"
                    />
                    <button
                      type="button"
                      role="switch"
                      aria-checked={signEnabled}
                      aria-label="Assinar mensagens"
                      onClick={() => {
                        if (!signEnabled) {
                          setSignEnabled(true);
                          if (typeof window !== "undefined") {
                            window.sessionStorage.removeItem(SIGN_SESSION_KEY);
                          }
                          return;
                        }
                        setTechPassword("");
                        setTechPasswordError(null);
                        setSignModalOpen(true);
                      }}
                      title={
                        signEnabled
                          ? `Assinando mensagens como *${(user?.name || "ATENDENTE").toUpperCase()}* (clique para desativar com senha técnica)`
                          : "Assinatura desativada nesta sessão (clique para ativar)"
                      }
                      className={cn(
                        "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors",
                        signEnabled
                          ? "border-brand/30 bg-progress-bg text-brand"
                          : "border-line bg-surface text-muted hover:text-ink",
                      )}
                    >
                      <span
                        className={cn(
                          "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors",
                          signEnabled ? "bg-brand" : "bg-muted/40",
                        )}
                      >
                        <span
                          className={cn(
                            "inline-block h-3 w-3 rounded-full bg-white shadow-sm transition-transform",
                            signEnabled ? "translate-x-3.5" : "translate-x-0.5",
                          )}
                        />
                      </span>
                      <span className="hidden sm:inline">Assinar</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsInternal((v) => !v)}
                      className={cn("inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md", isInternal ? "bg-note text-note-fg" : "text-muted hover:text-ink")}
                      title="Mensagem interna"
                    >
                      <Lock className="h-4 w-4" />
                    </button>
                    {text.trim() || pendingFile || editingMessage ? (
                      <button
                        type="submit"
                        disabled={
                          send.isPending ||
                          sendFile.isPending ||
                          editMessage.isPending ||
                          (!text.trim() && !pendingFile)
                        }
                        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand text-white disabled:opacity-40"
                        aria-label="Enviar"
                      >
                        <Send className="h-4 w-4" />
                      </button>
                    ) : (
                      <ComposerMicButton
                        disabled={sendFile.isPending}
                        onClick={() => void startRecording()}
                      />
                    )}
                  </div>
                  )}
                </form>
              ) : (
                <div className="flex shrink-0 items-center justify-center gap-3 border-t border-chat-border bg-surface px-4 py-3 text-xs text-muted">
                  {current.status === "closed" ? (
                    <>
                      <span>Conversa finalizada — somente leitura</span>
                      <button
                        type="button"
                        onClick={() => reopen.mutate(current.id)}
                        disabled={reopen.isPending}
                        className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink hover:bg-wash disabled:opacity-40"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        {reopen.isPending ? "Reabrindo…" : "Reabrir"}
                      </button>
                    </>
                  ) : (
                    <span>Assuma ou transfira a conversa para responder</span>
                  )}
                </div>
              )}
            </div>
            </ComposerAttachZone>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center text-muted">
              <p className="text-lg font-semibold text-navy">Selecione uma conversa</p>
              <p className="mt-1 text-sm">Escolha um atendimento na lista à esquerda para ver as mensagens.</p>
            </div>
          )}
        </section>

        {contactOpen && current ? (
          <ContactDrawer
            conversation={current}
            detail={contact.data}
            loading={contact.isLoading}
            error={contact.isError ? (contact.error as Error).message : null}
            saving={saveContact.isPending}
            clientLink={contactClientLink.data?.link || null}
            clientLinkLoading={contactClientLink.isLoading}
            onClose={() => setContactOpen(false)}
            onSave={(payload) => saveContact.mutate(payload)}
            history={current.history || []}
            showInsights={ticketInsightsOn}
            onOpenHistory={(id) => setHistoryViewId(id)}
            onLinked={() => {
              qc.invalidateQueries({ queryKey: ["hd-contact-client-link", contactId] });
            }}
          />
        ) : null}
      </div>

      {transferOpen && current ? (
        <TransferDialog
          conversation={current}
          queues={queues.data || []}
          assignees={assignees.data || []}
          pending={transfer.isPending}
          error={transfer.error ? (transfer.error as Error).message : null}
          onClose={() => setTransferOpen(false)}
          onSubmit={(payload) => transfer.mutate(payload)}
        />
      ) : null}

      {scheduleOpen && current ? (
        <ScheduleMessageDialog
          pending={createSchedule.isPending}
          error={createSchedule.error ? (createSchedule.error as Error).message : null}
          initialBody={text.trim()}
          onClose={() => setScheduleOpen(false)}
          onSubmit={(payload) => createSchedule.mutate(payload)}
        />
      ) : null}

      <ShareToChatDialog open={!!shareTarget} target={shareTarget} onClose={() => setShareTarget(null)} />

      <Modal
        open={signModalOpen}
        onClose={() => {
          if (verifyTechPassword.isPending) return;
          setSignModalOpen(false);
          setTechPassword("");
          setTechPasswordError(null);
        }}
        title="Desativar assinatura"
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = techPassword.trim();
            if (!trimmed) {
              setTechPasswordError("Informe a senha técnica.");
              return;
            }
            setTechPasswordError(null);
            verifyTechPassword.mutate(trimmed);
          }}
        >
          <p className="text-sm text-muted">
            Informe a senha técnica para enviar mensagens sem a assinatura com seu nome durante esta sessão.
          </p>
          <label className="block">
            <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">
              Senha técnica
            </span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              value={techPassword}
              onChange={(e) => {
                setTechPassword(e.target.value);
                if (techPasswordError) setTechPasswordError(null);
              }}
              placeholder="Digite a senha técnica"
              className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-brand"
            />
          </label>
          {techPasswordError ? (
            <p className="rounded-lg bg-open-bg px-3 py-2 text-xs text-open">
              {techPasswordError}
            </p>
          ) : null}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={verifyTechPassword.isPending}
              onClick={() => {
                setSignModalOpen(false);
                setTechPassword("");
                setTechPasswordError(null);
              }}
              className="rounded-lg px-3 py-2 text-sm text-muted hover:text-ink disabled:opacity-40"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={verifyTechPassword.isPending || !techPassword.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand/90 disabled:opacity-40"
            >
              {verifyTechPassword.isPending ? (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              ) : null}
              {verifyTechPassword.isPending ? "Verificando…" : "Desativar assinatura"}
            </button>
          </div>
        </form>
      </Modal>

      <NewConversationDialog
        open={newConversationOpen}
        queues={queues.data || []}
        connections={connections.data || []}
        onClose={() => setNewConversationOpen(false)}
        onStarted={(conversation) => {
          setNewConversationOpen(false);
          setTab("open");
          setMineOnly(false);
          setActiveId(conversation.id);
          setError(null);
          setContactOpen(false);
          qc.invalidateQueries({ queryKey: ["hd-list"] });
          qc.invalidateQueries({ queryKey: ["hd-overview"] });
          qc.invalidateQueries({ queryKey: ["hd-list-counts"] });
          qc.setQueryData(["hd-conversation", conversation.id], conversation);
        }}
      />

      <TicketCreateDialog
        open={createOpen}
        onClose={() => {
          setCreateOpen(false);
          setTicketDefaults(null);
        }}
        defaults={
          ticketDefaults ||
          ticketDefaultsFromConversation(current, contactClientLink.data?.link || null)
        }
        onCreated={(created) => {
          setAiResult(null);
          setTicketDefaults(null);
          if (!current?.id || !created?.id) return;
          const conversationId = current.id;
          const ticketId = created.id;
          if (linkedTicketId) {
            setError("Esta conversa já possui um chamado ativo.");
            return;
          }
          justLinkedTicketId.current = ticketId;
          setLinkedFallback({ conversationId, ticketId });
          applyLinkedTicketId(qc, conversationId, ticketId);
          helpdesk
            .linkTicket(conversationId, ticketId)
            .then((res) => {
              const confirmedId = res?.computicket_ticket_id || ticketId;
              justLinkedTicketId.current = confirmedId;
              setLinkedFallback({ conversationId, ticketId: confirmedId });
              applyLinkedTicketId(qc, conversationId, confirmedId);
              qc.invalidateQueries({ queryKey: ["hd-conversation", conversationId] });
              qc.invalidateQueries({ queryKey: ["hd-messages", conversationId] });
            })
            .catch((e: Error) => {
              justLinkedTicketId.current = null;
              setLinkedFallback((prev) =>
                prev?.conversationId === conversationId && prev.ticketId === ticketId ? null : prev,
              );
              qc.invalidateQueries({ queryKey: ["hd-conversation", conversationId] });
              setError(e.message || "Não foi possível vincular o chamado.");
            });
        }}
      />

      <Modal open={knowledgeOpen} onClose={() => setKnowledgeOpen(false)} title="Consultar conhecimento">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void askKnowledge();
          }}
        >
          <p className="text-sm text-muted">
            Faça uma pergunta ao banco de conhecimento. A resposta será exibida como rascunho antes de ir para o campo de mensagem.
          </p>
          <label className="block">
            <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Pergunta</span>
            <textarea
              autoFocus
              value={knowledgeQuestion}
              onChange={(e) => setKnowledgeQuestion(e.target.value)}
              rows={4}
              className="mt-1 w-full resize-y rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-brand"
              placeholder="Ex.: Como orientar o cliente sobre este problema?"
            />
          </label>
          {aiError ? <p className="text-sm text-open">{aiError}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setKnowledgeOpen(false)} className="rounded-lg px-3 py-2 text-sm text-muted">
              Cancelar
            </button>
            <button
              type="submit"
              disabled={aiAction !== null || !knowledgeQuestion.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
            >
              {aiAction === "query" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}
              {aiAction === "query" ? "Consultando…" : "Consultar"}
            </button>
          </div>
        </form>
      </Modal>

      {historyListOpen && current ? (
        <Modal
          open
          onClose={() => setHistoryListOpen(false)}
          title={`Conversas anteriores · ${contactName(current)}`}
        >
          {(current.history?.length || 0) > 0 ? (
            <ConversationHistoryList
              items={current.history || []}
              showInsights={ticketInsightsOn}
              embedded={false}
              onOpen={(id) => {
                setHistoryListOpen(false);
                setHistoryViewId(id);
              }}
            />
          ) : (
            <p className="text-sm text-muted">Nenhuma conversa anterior para este contato.</p>
          )}
        </Modal>
      ) : null}

      {historyViewId ? (
        <HistoryMessagesModal
          conversationId={historyViewId}
          onClose={() => setHistoryViewId(null)}
          onOpenMedia={setMediaViewer}
        />
      ) : null}

      <MediaViewer
        item={mediaViewer}
        onClose={() => setMediaViewer(null)}
        canResend={!!activeId && current?.status === "open"}
        onResend={(file) => {
          setMediaViewer(null);
          attachComposerFile(file);
        }}
      />

      {linkedTicket && entryMode ? (
        <TimeEntryDialog
          open
          ticketId={linkedTicket.id}
          mode={entryMode}
          onSaved={() => {
            entryContinueRef.current = true;
            const ticketId = linkedTicket.id;
            void flask
              .get<TicketDetail>(`/tickets/api/${ticketId}`)
              .then((ticket) => {
                setLinkedTicket(ticket);
                setCloseTicketOpen(true);
              })
              .catch((e) => {
                abortTicketCloseFlow();
                setError(e instanceof Error ? e.message : "Erro ao recarregar chamado");
              });
          }}
          onClose={() => {
            setEntryMode(null);
            if (entryContinueRef.current) {
              entryContinueRef.current = false;
              return;
            }
            abortTicketCloseFlow();
          }}
        />
      ) : null}

      {linkedTicket && closeTicketOpen ? (
        <CloseTicketDialog
          open
          ticket={linkedTicket}
          onClosed={onLinkedTicketClosed}
          onClose={() => {
            setCloseTicketOpen(false);
            setLinkedTicket(null);
            pendingResolveChatId.current = null;
          }}
        />
      ) : null}
    </div>
  );
}

function AiMenuItem({
  label,
  pending,
  disabled,
  icon,
  onClick,
}: {
  label: string;
  pending: boolean;
  disabled: boolean;
  icon?: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      disabled={disabled}
      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-ink hover:bg-wash disabled:cursor-not-allowed disabled:opacity-40"
    >
      {pending ? (
        <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin" />
      ) : (
        icon || <WandSparkles className="h-3.5 w-3.5 shrink-0" />
      )}
      {label}
    </button>
  );
}

function sourceHref(source: HelpdeskAiSource) {
  const explicit = source.href || source.url;
  if (explicit?.startsWith("/conhecimento") || explicit?.startsWith("/tickets")) return explicit;

  const ticketId =
    source.ticket_id ||
    source.metadata?.ticket_id ||
    (source.source_type === "ticket" ? source.source_id : undefined);
  if (ticketId) return `/tickets/${ticketId}`;

  const categoryId =
    source.category_id ||
    source.metadata?.category_id ||
    source.knowledge_id ||
    source.metadata?.knowledge_id;
  if (categoryId) return `/conhecimento/${categoryId}`;
  return null;
}

function AiSources({ sources }: { sources: HelpdeskAiSource[] }) {
  return (
    <div className="mt-3 border-t border-line pt-2">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Fontes</p>
      {sources.length ? (
        <div className="mt-1 flex flex-wrap gap-1.5">
          {sources.map((source, index) => {
            const href = sourceHref(source);
            const label =
              source.title ||
              source.name ||
              source.metadata?.title ||
              (source.ticket_id || source.metadata?.ticket_id || source.source_type === "ticket"
                ? `Chamado #${source.ticket_id || source.metadata?.ticket_id || source.source_id}`
                : `Evidência ${index + 1}`);
            return href ? (
              <Link
                key={`${href}-${index}`}
                href={href}
                target="_blank"
                className="rounded-full bg-progress-bg px-2 py-1 text-[11px] font-medium text-brand hover:underline"
              >
                {label}
              </Link>
            ) : (
              <span key={`${label}-${index}`} className="rounded-full bg-wash px-2 py-1 text-[11px] text-muted">
                {label}
              </span>
            );
          })}
        </div>
      ) : (
        <p className="mt-1 text-xs text-muted">Sem evidências encontradas para este rascunho.</p>
      )}
    </div>
  );
}

function AiDraftPanel({
  result,
  onDraftChange,
  onApplyText,
  onApplyTicket,
  onClose,
}: {
  result: AiResult;
  onDraftChange: (draft: string) => void;
  onApplyText: () => void;
  onApplyTicket: () => void;
  onClose: () => void;
}) {
  return (
    <div className="mb-2 rounded-xl border border-progress/30 bg-surface p-3 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-navy">
          <Bot className="h-4 w-4 text-brand" />
          {result.title}
        </p>
        <button type="button" onClick={onClose} className="text-muted hover:text-ink" aria-label="Descartar rascunho">
          <X className="h-4 w-4" />
        </button>
      </div>
      {result.kind === "text" ? (
        <>
          <textarea
            value={result.draft}
            onChange={(e) => onDraftChange(e.target.value)}
            rows={4}
            className="mt-2 max-h-40 w-full resize-y rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-brand"
            aria-label="Rascunho do copiloto"
          />
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              disabled={!result.draft.trim()}
              onClick={onApplyText}
              className="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
            >
              Usar no campo de mensagem
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="mt-2 rounded-lg bg-wash p-3 text-xs text-ink">
            <p className="font-semibold">{result.ticket.title || "Chamado sem título"}</p>
            <p className="mt-1 whitespace-pre-wrap text-muted">{result.ticket.description || "Sem descrição"}</p>
            {result.ticket.solicitante ? <p className="mt-2 text-muted">Solicitante: {result.ticket.solicitante}</p> : null}
          </div>
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              onClick={onApplyTicket}
              className="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white"
            >
              Revisar no formulário
            </button>
          </div>
        </>
      )}
      <AiSources sources={result.sources} />
      <p className="mt-2 text-[10px] text-muted">Conteúdo gerado por IA. Revise antes de usar.</p>
    </div>
  );
}

function NewConversationDialog({
  open,
  queues,
  connections,
  onClose,
  onStarted,
}: {
  open: boolean;
  queues: HelpdeskQueue[];
  connections: { id: number; name: string; status?: string }[];
  onClose: () => void;
  onStarted: (conversation: HelpdeskConversation) => void;
}) {
  const [mode, setMode] = useState<"pick" | "create">("pick");
  const [contactSearch, setContactSearch] = useState("");
  const [debouncedContactSearch, setDebouncedContactSearch] = useState("");
  const [name, setName] = useState("");
  const [number, setNumber] = useState("");
  const [queueId, setQueueId] = useState("");
  const [whatsappId, setWhatsappId] = useState("");
  const [busyId, setBusyId] = useState<number | "create" | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode("pick");
    setContactSearch("");
    setDebouncedContactSearch("");
    setName("");
    setNumber("");
    setQueueId("");
    setWhatsappId(() => {
      const connected = connections.find((c) => (c.status || "").toLowerCase() === "connected");
      return String((connected || connections[0])?.id || "");
    });
    setBusyId(null);
    setLocalError(null);
  }, [open, connections]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedContactSearch(contactSearch.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [contactSearch]);

  const contacts = useQuery({
    queryKey: ["hd-contacts", debouncedContactSearch],
    queryFn: () => helpdesk.contacts({ search: debouncedContactSearch || undefined }),
    enabled: open && mode === "pick",
  });

  async function startWithContact(contact: HelpdeskContact) {
    if (!contact.id) return;
    setBusyId(contact.id);
    setLocalError(null);
    try {
      const conversation = await helpdesk.startConversation({
        contactId: contact.id,
        ...(queueId ? { queueId: Number(queueId) } : {}),
        ...(whatsappId ? { whatsappId: Number(whatsappId) } : {}),
      });
      onStarted(conversation);
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "Não foi possível iniciar a conversa");
    } finally {
      setBusyId(null);
    }
  }

  async function createAndStart() {
    const trimmedName = name.trim();
    const digits = number.replace(/\D/g, "");
    if (!trimmedName) {
      setLocalError("Informe o nome do contato");
      return;
    }
    if (digits.length < 8) {
      setLocalError("Informe um telefone/WhatsApp válido");
      return;
    }
    setBusyId("create");
    setLocalError(null);
    try {
      const contact = await helpdesk.createContact({ name: trimmedName, number: digits });
      if (!contact.id) throw new Error("Contato criado sem id");
      const conversation = await helpdesk.startConversation({
        contactId: contact.id,
        ...(queueId ? { queueId: Number(queueId) } : {}),
        ...(whatsappId ? { whatsappId: Number(whatsappId) } : {}),
      });
      onStarted(conversation);
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "Não foi possível criar a conversa");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Nova conversa" wide>
      <div className="space-y-4">
        <p className="text-sm text-muted">
          Escolha um contato existente ou cadastre um número novo para abrir o atendimento no WhatsApp.
        </p>

        <div className="flex rounded-lg border border-line bg-wash p-0.5">
          <button
            type="button"
            onClick={() => {
              setMode("pick");
              setLocalError(null);
            }}
            className={cn(
              "flex-1 rounded-md px-2 py-1.5 text-xs font-semibold uppercase tracking-wide",
              mode === "pick" ? "bg-surface text-navy shadow-sm" : "text-muted hover:text-ink",
            )}
          >
            Contatos
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("create");
              setLocalError(null);
            }}
            className={cn(
              "flex-1 rounded-md px-2 py-1.5 text-xs font-semibold uppercase tracking-wide",
              mode === "create" ? "bg-surface text-navy shadow-sm" : "text-muted hover:text-ink",
            )}
          >
            Novo contato
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Conexão</span>
            <select
              value={whatsappId}
              onChange={(e) => setWhatsappId(e.target.value)}
              className="mt-1 w-full border-0 border-b border-line bg-transparent py-2 text-[15px]"
            >
              <option value="">Padrão do agente</option>
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {(c.status || "").toLowerCase() === "connected" ? "" : c.status ? ` (${c.status})` : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Fila</span>
            <select
              value={queueId}
              onChange={(e) => setQueueId(e.target.value)}
              className="mt-1 w-full border-0 border-b border-line bg-transparent py-2 text-[15px]"
            >
              <option value="">Sem fila</option>
              {queues.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        {mode === "pick" ? (
          <div className="space-y-3">
            <label className="flex items-center gap-2 rounded-lg border border-line bg-wash px-2 py-1.5">
              <Search className="h-3.5 w-3.5 text-muted" />
              <input
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                placeholder="Buscar por nome ou número"
                className="w-full bg-transparent text-sm outline-none placeholder:text-muted"
                autoFocus
              />
            </label>
            <div className="max-h-[320px] space-y-1 overflow-y-auto rounded-lg border border-line">
              {contacts.isLoading ? (
                <p className="px-3 py-8 text-center text-sm text-muted">Carregando contatos…</p>
              ) : contacts.isError ? (
                <p className="px-3 py-8 text-center text-sm text-open">
                  {(contacts.error as Error).message || "Falha ao listar contatos"}
                </p>
              ) : (contacts.data?.contacts || []).length === 0 ? (
                <div className="px-3 py-8 text-center">
                  <p className="text-sm text-muted">Nenhum contato encontrado</p>
                  <button
                    type="button"
                    className="mt-2 text-xs font-semibold text-brand hover:underline"
                    onClick={() => setMode("create")}
                  >
                    Criar novo contato
                  </button>
                </div>
              ) : (
                (contacts.data?.contacts || []).map((contact) => (
                  <button
                    key={contact.id}
                    type="button"
                    disabled={busyId != null}
                    onClick={() => startWithContact(contact)}
                    className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-wash disabled:opacity-60"
                  >
                    <UserAvatar
                      name={contact.name || contact.number || "?"}
                      src={publicMediaUrl(contact.profilePicUrl)}
                      size="sm"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">
                        {contact.name || "Sem nome"}
                      </span>
                      <span className="block truncate text-xs text-muted">{contact.number || "—"}</span>
                    </span>
                    {busyId === contact.id ? (
                      <LoaderCircle className="h-4 w-4 shrink-0 animate-spin text-brand" />
                    ) : (
                      <MessageSquarePlus className="h-4 w-4 shrink-0 text-muted" />
                    )}
                  </button>
                ))
              )}
            </div>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void createAndStart();
            }}
          >
            <label className="block">
              <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Nome</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full border-0 border-b border-line bg-transparent py-2 text-[15px] outline-none"
                placeholder="Nome do contato"
                autoFocus
              />
            </label>
            <label className="block">
              <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">
                Telefone / WhatsApp
              </span>
              <input
                value={number}
                onChange={(e) => setNumber(e.target.value)}
                className="mt-1 w-full border-0 border-b border-line bg-transparent py-2 text-[15px] outline-none"
                placeholder="5511999999999"
                inputMode="tel"
              />
              <span className="mt-1 block text-[11px] text-muted">
                Prefira DDI + DDD + número. O engine valida se o número existe no WhatsApp.
              </span>
            </label>
            <button
              type="submit"
              disabled={busyId != null}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-white hover:opacity-95 disabled:opacity-60"
            >
              {busyId === "create" ? (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              ) : (
                <UserPlus className="h-4 w-4" />
              )}
              Criar e iniciar conversa
            </button>
          </form>
        )}

        {localError ? <p className="text-sm text-open">{localError}</p> : null}
      </div>
    </Modal>
  );
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

/** Valor para input datetime-local: YYYY-MM-DDTHH:mm (fuso local) */
function localDatetimeValue(d: Date) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function defaultScheduleAt() {
  const d = new Date();
  d.setMinutes(d.getMinutes() + 60);
  d.setSeconds(0, 0);
  return localDatetimeValue(d);
}

function formatScheduleWhen(raw: string) {
  const text = (raw || "").trim();
  if (!text) return "—";
  const normalized = text.includes("T") ? text : text.replace(" ", "T");
  const parsed = Date.parse(normalized.length === 16 ? `${normalized}:00` : normalized);
  if (!Number.isFinite(parsed)) return text;
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(parsed));
}

function ScheduleMessageDialog({
  pending,
  error,
  initialBody,
  onClose,
  onSubmit,
}: {
  pending: boolean;
  error: string | null;
  initialBody?: string;
  onClose: () => void;
  onSubmit: (payload: { body: string; sendAt: string }) => void;
}) {
  const [body, setBody] = useState(initialBody || "");
  const [sendAt, setSendAt] = useState(defaultScheduleAt);

  return (
    <Modal open onClose={onClose} title="Agendar mensagem">
      <p className="-mt-2 text-sm text-muted">
        A mensagem será enviada automaticamente na data e hora definidas.
      </p>
      <form
        className="mt-5 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = body.trim();
          if (!trimmed || !sendAt) return;
          onSubmit({ body: trimmed, sendAt });
        }}
      >
        <label className="block">
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Mensagem</span>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={4}
            required
            className="mt-1 w-full resize-y rounded-lg border border-line bg-transparent px-3 py-2 text-[15px] text-ink outline-none focus:border-brand"
            placeholder="Texto que será enviado ao cliente…"
          />
        </label>
        <label className="block">
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Data e hora</span>
          <input
            type="datetime-local"
            value={sendAt}
            onChange={(e) => setSendAt(e.target.value)}
            required
            className="mt-1 w-full border-0 border-b border-line bg-transparent py-2 text-[15px] outline-none focus:border-brand"
          />
        </label>
        {error ? <p className="text-sm text-open">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-sm text-muted hover:text-ink">
            Cancelar
          </button>
          <button
            type="submit"
            disabled={pending || !body.trim() || !sendAt}
            className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
          >
            {pending ? "Agendando…" : "Agendar"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function TransferDialog({
  conversation,
  queues,
  assignees,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  conversation: HelpdeskConversation;
  queues: { id: number; name: string; color?: string }[];
  assignees: { name: string; engine_user_id: number }[];
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (payload: TransferPayload) => void;
}) {
  const [userId, setUserId] = useState<string>(conversation.userId ? String(conversation.userId) : "");
  const [queueId, setQueueId] = useState<string>(conversation.queueId ? String(conversation.queueId) : "");

  return (
    <Modal open onClose={onClose} title="Transferir">
        <p className="-mt-2 text-sm text-muted">Mova a conversa para outro agente e/ou outra fila.</p>
        <form
          className="mt-5 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const payload: TransferPayload = {};
            if (userId) payload.userId = Number(userId);
            if (queueId) payload.queueId = Number(queueId);
            if (!payload.userId && !payload.queueId) return;
            onSubmit(payload);
          }}
        >
          <label className="block">
            <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Agente</span>
            <select
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              className="mt-1 w-full border-0 border-b border-line bg-transparent py-2 text-[15px]"
            >
              <option value="">Manter / não atribuir</option>
              {assignees.map((a) => (
                <option key={a.engine_user_id} value={a.engine_user_id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Fila</span>
            <select
              value={queueId}
              onChange={(e) => setQueueId(e.target.value)}
              className="mt-1 w-full border-0 border-b border-line bg-transparent py-2 text-[15px]"
            >
              <option value="">Manter fila atual</option>
              {queues.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.name}
                </option>
              ))}
            </select>
          </label>
          {error ? <p className="text-sm text-open">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-sm text-muted hover:text-ink">
              Cancelar
            </button>
            <button
              type="submit"
              disabled={pending || (!userId && !queueId)}
              className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
            >
              {pending ? "Transferindo…" : "Transferir"}
            </button>
          </div>
        </form>
    </Modal>
  );
}

function ConversationTriageCard({
  triage,
  loading,
  queues,
  assignees,
  onSave,
  onOpenTicket,
  ticketHref,
}: {
  triage?: HelpdeskTriage | null;
  loading?: boolean;
  queues: HelpdeskQueue[];
  assignees: HelpdeskAssignee[];
  onSave: (payload: { categoria: string; setor: string; tecnico: string }) => Promise<void>;
  onOpenTicket?: () => void;
  ticketHref?: string | null;
}) {
  const [open, setOpen] = useState(true);
  const [categoria, setCategoria] = useState(triage?.categoria || "");
  const [setor, setSetor] = useState(triage?.setor || "");
  const [tecnico, setTecnico] = useState(triage?.tecnico || "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setCategoria(triage?.categoria || "");
    setSetor(triage?.setor || "");
    setTecnico(triage?.tecnico || "");
  }, [triage?.categoria, triage?.setor, triage?.tecnico, triage?.status]);
  if (!triage) return null;
  if (triage.status === "pending" || loading) {
    return (
      <p className="shrink-0 border-b border-chat-border bg-wash px-4 py-2 text-xs text-muted">
        Classificando o chamado…
      </p>
    );
  }
  if (triage.status === "error") {
    return (
      <p className="shrink-0 border-b border-chat-border bg-open-bg/40 px-4 py-2 text-xs text-open">
        {triage.error || "Não foi possível classificar o chamado."}
      </p>
    );
  }
  const rows: Array<[string, string | undefined]> = [
    ["Categoria", triage.categoria],
    ["Sistema", triage.sistema],
    ["Prioridade", triage.prioridade],
    ["Setor", triage.setor || "sem fila correspondente"],
    ["Motivo", triage.motivo],
    ["Intenção", triage.intencao],
    ["Técnico", triage.tecnico || "não sugerido"],
  ];
  const summaryLine = [triage.categoria, triage.sistema, triage.setor || triage.tecnico].filter(Boolean).join(" · ");
  return (
    <div className="shrink-0 space-y-2 border-b border-chat-border bg-wash px-4 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold uppercase tracking-[0.08em] text-muted">Análise automática do chamado</p>
        <div className="flex shrink-0 items-center gap-1.5">
          {ticketHref ? (
            <Link href={ticketHref} className="rounded-md bg-progress-bg px-2 py-1 text-[11px] font-semibold text-brand hover:underline">
              Abrir chamado
            </Link>
          ) : null}
          {onOpenTicket ? (
            <button
              type="button"
              onClick={onOpenTicket}
              className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] font-semibold text-ink hover:bg-surface"
            >
              <Ticket className="h-3.5 w-3.5" />
              Abrir chamado
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-semibold text-muted hover:bg-surface hover:text-ink"
            aria-expanded={open}
            aria-label={open ? "Recolher análise" : "Expandir análise"}
          >
            {open ? "Recolher" : "Expandir"}
            <ChevronDown className={cn("h-3.5 w-3.5 transition", open && "rotate-180")} />
          </button>
        </div>
      </div>
      {!open && summaryLine ? <p className="truncate text-ink">{summaryLine}</p> : null}
      {open ? rows.filter(([, value]) => (value || "").trim()).map(([label, value]) => (
        <p key={label} className="text-ink">
          <span className="font-semibold">{label}: </span>
          {value}
        </p>
      )) : null}
      {open ? (
      <form
        className="flex flex-wrap items-end gap-2 pt-1"
        onSubmit={(event) => {
          event.preventDefault();
          setSaving(true);
          setError("");
          void onSave({ categoria, setor, tecnico })
            .catch((err: Error) => setError(err.message))
            .finally(() => setSaving(false));
        }}
      >
        <label className="block">
          <span className="text-[10px] uppercase text-muted">Categoria</span>
          <input
            value={categoria}
            onChange={(event) => setCategoria(event.target.value)}
            className="mt-0.5 w-36 border-0 border-b border-line bg-transparent py-1 text-xs"
          />
        </label>
        <label className="block">
          <span className="text-[10px] uppercase text-muted">Fila</span>
          <select
            value={setor}
            onChange={(event) => setSetor(event.target.value)}
            className="mt-0.5 w-36 border-0 border-b border-line bg-transparent py-1 text-xs"
          >
            <option value="">Sem fila</option>
            {queues.map((queue) => (
              <option key={queue.id} value={queue.name}>{queue.name}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-[10px] uppercase text-muted">Técnico</span>
          <select
            value={tecnico}
            onChange={(event) => setTecnico(event.target.value)}
            className="mt-0.5 w-36 border-0 border-b border-line bg-transparent py-1 text-xs"
          >
            <option value="">Ninguém</option>
            {assignees.map((person) => (
              <option key={person.id} value={person.name}>{person.name}</option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={saving} className="rounded-md bg-brand px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-40">
          {saving ? "Salvando…" : "Corrigir"}
        </button>
      </form>
      ) : null}
      {open && error ? <p className="text-open">{error}</p> : null}
    </div>
  );
}

function ConversationSummaryCard({
  summary,
  loading,
}: {
  summary?: HelpdeskAiSummary | null;
  loading?: boolean;
}) {
  if (!summary || summary.status === "absent") return null;
  if (summary.status === "pending" || loading) {
    return (
      <p className="shrink-0 border-b border-chat-border bg-wash px-4 py-2 text-xs text-muted">
        Gerando o resumo do atendimento…
      </p>
    );
  }
  if (summary.status === "error") {
    return (
      <p className="shrink-0 border-b border-chat-border bg-open-bg/40 px-4 py-2 text-xs text-open">
        {summary.error || "Não foi possível gerar o resumo."}
      </p>
    );
  }
  const rows: Array<[string, string | undefined]> = [
    ["Problema", summary.problema],
    ["Diagnóstico", summary.diagnostico],
    ["Procedimentos", summary.procedimentos],
    ["Solução", summary.solucao],
    ["Pendências", summary.pendencias],
    ["Próxima ação", summary.proxima_acao],
  ];
  const filled = rows.filter(([, value]) => (value || "").trim());
  if (!filled.length) return null;
  return (
    <div className="shrink-0 space-y-1 border-b border-chat-border bg-wash px-4 py-2 text-xs">
      <p className="font-semibold uppercase tracking-[0.08em] text-muted">Resumo do atendimento</p>
      {filled.map(([label, value]) => (
        <p key={label} className="text-ink">
          <span className="font-semibold">{label}: </span>
          {value}
        </p>
      ))}
    </div>
  );
}

function ClientSummaryList({ clientId }: { clientId: number }) {
  const summaries = useQuery({
    queryKey: ["hd-client-summaries", clientId],
    queryFn: () => helpdesk.clientAiSummaries(clientId),
    enabled: clientId > 0,
  });
  const rows = (summaries.data?.summaries || []).filter(item => (item.problema || "").trim());
  if (!rows.length) return null;
  return (
    <div className="space-y-1 pt-1">
      <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Resumos deste cliente</p>
      {rows.map(item => (
        <p key={item.engine_ticket_id} className="text-xs text-ink">
          <span className="font-semibold">#{item.engine_ticket_id} </span>
          {item.problema}
        </p>
      ))}
    </div>
  );
}

function ConversationHistoryList({
  items,
  showInsights = true,
  embedded = true,
  onOpen,
}: {
  items: HelpdeskConversationHistoryItem[];
  showInsights?: boolean;
  embedded?: boolean;
  onOpen: (id: number) => void;
}) {
  if (!items.length) return null;
  return (
    <div className={cn("space-y-2", embedded && "border-t border-line pt-4")}>
      {embedded ? (
        <span className="inline-flex items-center gap-1 text-[11px] font-medium uppercase tracking-[0.08em] text-muted">
          <History className="h-3 w-3" />
          Conversas anteriores
          <span className="font-normal normal-case tracking-normal">({items.length})</span>
        </span>
      ) : null}
      <div className={cn("space-y-1.5 overflow-y-auto", embedded ? "max-h-72" : "max-h-[60vh] pr-1")}>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onOpen(item.id)}
            className="w-full rounded-lg border border-line bg-wash px-2.5 py-1.5 text-left hover:border-brand/40"
            title="Ver mensagens deste ciclo"
          >
            <span className="flex items-center justify-between gap-2 text-[11px] font-semibold text-ink">
              <span>#{item.id}</span>
              <span className="font-normal text-muted">{formatDay(item.updatedAt)}</span>
            </span>
            <span className="mt-0.5 block truncate text-[11px] text-muted">
              {(showInsights ? snippet(item.ai_summary?.problema) : "") || snippet(item.lastMessage) || "Sem última mensagem"}
            </span>
            {item.computicket_ticket_id || (item.rating?.answered && item.rating.score != null) ? (
              <span className="mt-0.5 flex items-center gap-2 text-[10px] text-muted">
                {item.computicket_ticket_id ? <span>Chamado #{item.computicket_ticket_id}</span> : null}
                {item.rating?.answered && item.rating.score != null ? (
                  <span className="inline-flex items-center gap-0.5">
                    <Star className="h-3 w-3 fill-[#f6b91a] text-[#f6b91a]" />
                    {item.rating.score}/5
                  </span>
                ) : null}
              </span>
            ) : null}
          </button>
        ))}
      </div>
    </div>
  );
}

function HistoryMessagesModal({
  conversationId,
  onClose,
  onOpenMedia,
}: {
  conversationId: number;
  onClose: () => void;
  onOpenMedia?: (item: MediaViewerItem) => void;
}) {
  const qc = useQueryClient();
  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingRestoreRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const didInitialScrollRef = useRef(false);
  const [loadedPage, setLoadedPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["hd-messages", "history", conversationId],
    queryFn: () => helpdesk.messages(conversationId, "1"),
  });
  const items = useMemo(
    () => sortMessagesChronologically(unwrapMessages(query.data)),
    [query.data],
  );

  useEffect(() => {
    setLoadedPage(1);
    setHasMore(false);
    setLoadingOlder(false);
    setOlderError(null);
    didInitialScrollRef.current = false;
    pendingRestoreRef.current = null;
  }, [conversationId]);

  useEffect(() => {
    if (loadedPage === 1 && query.data) {
      setHasMore(Boolean(query.data.hasMore));
    }
  }, [loadedPage, query.data]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !items.length) return;
    const pending = pendingRestoreRef.current;
    if (pending) {
      pendingRestoreRef.current = null;
      const restore = () => {
        const delta = el.scrollHeight - pending.scrollHeight;
        el.scrollTop = pending.scrollTop + Math.max(0, delta);
      };
      restore();
      requestAnimationFrame(restore);
      return;
    }
    if (!didInitialScrollRef.current) {
      didInitialScrollRef.current = true;
      el.scrollTop = el.scrollHeight;
    }
  }, [items.length]);

  const loadOlder = async () => {
    if (loadingOlder || !hasMore) return;
    const nextPage = loadedPage + 1;
    setLoadingOlder(true);
    setOlderError(null);
    const el = scrollRef.current;
    if (el) {
      pendingRestoreRef.current = { scrollHeight: el.scrollHeight, scrollTop: el.scrollTop };
    }
    try {
      const res = await helpdesk.messages(conversationId, String(nextPage));
      const older = unwrapMessages(res);
      const nextHasMore = Boolean(res.hasMore) && older.length > 0;
      setLoadedPage(nextPage);
      setHasMore(nextHasMore);
      qc.setQueryData<MessagesCache>(["hd-messages", "history", conversationId], (prev) => ({
        ...prev,
        count: res.count ?? (prev?.count as number | undefined),
        hasMore: nextHasMore,
        messages: mergeOlderMessagesPage(prev?.messages, older),
      }));
    } catch (e) {
      pendingRestoreRef.current = null;
      setOlderError((e as Error).message || "Não foi possível carregar mensagens anteriores.");
    } finally {
      setLoadingOlder(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={`Histórico · conversa #${conversationId}`}>
      <div
        ref={scrollRef}
        className="max-h-[60vh] space-y-2 overflow-y-auto pr-1 [overflow-anchor:none]"
      >
        {hasMore ? (
          <div className="flex flex-col items-center gap-1 pb-1">
            <button
              type="button"
              disabled={loadingOlder}
              onClick={() => void loadOlder()}
              className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1 text-xs font-medium text-ink hover:bg-wash disabled:opacity-60"
            >
              {loadingOlder ? (
                <>
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  Carregando…
                </>
              ) : (
                <>
                  <History className="h-3.5 w-3.5 text-muted" />
                  Carregar mensagens anteriores
                  {typeof query.data?.count === "number" && query.data.count > items.length
                    ? ` (${query.data.count - items.length} restante${query.data.count - items.length === 1 ? "" : "s"})`
                    : ""}
                </>
              )}
            </button>
            {olderError ? <p className="text-[11px] text-open">{olderError}</p> : null}
          </div>
        ) : null}
        {query.isLoading ? <p className="text-sm text-muted">Carregando mensagens…</p> : null}
        {query.isError ? (
          <p className="text-sm text-open">Não foi possível carregar este ciclo.</p>
        ) : null}
        {query.isSuccess && items.length === 0 ? (
          <p className="text-sm text-muted">Nenhuma mensagem neste ciclo.</p>
        ) : null}
        {items.map((m, idx) => {
          const system = m.isInternal || m.isPrivate;
          const mine = !!m.fromMe && !system;
          const audio = !!(m.mediaUrl && mediaKind(m.mediaType, m.mediaUrl) === "audio");
          return (
            <div
              key={`${m.id}-${idx}`}
              className={cn("flex", system ? "justify-center" : mine ? "justify-end" : "justify-start")}
            >
              <div
                className={cn(
                  "max-w-[80%] rounded-lg px-3 py-1.5 text-sm",
                  audio && "w-[min(18rem,80%)]",
                  system
                    ? "bg-note text-center text-xs text-note-fg"
                    : mine
                      ? "bg-bubble-out text-ink"
                      : "bg-wash text-ink",
                )}
              >
                {m.mediaUrl ? (
                  <ThreadMedia mediaUrl={m.mediaUrl} mediaType={m.mediaType} onOpen={onOpenMedia} />
                ) : null}
                {audio ? <AudioTranscript message={m} conversationId={conversationId} /> : null}
                {m.body && !(audio && isPlaceholderAudioBody(m.body)) ? (
                  isContactShareMessage(m.mediaType, m.body) ? (
                    <MessageBodyContent message={m} />
                  ) : (
                    <p className="whitespace-pre-wrap break-words">
                      <WhatsAppFormattedText text={m.body} />
                    </p>
                  )
                ) : isContactShareMessage(m.mediaType, m.body) ? (
                  <MessageBodyContent message={m} />
                ) : null}
                <p className="mt-0.5 text-right text-[10px] text-muted">
                  {formatDay(m.createdAt)} {formatClock(m.createdAt)}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

function ContactDrawer({
  conversation,
  detail,
  loading,
  error,
  saving,
  clientLink,
  clientLinkLoading,
  onClose,
  onSave,
  onLinked,
  history,
  showInsights = true,
  onOpenHistory,
}: {
  conversation: HelpdeskConversation;
  detail?: {
    name?: string;
    number?: string;
    email?: string;
    profilePicUrl?: string | null;
    extraInfo?: { name?: string; value?: string }[];
  };
  loading: boolean;
  error: string | null;
  saving: boolean;
  clientLink: HelpdeskContactClientLink | null;
  clientLinkLoading: boolean;
  onClose: () => void;
  onSave: (payload: { name: string; email: string; notes: string }) => void;
  onLinked: () => void;
  history: HelpdeskConversationHistoryItem[];
  showInsights?: boolean;
  onOpenHistory: (id: number) => void;
}) {
  const [name, setName] = useState(detail?.name || conversation.contact?.name || "");
  const [email, setEmail] = useState(detail?.email || conversation.contact?.email || "");
  const [notes, setNotes] = useState(
    detail?.extraInfo?.find((e) => (e.name || "").toLowerCase() === "observações")?.value || "",
  );
  const [clientQ, setClientQ] = useState("");
  const [debouncedClientQ, setDebouncedClientQ] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const photo =
    publicMediaUrl(detail?.profilePicUrl) || publicMediaUrl(conversation.contact?.profilePicUrl);

  const clients = useQuery({
    queryKey: ["clients", "hd-contact-link", debouncedClientQ],
    queryFn: () =>
      flask.get<{ items: { id: number; name: string; document?: string; phone?: string }[] }>(
        `/api/web/clients?q=${encodeURIComponent(debouncedClientQ)}&per_page=30`,
      ),
    enabled: !clientLink && debouncedClientQ.length >= 1,
  });

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedClientQ(clientQ.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [clientQ]);

  useEffect(() => {
    if (!detail) return;
    setName(detail.name || conversation.contact?.name || "");
    setEmail(detail.email || "");
    setNotes(detail.extraInfo?.find((e) => (e.name || "").toLowerCase() === "observações")?.value || "");
  }, [detail, conversation.contact?.name]);

  useEffect(() => {
    setClientQ("");
    setDebouncedClientQ("");
    setLinkError(null);
  }, [conversation.contact?.id, clientLink?.id]);

  async function linkClient(chosen: { id: number; name: string }) {
    const contactId = conversation.contact?.id;
    if (!contactId) return;
    setLinkBusy(true);
    setLinkError(null);
    try {
      await helpdesk.upsertContactClientLink(contactId, {
        external_client_id: chosen.id,
        external_client_name: chosen.name,
        contact_number: detail?.number || conversation.contact?.number || undefined,
      });
      setClientQ("");
      setDebouncedClientQ("");
      onLinked();
    } catch (e) {
      setLinkError(e instanceof Error ? e.message : "Falha ao vincular cliente");
    } finally {
      setLinkBusy(false);
    }
  }

  async function unlinkClient() {
    const contactId = conversation.contact?.id;
    if (!contactId || !clientLink) return;
    setLinkBusy(true);
    setLinkError(null);
    try {
      await helpdesk.deleteContactClientLink(contactId);
      onLinked();
    } catch (e) {
      setLinkError(e instanceof Error ? e.message : "Falha ao desvincular cliente");
    } finally {
      setLinkBusy(false);
    }
  }

  return (
    <aside className="absolute inset-0 z-30 flex min-h-0 w-full shrink-0 flex-col overflow-hidden border-l border-line bg-surface md:static md:z-auto md:w-[320px]">
      <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3">
        <p className="flex items-center gap-2 text-sm font-semibold text-navy">
          <UserRound className="h-4 w-4" />
          Contato
        </p>
        <button type="button" onClick={onClose} className="text-xs text-muted hover:text-ink">
          Fechar
        </button>
      </div>
      <form
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ name: name.trim(), email: email.trim(), notes });
        }}
      >
        <div className="flex flex-col items-center gap-2 py-2">
          <UserAvatar
            name={name || conversation.contact?.name || conversation.contact?.number}
            src={photo}
            size="xl"
          />
          <p className="text-center text-sm font-semibold text-ink">
            {name || conversation.contact?.name || "Contato"}
          </p>
          <p className="text-center text-xs text-muted">
            {detail?.number || conversation.contact?.number || "—"}
          </p>
        </div>
        {loading ? <p className="text-sm text-muted">Carregando dados…</p> : null}
        {error ? (
          <p className="text-xs text-open">
            {/^Erro 50[234]$/i.test(error) || /indispon/i.test(error)
              ? "Não foi possível carregar o contato (engine WhatsApp indisponível). Você ainda pode editar e salvar com os dados da conversa."
              : error}
          </p>
        ) : null}
        <label className="block">
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Nome</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full border-0 border-b border-line py-2 text-sm"
          />
        </label>
        <label className="block">
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">E-mail</span>
          <input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full border-0 border-b border-line py-2 text-sm"
          />
        </label>
        <label className="block">
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Observações</span>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={5}
            className="mt-1 w-full resize-y border-0 border-b border-line py-2 text-sm"
          />
        </label>

        <div className="space-y-2 border-t border-line pt-4">
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">
            Cliente do Uniplus
          </span>
          {clientLinkLoading ? (
            <p className="text-sm text-muted">Carregando vínculo…</p>
          ) : clientLink ? (
            <div className="space-y-2">
              <p className="text-sm text-ink">{clientLink.external_client_name}</p>
              <p className="text-xs text-muted">ID #{clientLink.external_client_id}</p>
              {showInsights ? <ClientSummaryList clientId={clientLink.external_client_id} /> : null}
              <button
                type="button"
                disabled={linkBusy || !conversation.contact?.id}
                onClick={() => void unlinkClient()}
                className="text-xs font-medium text-open hover:underline disabled:opacity-40"
              >
                {linkBusy ? "Desvinculando…" : "Desvincular cliente"}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <label className="block">
                <span className="sr-only">Buscar cliente</span>
                <input
                  value={clientQ}
                  onChange={(e) => setClientQ(e.target.value)}
                  placeholder="Digite nome, documento ou telefone…"
                  autoComplete="off"
                  className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand"
                />
              </label>
              {!clientQ.trim() ? (
                <p className="text-xs text-muted">Digite para pesquisar diretamente nos clientes do Uniplus.</p>
              ) : clients.isFetching || clientQ.trim() !== debouncedClientQ ? (
                <p className="flex items-center gap-2 py-2 text-xs text-muted">
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  Buscando no Uniplus…
                </p>
              ) : clients.error ? (
                <p className="text-xs text-open">{(clients.error as Error).message}</p>
              ) : (clients.data?.items || []).length ? (
                <div className="max-h-52 space-y-1 overflow-y-auto rounded-lg border border-line bg-surface p-1">
                  {(clients.data?.items || []).map((client) => (
                    <button
                      key={client.id}
                      type="button"
                      disabled={linkBusy || !conversation.contact?.id}
                      onClick={() => void linkClient(client)}
                      className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left hover:bg-wash disabled:opacity-40"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-ink">{client.name}</span>
                        {client.document || client.phone ? (
                          <span className="block truncate text-[11px] text-muted">
                            {[client.document, client.phone].filter(Boolean).join(" · ")}
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-[11px] font-semibold text-brand">
                        {linkBusy ? "Aguarde…" : "Vincular"}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="py-2 text-xs text-muted">Nenhum cliente encontrado no Uniplus.</p>
              )}
            </div>
          )}
          {linkError ? <p className="text-xs text-open">{linkError}</p> : null}
        </div>

        <ConversationHistoryList items={history} showInsights={showInsights} onOpen={onOpenHistory} />

        <button
          type="submit"
          disabled={saving || !conversation.contact?.id}
          className="mt-auto rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white disabled:opacity-40"
        >
          {saving ? "Salvando…" : "Salvar contato"}
        </button>
      </form>
    </aside>
  );
}
