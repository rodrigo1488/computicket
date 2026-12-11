"use client";

import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, LoaderCircle, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { flask } from "@/lib/api";
import { cn } from "@/lib/cn";

export type ClientOption = {
  id: number;
  name: string;
  document?: string;
  phone?: string;
};

export function ClientSelect({
  label = "Cliente",
  value,
  selectedName,
  initialQuery = "",
  onChange,
  placeholder = "Selecione",
  searchPlaceholder = "Buscar cliente…",
  required = false,
  disabled = false,
  className,
}: {
  label?: string;
  value: string;
  selectedName?: string | null;
  initialQuery?: string;
  onChange: (clientId: string, client: ClientOption | null) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery);
  const [pickedClient, setPickedClient] = useState<ClientOption | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (initialQuery) {
      setQuery(initialQuery);
      setDebouncedQuery(initialQuery);
    }
  }, [initialQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const clients = useQuery({
    queryKey: ["clients-select", debouncedQuery],
    queryFn: () =>
      flask.get<{ items: ClientOption[] }>(
        `/api/web/clients?q=${encodeURIComponent(debouncedQuery)}&per_page=30`,
      ),
    enabled: open || Boolean(value && !selectedName && !pickedClient),
    placeholderData: (prev) => prev,
  });

  const options = useMemo(() => {
    const items = clients.data?.items || [];
    if (value && selectedName && !items.some((c) => String(c.id) === String(value))) {
      return [{ id: Number(value), name: selectedName }, ...items];
    }
    return items;
  }, [clients.data?.items, value, selectedName]);

  const displayLabel = useMemo(() => {
    if (!value) return "";
    if (pickedClient && String(pickedClient.id) === String(value)) return pickedClient.name;
    const found = options.find((c) => String(c.id) === String(value));
    if (found) return found.name;
    if (selectedName) return selectedName;
    return `Cliente #${value}`;
  }, [value, pickedClient, options, selectedName]);

  const handleSelect = (client: ClientOption) => {
    setPickedClient(client);
    onChange(String(client.id), client);
    setOpen(false);
  };

  const handleClear = (event: React.MouseEvent) => {
    event.stopPropagation();
    setPickedClient(null);
    onChange("", null);
  };

  return (
    <div ref={rootRef} className={cn("relative block", className)}>
      <span className="block text-[11px] font-medium tracking-[0.08em] text-muted uppercase">
        {label}
      </span>

      {/* Input oculto apenas para validação HTML nativa quando required=true */}
      {required ? (
        <input
          tabIndex={-1}
          aria-hidden="true"
          required
          value={value}
          onChange={() => {}}
          className="pointer-events-none absolute bottom-0 left-0 h-0 w-full opacity-0"
        />
      ) : null}

      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => !disabled && setOpen((prev) => !prev)}
        className={cn(
          "mt-1 flex w-full items-center justify-between gap-2 border-0 border-b border-line bg-transparent py-2 text-left text-[15px] transition-colors focus:border-ink focus:outline-none disabled:opacity-50",
          displayLabel ? "text-ink" : "text-muted",
        )}
      >
        <span className="truncate">{displayLabel || placeholder}</span>
        <span className="flex shrink-0 items-center gap-1 text-muted">
          {value && !disabled ? (
            <span
              role="button"
              tabIndex={-1}
              aria-label="Limpar cliente selecionado"
              onClick={handleClear}
              className="rounded p-0.5 hover:bg-wash hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </span>
          ) : null}
          <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
        </span>
      </button>

      {open ? (
        <div
          role="listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1 overflow-hidden rounded-xl border border-line bg-surface shadow-xl"
        >
          <div className="sticky top-0 border-b border-line bg-surface p-2">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-4 w-4 text-muted" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={searchPlaceholder}
                autoComplete="off"
                className="w-full rounded-lg border border-line bg-canvas py-1.5 pl-8 pr-8 text-sm text-ink placeholder:text-muted focus:border-brand focus:outline-none"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Limpar busca"
                  className="absolute right-2 rounded p-0.5 text-muted hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          </div>

          <div className="max-h-60 overflow-y-auto p-1">
            {clients.isFetching && !options.length ? (
              <p className="flex items-center gap-2 px-3 py-3 text-sm text-muted">
                <LoaderCircle className="h-4 w-4 animate-spin" />
                Buscando clientes…
              </p>
            ) : options.length ? (
              options.map((client) => {
                const isSelected = String(client.id) === String(value);
                return (
                  <button
                    key={client.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => handleSelect(client)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-wash",
                      isSelected ? "bg-wash font-medium text-ink" : "text-ink",
                    )}
                  >
                    <span className="min-w-0 truncate">
                      <span className="block truncate">{client.name}</span>
                      {client.document ? (
                        <span className="block truncate text-xs text-muted">{client.document}</span>
                      ) : null}
                    </span>
                    {isSelected ? <Check className="h-4 w-4 shrink-0 text-brand" /> : null}
                  </button>
                );
              })
            ) : (
              <p className="px-3 py-3 text-sm text-muted">Nenhum cliente encontrado.</p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
