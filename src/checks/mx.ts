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
  /**
   * When the system resolver is unreachable (VPN, firewall, local DNS stub),
   * retry the lookup over DNS-over-HTTPS (Cloudflare, then Google) instead of
   * giving up. Only fires on transport failures — never replaces a working
   * system resolver. Set false if queried domains must not leave your network.
   * @default true
   */
  dohFallback?: boolean;
}

/**
 * Resolves the receiving mail servers for a domain.
 *
 * Follows RFC 5321 §5.1: when a domain publishes no MX records, its A/AAAA
 * record acts as an implicit MX ("null MX" `.` records are treated as
 * an explicit refusal to receive mail, per RFC 7505).
 */
export async function checkMx(domain: string, options: CheckMxOptions = {}): Promise<MxResult> {
  const { timeoutMs = 5000, cacheTtlMs = 300_000, resolveMx = dnsResolveMx, dohFallback = true } = options;

  const cache = getCache(cacheTtlMs);
  const cached = cache?.get(domain);
  if (cached) return cached;

  let result = await resolveWithFallback(domain, timeoutMs, resolveMx);
  if (result.status === "error" && dohFallback) {
    result = (await resolveViaDoh(domain, timeoutMs)) ?? result;
  }
  // Transport failures are transient — caching one would pin a wrong verdict
  // on a perfectly good domain for the whole TTL.
  if (result.status !== "error") cache?.set(domain, result);
  return result;
}

/**
 * DNS answers that are statements about the domain itself. Every other error
 * code (ECONNREFUSED, ETIMEOUT, ESERVFAIL, EAI_AGAIN …) is a transport problem
 * between us and the resolver and proves nothing about the domain.
 */
const AUTHORITATIVE_CODES = new Set(["ENOTFOUND", "ENODATA"]);

async function resolveMxWithRetry(
  domain: string,
  timeoutMs: number,
  resolveMx: (domain: string) => Promise<MxRecord[]>,
): Promise<MxRecord[]> {
  try {
    return await withTimeout(resolveMx(domain), timeoutMs, "DNS MX lookup timed out");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (AUTHORITATIVE_CODES.has(code ?? "")) throw err;
    // Transient failure — a single retry rescues most resolver blips.
    return await withTimeout(resolveMx(domain), timeoutMs, "DNS MX lookup timed out");
  }
}

/**
 * Sorts MX records and detects RFC 7505 null MX ("." at priority 0 = the
 * domain explicitly refuses mail). Returns null when the list is empty so the
 * caller can fall back to the implicit MX (A/AAAA).
 */
function interpretMxRecords(records: MxRecord[]): MxResult | null {
  const sorted = [...records]
    .map((r) => ({ exchange: r.exchange.replace(/\.$/, ""), priority: r.priority }))
    .sort((a, b) => a.priority - b.priority);

  const nullMx = sorted.length > 0 && sorted.every((r) => r.exchange === "" || r.exchange === ".");
  if (nullMx) {
    return { valid: false, status: "null_mx", records: [], usedImplicitMx: false, error: "domain publishes a null MX (does not accept mail)" };
  }
  if (sorted.length > 0) {
    return { valid: true, status: "ok", records: sorted, usedImplicitMx: false, error: null };
  }
  return null;
}

