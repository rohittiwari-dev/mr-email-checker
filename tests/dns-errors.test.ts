import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { checkMx, clearMxCache, verifyEmail } from "../src/index.js";
import type { MxRecord } from "../src/index.js";

const dnsErr = (code: string): NodeJS.ErrnoException => {
  const e = new Error(code) as NodeJS.ErrnoException;
  e.code = code;
  return e;
};

describe("checkMx — DNS transport failures vs authoritative answers", () => {
  beforeEach(() => clearMxCache());

  it("reports a transient DNS failure as status 'error', not as missing records", async () => {
    const r = await checkMx("transient-fail.example", {
      cacheTtlMs: 0,
      dohFallback: false,
      resolveMx: async () => {
        throw dnsErr("ECONNREFUSED");
      },
    });
    expect(r.status).toBe("error");
    expect(r.valid).toBe(false);
    expect(r.error).toContain("ECONNREFUSED");
  });

  it("retries once and succeeds when the first attempt fails transiently", async () => {
    let calls = 0;
    const r = await checkMx("flaky.example", {
      cacheTtlMs: 0,
      resolveMx: async () => {
        calls++;
        if (calls === 1) throw dnsErr("ECONNREFUSED");
        return [{ exchange: "mx.flaky.example", priority: 10 }];
      },
    });
    expect(calls).toBe(2);
    expect(r.status).toBe("ok");
    expect(r.valid).toBe(true);
    expect(r.records).toEqual([{ exchange: "mx.flaky.example", priority: 10 }]);
  });

  it("gives up after one retry on a persistent transient failure", async () => {
    let calls = 0;
    const r = await checkMx("down.example", {
      cacheTtlMs: 0,
      dohFallback: false,
      resolveMx: async () => {
        calls++;
        throw dnsErr("ETIMEOUT");
      },
    });
    expect(calls).toBe(2);
    expect(r.status).toBe("error");
  });

  it("does not cache transient failures", async () => {
    let calls = 0;
    const resolveMx = async (): Promise<MxRecord[]> => {
      calls++;
      // First checkMx call burns attempts 1 and 2 (initial + retry).
      if (calls <= 2) throw dnsErr("ECONNREFUSED");
      return [{ exchange: "mx.recovered.example", priority: 10 }];
    };
    const first = await checkMx("recovered.example", { cacheTtlMs: 60_000, dohFallback: false, resolveMx });
    expect(first.status).toBe("error");

    const second = await checkMx("recovered.example", { cacheTtlMs: 60_000, dohFallback: false, resolveMx });
    expect(second.status).toBe("ok");
    expect(second.valid).toBe(true);
  });

  it("keeps NXDOMAIN as an authoritative negative", async () => {
    let calls = 0;
    const r = await checkMx("no-such.example", {
      cacheTtlMs: 0,
      resolveMx: async () => {
        calls++;
        throw dnsErr("ENOTFOUND");
      },
    });
    expect(calls).toBe(1); // authoritative answers are not retried
    expect(r.status).toBe("nxdomain");
    expect(r.valid).toBe(false);
  });

  it("treats a null MX as an explicit refusal, not an error", async () => {
    const r = await checkMx("nullmx.example", {
      cacheTtlMs: 0,
      resolveMx: async () => [{ exchange: ".", priority: 0 }],
    });
    expect(r.status).toBe("null_mx");
    expect(r.valid).toBe(false);
  });
});

describe("verifyEmail — DNS failure must not condemn the address (getmetherapy.com regression)", () => {
  it("returns status 'unknown' with dns_error instead of a false no_mx_records", async () => {
    const r = await verifyEmail("rohitt@getmetherapy.com", {
      cacheTtlMs: 0,
      dohFallback: false,
      resolveMx: async () => {
        throw dnsErr("ECONNREFUSED");
      },
    });
    expect(r.status).toBe("unknown");
    expect(r.valid).toBe(true); // fail open: never proven invalid
    expect(r.reasons).toContain("dns_error");
    expect(r.reasons).not.toContain("no_mx_records");
    expect(r.reasons).not.toContain("no_dns_records");
    expect(r.mx.status).toBe("error");
    expect(r.score).toBeGreaterThanOrEqual(40);
    expect(r.risk).not.toBe("high");
  });
});

