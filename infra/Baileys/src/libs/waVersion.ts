import type { WAVersion } from "baileys";
import { loadBaileys } from "./baileysModule";
import { logger } from "../utils/logger";

export type WaVersionSource = "env" | "wa-web" | "baileys" | "fallback";

export interface ResolvedWaVersion {
  version: WAVersion;
  isLatest: boolean;
  source: WaVersionSource;
}

interface VersionFetchResult {
  version?: WAVersion;
  isLatest?: boolean;
  error?: unknown;
}

export interface WaVersionFetcherDeps {
  fetchLatestWaWebVersion?: () => Promise<VersionFetchResult>;
  fetchLatestBaileysVersion?: () => Promise<VersionFetchResult>;
  envVersion?: string;
  now?: () => number;
  timeoutMs?: number;
}

// Revisão mínima conhecida do WhatsApp Web — evita cair para a revisão antiga
// embutida no pacote Baileys caso o fetch remoto falhe temporariamente.
export const FALLBACK_WA_VERSION: WAVersion = [2, 3000, 1056670190];

const DEFAULT_CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 horas
const DEFAULT_FETCH_TIMEOUT_MS = 10000;

let cachedVersion: (ResolvedWaVersion & { fetchedAt: number }) | null = null;

export const isValidWaVersion = (value: unknown): value is WAVersion =>
  Array.isArray(value) &&
  value.length === 3 &&
  value.every(part => typeof part === "number" && Number.isInteger(part) && part >= 0);

export const parseWaVersionString = (raw?: string): WAVersion | null => {
  if (!raw) return null;
  const parts = raw
    .trim()
    .split(/[.,\s]+/)
    .filter(Boolean)
    .map(part => Number(part));
  if (!isValidWaVersion(parts)) return null;
  return parts;
};

export const compareWaVersion = (a: WAVersion, b: WAVersion): number => {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
};

export const maxWaVersion = (a: WAVersion, b: WAVersion): WAVersion =>
  compareWaVersion(a, b) >= 0 ? a : b;

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Timeout após ${timeoutMs}ms`)), timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export const invalidateWaVersionCache = (): void => {
  cachedVersion = null;
};

export const resolveWaVersion = async (
  options: { forceRefresh?: boolean; cacheTtlMs?: number } = {},
  deps?: WaVersionFetcherDeps
): Promise<ResolvedWaVersion> => {
  const envRaw = deps ? deps.envVersion : process.env.WA_WEB_VERSION;
  const envParsed = parseWaVersionString(envRaw);
  if (envParsed) {
    return { version: envParsed, isLatest: true, source: "env" };
  }

  const now = deps?.now ? deps.now() : Date.now();
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const timeoutMs = deps?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;

  if (
    !options.forceRefresh &&
    cachedVersion &&
    cachedVersion.isLatest &&
    now - cachedVersion.fetchedAt < cacheTtlMs
  ) {
    return {
      version: cachedVersion.version,
      isLatest: cachedVersion.isLatest,
      source: cachedVersion.source
    };
  }

  const baileysMod = deps ? null : await loadBaileys();
  const fetchWaWeb =
    deps?.fetchLatestWaWebVersion ??
    (baileysMod && typeof baileysMod.fetchLatestWaWebVersion === "function"
      ? () => baileysMod.fetchLatestWaWebVersion()
      : undefined);
  const fetchBaileys =
    deps?.fetchLatestBaileysVersion ??
    (baileysMod && typeof baileysMod.fetchLatestBaileysVersion === "function"
      ? () => baileysMod.fetchLatestBaileysVersion()
      : undefined);

  // 1) Busca a revisão ativa direto do WhatsApp Web (evita rejeição 405 por
  // revisão antiga no baileys-version.json do repositório do Baileys).
  if (fetchWaWeb) {
    try {
      const result = await withTimeout(fetchWaWeb(), timeoutMs);
      if (result?.isLatest && isValidWaVersion(result.version)) {
        const resolved: ResolvedWaVersion = {
          version: result.version,
          isLatest: true,
          source: "wa-web"
        };
        cachedVersion = { ...resolved, fetchedAt: now };
        return resolved;
      }
      logger.warn({
        msg: "waVersion: fetchLatestWaWebVersion não retornou versão atualizada, tentando fallback.",
        version: result?.version,
        isLatest: result?.isLatest,
        error: result?.error
      });
    } catch (error) {
      logger.warn({
        msg: "waVersion: falha ao consultar versão ativa do WhatsApp Web, tentando fallback.",
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  // 2) Fallback: consulta fetchLatestBaileysVersion, mas nunca regride abaixo
  // da revisão mínima conhecida (FALLBACK_WA_VERSION). Não grava no cache longo
  // para tentar novamente o WhatsApp Web na próxima reconexão.
  if (fetchBaileys) {
    try {
      const result = await withTimeout(fetchBaileys(), timeoutMs);
      if (result?.isLatest && isValidWaVersion(result.version)) {
        const best = maxWaVersion(result.version, FALLBACK_WA_VERSION);
        const usedBaileys = compareWaVersion(result.version, FALLBACK_WA_VERSION) >= 0;
        return {
          version: best,
          isLatest: false,
          source: usedBaileys ? "baileys" : "fallback"
        };
      }
    } catch (error) {
      logger.warn({
        msg: "waVersion: falha no fallback fetchLatestBaileysVersion.",
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  return {
    version: [...FALLBACK_WA_VERSION] as WAVersion,
    isLatest: false,
    source: "fallback"
  };
};
