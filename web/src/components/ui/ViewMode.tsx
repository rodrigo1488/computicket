"use client";

import { LayoutGrid, Search, Table2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export type ViewMode = "table" | "cards";

function readInitialViewMode(storageKey: string): ViewMode {
  if (typeof window === "undefined") return "table";
  const saved = window.localStorage.getItem(storageKey);
  if (saved === "table" || saved === "cards") return saved;
  return window.innerWidth < 768 ? "cards" : "table";
}

export function useViewMode(storageKey: string): [ViewMode, (next: ViewMode) => void] {
  const [viewMode, setViewMode] = useState<ViewMode>("table");

  useEffect(() => {
    setViewMode(readInitialViewMode(storageKey));
  }, [storageKey]);

  const changeViewMode = (next: ViewMode) => {
    setViewMode(next);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(storageKey, next);
    }
  };

  return [viewMode, changeViewMode];
}

export function ViewModeToggle({
  value,
  onChange,
}: {
  value: ViewMode;
  onChange: (next: ViewMode) => void;
}) {
  return (
    <div
      className="inline-flex h-10 shrink-0 items-center rounded-xl border border-line bg-wash p-1"
      role="group"
      aria-label="Modo de visualização"
    >
      <button
        type="button"
        onClick={() => onChange("table")}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors sm:text-sm",
          value === "table" ? "bg-surface text-navy shadow-sm" : "text-muted hover:text-ink",
        )}
        title="Visualizar em tabela"
        aria-pressed={value === "table"}
      >
        <Table2 className="h-4 w-4" />
        <span>Tabela</span>
      </button>
      <button
        type="button"
        onClick={() => onChange("cards")}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors sm:text-sm",
          value === "cards" ? "bg-surface text-navy shadow-sm" : "text-muted hover:text-ink",
        )}
        title="Visualizar em cards"
        aria-pressed={value === "cards"}
      >
        <LayoutGrid className="h-4 w-4" />
        <span>Cards</span>
      </button>
    </div>
  );
}

export type CardsViewProps<T> = {
  items: T[];
  loading?: boolean;
  refreshing?: boolean;
  searchPlaceholder?: string;
  searchValue?: string;
  onSearch?: (q: string) => void;
  hideSearch?: boolean;
  empty?: string;
  keyExtractor: (item: T, index: number) => string | number;
  renderCard: (item: T, index: number) => ReactNode;
};

export function CardsView<T>({
  items,
  loading = false,
  refreshing = false,
  searchPlaceholder = "Buscar…",
  searchValue = "",
  onSearch,
  hideSearch = false,
  empty = "Nenhum registro",
  keyExtractor,
  renderCard,
}: CardsViewProps<T>) {
  const [searchDraft, setSearchDraft] = useState(searchValue);

  useEffect(() => {
    setSearchDraft(searchValue);
  }, [searchValue]);

  const busy = loading || refreshing;

  return (
    <div>
      {!hideSearch && onSearch ? (
        <form
          className="mb-4 flex w-full items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onSearch(searchDraft.trim());
          }}
        >
          <input
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            placeholder={searchPlaceholder}
            disabled={busy}
            className="h-10 min-w-0 max-w-md flex-1 rounded-lg border border-line bg-surface px-3 text-sm text-ink placeholder:text-muted"
          />
          <button
            type="submit"
            disabled={busy}
            className="inline-flex h-10 shrink-0 items-center gap-2 rounded-lg bg-brand px-3.5 text-sm font-medium text-white hover:bg-brand/90 disabled:cursor-wait disabled:opacity-60 sm:px-4"
          >
            <Search className="h-4 w-4" />
            <span>Buscar</span>
          </button>
        </form>
      ) : null}

      {loading && items.length === 0 ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-48 animate-pulse rounded-2xl border border-line bg-wash/60 p-4"
            />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-line bg-surface px-4 py-10 text-center text-sm text-muted">
          {empty}
        </div>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((item, idx) => (
            <div key={keyExtractor(item, idx)} className="flex">
              {renderCard(item, idx)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export type EntityCardField = {
  label: string;
  value: ReactNode;
  fullWidth?: boolean;
};

export function EntityCard({
  headerLeft,
  actions,
  title,
  subtitle,
  fields,
  footer,
}: {
  headerLeft?: ReactNode;
  actions?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  fields?: EntityCardField[];
  footer?: ReactNode;
}) {
  return (
    <article className="flex w-full flex-col justify-between rounded-2xl border border-line bg-surface p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] transition hover:border-brand/30 hover:shadow-md">
      <div>
        {headerLeft || actions ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">{headerLeft}</div>
            {actions}
          </div>
        ) : null}

        <div className="mt-2.5 text-base font-semibold leading-snug text-navy">{title}</div>
        {subtitle ? <div className="mt-1 line-clamp-2 text-xs text-muted">{subtitle}</div> : null}

        {fields && fields.length > 0 ? (
          <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 rounded-xl bg-wash/60 p-2.5 text-xs">
            {fields.map((f) => (
              <div key={f.label} className={cn("min-w-0", f.fullWidth && "col-span-2")}>
                <dt className="text-[10px] uppercase tracking-wide text-muted">{f.label}</dt>
                <dd className="truncate font-medium text-ink">{f.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>

      {footer ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5 text-xs text-muted">
          {footer}
        </div>
      ) : null}
    </article>
  );
}
