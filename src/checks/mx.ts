import { resolveMx as dnsResolveMx, resolve4, resolve6 } from "node:dns/promises";
import type { MxRecord, MxResult } from "../types.js";
import { TtlCache, withTimeout } from "../utils/index.js";

const cacheByTtl = new Map<number, TtlCache<MxResult>>();

function getCache(ttlMs: number): TtlCache<MxResult> | null {
  if (ttlMs <= 0) return null;
  let c = cacheByTtl.get(ttlMs);
  if (!c) {
    c = new TtlCache<MxResult>(ttlMs);
    cacheByTtl.set(ttlMs, c);
  }
  return c;
}

/** Drop cached DNS results (useful in long-lived workers/tests). */
export function clearMxCache(): void {
  for (const c of cacheByTtl.values()) c.clear();
}

export interface CheckMxOptions {
  timeoutMs?: number;
  cacheTtlMs?: number;
  /** Custom resolver — injected for tests or DNS-over-HTTPS setups. */
  resolveMx?: (domain: string) => Promise<MxRecord[]>;
}

/**
 * Resolves the receiving mail servers for a domain.
 *
 * Follows RFC 5321 §5.1: when a domain publishes no MX records, its A/AAAA
 * record acts as an implicit MX ("null MX" `.` records are treated as
 * an explicit refusal to receive mail, per RFC 7505).
 */
export async function checkMx(domain: string, options: CheckMxOptions = {}): Promise<MxResult> {
  const { timeoutMs = 5000, cacheTtlMs = 300_000, resolveMx = dnsResolveMx } = options;

  const cache = getCache(cacheTtlMs);
  const cached = cache?.get(domain);
  if (cached) return cached;

  const result = await resolveWithFallback(domain, timeoutMs, resolveMx);
  cache?.set(domain, result);
  return result;
}

async function resolveWithFallback(
  domain: string,
  timeoutMs: number,
  resolveMx: (domain: string) => Promise<MxRecord[]>,
): Promise<MxResult> {
  try {
    const records = await withTimeout(resolveMx(domain), timeoutMs, "DNS MX lookup timed out");
    const sorted = [...records]
      .map((r) => ({ exchange: r.exchange.replace(/\.$/, ""), priority: r.priority }))
      .sort((a, b) => a.priority - b.priority);

    // RFC 7505 null MX: a single record "." at priority 0 = domain refuses mail.
    const nullMx = sorted.length > 0 && sorted.every((r) => r.exchange === "" || r.exchange === ".");
    if (nullMx) {
      return { valid: false, records: [], usedImplicitMx: false, error: "domain publishes a null MX (does not accept mail)" };
    }
    if (sorted.length > 0) {
      return { valid: true, records: sorted, usedImplicitMx: false, error: null };
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOTFOUND" && code !== "ENODATA") {
      return {
        valid: false,
        records: [],
        usedImplicitMx: false,
        error: `DNS error: ${code ?? (err as Error).message}`,
      };
    }
    if (code === "ENOTFOUND") {
      return { valid: false, records: [], usedImplicitMx: false, error: "domain does not exist" };
    }
  }

  // No MX records → try the implicit MX (A/AAAA).
  try {
    const [a, aaaa] = await withTimeout(
      Promise.allSettled([resolve4(domain), resolve6(domain)]),
      timeoutMs,
      "DNS A/AAAA lookup timed out",
    );
    const hasAddress =
      (a.status === "fulfilled" && a.value.length > 0) ||
      (aaaa.status === "fulfilled" && aaaa.value.length > 0);
    if (hasAddress) {
      return {
        valid: true,
        records: [{ exchange: domain, priority: 0 }],
        usedImplicitMx: true,
        error: null,
      };
    }
    return { valid: false, records: [], usedImplicitMx: false, error: "no MX, A or AAAA records" };
  } catch (err) {
    return {
      valid: false,
      records: [],
      usedImplicitMx: false,
      error: `DNS error: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`,
    };
  }
}