async function resolveWithFallback(
  domain: string,
  timeoutMs: number,
  resolveMx: (domain: string) => Promise<MxRecord[]>,
): Promise<MxResult> {
  try {
    const records = await resolveMxWithRetry(domain, timeoutMs, resolveMx);
    const interpreted = interpretMxRecords(records);
    if (interpreted) return interpreted;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOTFOUND") {
      return { valid: false, status: "nxdomain", records: [], usedImplicitMx: false, error: "domain does not exist" };
    }
    if (code !== "ENODATA") {
      return {
        valid: false,
        status: "error",
        records: [],
        usedImplicitMx: false,
        error: `DNS error: ${code ?? (err as Error).message}`,
      };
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
        status: "ok",
        records: [{ exchange: domain, priority: 0 }],
        usedImplicitMx: true,
        error: null,
      };
    }
    // "No records" is only trustworthy when every lookup that failed did so
    // with an authoritative answer.
    const transport = [a, aaaa].find(
      (s): s is PromiseRejectedResult =>
        s.status === "rejected" && !AUTHORITATIVE_CODES.has((s.reason as NodeJS.ErrnoException).code ?? ""),
    );
    if (transport) {
      const code = (transport.reason as NodeJS.ErrnoException).code ?? (transport.reason as Error).message;
      return { valid: false, status: "error", records: [], usedImplicitMx: false, error: `DNS error: ${code}` };
    }
    return { valid: false, status: "no_records", records: [], usedImplicitMx: false, error: "no MX, A or AAAA records" };
  } catch (err) {
    return {
      valid: false,
      status: "error",
      records: [],
      usedImplicitMx: false,
      error: `DNS error: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`,
    };
  }
}

// ---------------------------------------------------------------------------
// DNS-over-HTTPS fallback
//
// When the machine's own resolver refuses or drops queries (VPN split-DNS,
// firewalls that block node's direct port-53 traffic, local DNS stubs), the
// OS may still have working HTTPS connectivity. Querying a public DoH JSON
// endpoint then yields a *real* answer instead of an "unknown" verdict.
// ---------------------------------------------------------------------------

const DOH_ENDPOINTS = [
  "https://cloudflare-dns.com/dns-query",
  "https://dns.google/resolve",
] as const;

interface DohAnswer {
  type: number;
  data: string;
}

interface DohResponse {
  Status: number;
  Answer?: DohAnswer[];
}

async function dohQuery(
  endpoint: string,
  domain: string,
  type: "MX" | "A" | "AAAA",
  timeoutMs: number,
): Promise<DohResponse | null> {
  try {
    const res = await fetch(`${endpoint}?name=${encodeURIComponent(domain)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return (await res.json()) as DohResponse;
  } catch {
    return null;
  }
}

/**
 * Resolves the domain's mail servers entirely over DoH.
 * Returns null when no endpoint could give a usable answer — the caller keeps
 * its transport-error result in that case.
 */
async function resolveViaDoh(domain: string, timeoutMs: number): Promise<MxResult | null> {
  for (const endpoint of DOH_ENDPOINTS) {
    const mx = await dohQuery(endpoint, domain, "MX", timeoutMs);
    if (!mx) continue;

    // DNS RCODE 3 = NXDOMAIN.
    if (mx.Status === 3) {
      return { valid: false, status: "nxdomain", records: [], usedImplicitMx: false, error: "domain does not exist" };
    }
    if (mx.Status !== 0) continue; // SERVFAIL etc. — try the next endpoint.

    const records: MxRecord[] = (mx.Answer ?? [])
      .filter((a) => a.type === 15) // MX only; answers may include CNAME hops.
      .flatMap((a) => {
        const [priority, exchange = ""] = a.data.trim().split(/\s+/);
        const p = Number(priority);
        return Number.isFinite(p) ? [{ exchange: exchange.replace(/\.$/, ""), priority: p }] : [];
      });

    const interpreted = interpretMxRecords(records);
    if (interpreted) return interpreted;

    // No MX records → implicit MX via A/AAAA, still over DoH.
    const [a, aaaa] = await Promise.all([
      dohQuery(endpoint, domain, "A", timeoutMs),
      dohQuery(endpoint, domain, "AAAA", timeoutMs),
    ]);
    const hasAddress = [a, aaaa].some(
      (r) => r?.Status === 0 && (r.Answer ?? []).some((x) => x.type === 1 || x.type === 28),
    );
    if (hasAddress) {
      return { valid: true, status: "ok", records: [{ exchange: domain, priority: 0 }], usedImplicitMx: true, error: null };
    }
    if (a && aaaa) {
      return { valid: false, status: "no_records", records: [], usedImplicitMx: false, error: "no MX, A or AAAA records" };
    }
    // Couldn't complete the picture on this endpoint — try the next.
  }
  return null;
}
