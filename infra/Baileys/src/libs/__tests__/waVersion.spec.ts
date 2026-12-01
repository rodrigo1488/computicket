jest.mock("../../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
  }
}));

import {
  FALLBACK_WA_VERSION,
  invalidateWaVersionCache,
  parseWaVersionString,
  resolveWaVersion
} from "../waVersion";

describe("waVersion", () => {
  beforeEach(() => {
    invalidateWaVersionCache();
  });

  it("prioriza a revisão ativa do WhatsApp Web em vez de fetchLatestBaileysVersion", async () => {
    const fetchLatestWaWebVersion = jest.fn().mockResolvedValue({
      version: [2, 3000, 1056670190],
      isLatest: true
    });
    const fetchLatestBaileysVersion = jest.fn().mockResolvedValue({
      version: [2, 3000, 1043857760],
      isLatest: true
    });

    const result = await resolveWaVersion(
      {},
      { fetchLatestWaWebVersion, fetchLatestBaileysVersion, now: () => 1000 }
    );

    expect(result).toEqual({
      version: [2, 3000, 1056670190],
      isLatest: true,
      source: "wa-web"
    });
    expect(fetchLatestWaWebVersion).toHaveBeenCalledTimes(1);
    expect(fetchLatestBaileysVersion).not.toHaveBeenCalled();
  });

  it("reutiliza o cache dentro do TTL e refaz busca após invalidateWaVersionCache", async () => {
    const fetchLatestWaWebVersion = jest
      .fn()
      .mockResolvedValueOnce({ version: [2, 3000, 1056670190], isLatest: true })
      .mockResolvedValueOnce({ version: [2, 3000, 1059999999], isLatest: true });

    const first = await resolveWaVersion(
      { cacheTtlMs: 60_000 },
      { fetchLatestWaWebVersion, now: () => 1000 }
    );
    const second = await resolveWaVersion(
      { cacheTtlMs: 60_000 },
      { fetchLatestWaWebVersion, now: () => 30_000 }
    );
    expect(first.version).toEqual([2, 3000, 1056670190]);
    expect(second.version).toEqual([2, 3000, 1056670190]);
    expect(fetchLatestWaWebVersion).toHaveBeenCalledTimes(1);

    invalidateWaVersionCache();

    const third = await resolveWaVersion(
      { cacheTtlMs: 60_000 },
      { fetchLatestWaWebVersion, now: () => 35_000 }
    );
    expect(third.version).toEqual([2, 3000, 1059999999]);
    expect(fetchLatestWaWebVersion).toHaveBeenCalledTimes(2);
  });

  it("não regride para a revisão antiga do Baileys quando o WhatsApp Web falha e não fixa o fallback no cache", async () => {
    const fetchLatestWaWebVersion = jest
      .fn()
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce({ version: [2, 3000, 1058000000], isLatest: true });
    const fetchLatestBaileysVersion = jest.fn().mockResolvedValue({
      version: [2, 3000, 1043857760],
      isLatest: true
    });

    const fallback = await resolveWaVersion(
      {},
      { fetchLatestWaWebVersion, fetchLatestBaileysVersion, now: () => 1000 }
    );
    expect(fallback).toEqual({
      version: FALLBACK_WA_VERSION,
      isLatest: false,
      source: "fallback"
    });

    // Próxima chamada tenta o WhatsApp Web de novo (fallback não foi cacheado)
    const recovered = await resolveWaVersion(
      {},
      { fetchLatestWaWebVersion, fetchLatestBaileysVersion, now: () => 2000 }
    );
    expect(recovered).toEqual({
      version: [2, 3000, 1058000000],
      isLatest: true,
      source: "wa-web"
    });
  });

  it("usa a revisão do Baileys no fallback quando ela for mais nova que FALLBACK_WA_VERSION", async () => {
    const fetchLatestWaWebVersion = jest.fn().mockResolvedValue({
      version: [2, 3000, 1043857760],
      isLatest: false
    });
    const fetchLatestBaileysVersion = jest.fn().mockResolvedValue({
      version: [2, 3000, 1060000001],
      isLatest: true
    });

    const result = await resolveWaVersion(
      {},
      { fetchLatestWaWebVersion, fetchLatestBaileysVersion, now: () => 1000 }
    );
    expect(result).toEqual({
      version: [2, 3000, 1060000001],
      isLatest: false,
      source: "baileys"
    });
  });

  it("respeita override explícito via WA_WEB_VERSION", async () => {
    const fetchLatestWaWebVersion = jest.fn();
    const result = await resolveWaVersion(
      {},
      { fetchLatestWaWebVersion, envVersion: "2.3000.1056670190" }
    );
    expect(result).toEqual({
      version: [2, 3000, 1056670190],
      isLatest: true,
      source: "env"
    });
    expect(fetchLatestWaWebVersion).not.toHaveBeenCalled();
    expect(parseWaVersionString("2,3000,1056670190")).toEqual([2, 3000, 1056670190]);
    expect(parseWaVersionString("invalido")).toBeNull();
  });

  it("aplica timeout no fetch do WhatsApp Web e cai para fallback sem travar", async () => {
    const neverResolves = jest.fn(() => new Promise<never>(() => undefined));
    const result = await resolveWaVersion(
      {},
      {
        fetchLatestWaWebVersion: neverResolves,
        fetchLatestBaileysVersion: neverResolves,
        timeoutMs: 25
      }
    );
    expect(result).toEqual({
      version: FALLBACK_WA_VERSION,
      isLatest: false,
      source: "fallback"
    });
  });
});