describe("checkMx — DNS-over-HTTPS fallback when the system resolver is unreachable", () => {
  const failingResolver = async (): Promise<MxRecord[]> => {
    throw dnsErr("ECONNREFUSED");
  };

  const dohResponse = (body: unknown) =>
    ({ ok: true, json: async () => body }) as Response;

  beforeEach(() => clearMxCache());
  afterEach(() => vi.unstubAllGlobals());

  it("recovers real MX records over DoH", async () => {
    vi.stubGlobal("fetch", async (url: string | URL) => {
      const u = String(url);
      if (u.includes("type=MX")) {
        return dohResponse({
          Status: 0,
          Answer: [
            { type: 15, data: "5 alt1.aspmx.l.google.com." },
            { type: 15, data: "1 aspmx.l.google.com." },
          ],
        });
      }
      return dohResponse({ Status: 0, Answer: [] });
    });

    const r = await checkMx("getmetherapy.com", { cacheTtlMs: 0, resolveMx: failingResolver });
    expect(r.status).toBe("ok");
    expect(r.valid).toBe(true);
    expect(r.records[0]).toEqual({ exchange: "aspmx.l.google.com", priority: 1 });
  });

  it("returns an authoritative nxdomain from DoH", async () => {
    vi.stubGlobal("fetch", async () => dohResponse({ Status: 3 }));
    const r = await checkMx("gone.example", { cacheTtlMs: 0, resolveMx: failingResolver });
    expect(r.status).toBe("nxdomain");
    expect(r.valid).toBe(false);
  });

  it("stays at status 'error' when DoH is also unreachable", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("network down");
    });
    const r = await checkMx("dark.example", { cacheTtlMs: 0, resolveMx: failingResolver });
    expect(r.status).toBe("error");
  });

  it("never calls DoH when dohFallback is disabled", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const r = await checkMx("private.example", {
      cacheTtlMs: 0,
      dohFallback: false,
      resolveMx: failingResolver,
    });
    expect(r.status).toBe("error");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("never calls DoH when the system resolver answered authoritatively", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const r = await checkMx("really-gone.example", {
      cacheTtlMs: 0,
      resolveMx: async () => {
        throw dnsErr("ENOTFOUND");
      },
    });
    expect(r.status).toBe("nxdomain");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rescues the full verifyEmail verdict over DoH", async () => {
    vi.stubGlobal("fetch", async (url: string | URL) => {
      const u = String(url);
      if (u.includes("type=MX")) {
        return dohResponse({ Status: 0, Answer: [{ type: 15, data: "1 aspmx.l.google.com." }] });
      }
      return dohResponse({ Status: 0, Answer: [] });
    });

    const r = await verifyEmail("rohitt@getmetherapy.com", { cacheTtlMs: 0, resolveMx: failingResolver });
    expect(r.status).toBe("deliverable");
    expect(r.valid).toBe(true);
    expect(r.domain.isCustomDomain).toBe(true);
    expect(r.domain.mailProvider).toBe("google-workspace");
    expect(r.reasons).not.toContain("dns_error");
  });
});

describe("verifyEmail — top-level status field", () => {
  const resolveMx = async (domain: string): Promise<MxRecord[]> => {
    if (domain === "gmail.com") return [{ exchange: "gmail-smtp-in.l.google.com", priority: 5 }];
    if (domain === "mailinator.com") return [{ exchange: "mail.mailinator.com", priority: 10 }];
    throw dnsErr("ENOTFOUND");
  };

  it("is 'deliverable' when the domain verifiably accepts mail", async () => {
    const r = await verifyEmail("someone@gmail.com", { resolveMx, cacheTtlMs: 0 });
    expect(r.status).toBe("deliverable");
    expect(r.valid).toBe(true);
  });

  it("is 'risky' for disposable domains (they accept mail, but you shouldn't)", async () => {
    const r = await verifyEmail("x@mailinator.com", { resolveMx, cacheTtlMs: 0 });
    expect(r.status).toBe("risky");
    expect(r.valid).toBe(false);
  });

  it("is 'undeliverable' when the domain does not exist", async () => {
    const r = await verifyEmail("test@no-such-domain-xyz.com", { resolveMx, cacheTtlMs: 0 });
    expect(r.status).toBe("undeliverable");
    expect(r.valid).toBe(false);
  });

  it("stays 'risky' for a known disposable domain even when DNS fails", async () => {
    // Static list knowledge does not depend on DNS being reachable.
    const r = await verifyEmail("x@mailinator.com", {
      cacheTtlMs: 0,
      dohFallback: false,
      resolveMx: async () => {
        const e = new Error("ECONNREFUSED") as NodeJS.ErrnoException;
        e.code = "ECONNREFUSED";
        throw e;
      },
    });
    expect(r.status).toBe("risky");
    expect(r.valid).toBe(false);
  });

  it("is 'undeliverable' on invalid syntax", async () => {
    const r = await verifyEmail("not-an-email", { resolveMx, cacheTtlMs: 0 });
    expect(r.status).toBe("undeliverable");
    expect(r.valid).toBe(false);
  });
});
