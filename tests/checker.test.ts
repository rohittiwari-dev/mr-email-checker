import { describe, it, expect } from "vitest";
import {
  checkSyntax,
  canonicalize,
  classifyDomain,
  suggestTypo,
  isValidSyntax,
  verifyEmail,
  getDisposableSet,
  getFreeProviderSet,
  BUNDLED_COUNTS,
} from "../src/index.js";
import type { MxRecord, MxResult } from "../src/index.js";

const validMx = (records: MxRecord[]): MxResult => ({
  valid: true,
  status: "ok",
  records,
  usedImplicitMx: false,
  error: null,
});

describe("checkSyntax", () => {
  it("accepts ordinary addresses", () => {
    const r = checkSyntax("Jane.Doe@Example.COM");
    expect(r.valid).toBe(true);
    expect(r.domain).toBe("example.com");
    expect(r.localPart).toBe("Jane.Doe");
    expect(r.normalized).toBe("Jane.Doe@example.com");
  });

  it("extracts subaddress", () => {
    expect(checkSyntax("user+newsletter@gmail.com").subaddress).toBe("newsletter");
  });

  it("flags unicode local parts", () => {
    const r = checkSyntax("bücher@example.com");
    expect(r.valid).toBe(true);
    expect(r.unicode).toBe(true);
  });

  it("punycodes IDN domains", () => {
    const r = checkSyntax("test@münchen.de");
    expect(r.valid).toBe(true);
    expect(r.domain).toBe("xn--mnchen-3ya.de");
    expect(r.originalDomain).toBe("münchen.de");
  });

  it("accepts quoted local parts", () => {
    const r = checkSyntax('"john doe"@example.com');
    expect(r.valid).toBe(true);
    expect(r.quoted).toBe(true);
  });

  it.each([
    ["", "empty input"],
    ["noatsign.com", "missing @"],
    ["@example.com", "missing local part"],
    ["user@", "missing domain"],
    ["user@localhost", "at least one dot"],
    ["user@exa mple.com", "whitespace"],
    ["a..b@example.com", "consecutive dots"],
    [".user@example.com", "start or end with a dot"],
    ["user@example.123", "all-numeric"],
    [`${"x".repeat(65)}@example.com`, "local part exceeds"],
  ])("rejects %s", (input, fragment) => {
    const r = checkSyntax(input);
    expect(r.valid).toBe(false);
    expect(r.error).toContain(fragment);
  });
});

describe("canonicalize", () => {
  it("removes gmail dots and subaddress", () => {
    expect(canonicalize("Jane.Doe+news", "gmail.com")).toBe("janedoe@gmail.com");
  });
  it("folds googlemail into gmail", () => {
    expect(canonicalize("jane", "googlemail.com")).toBe("jane@gmail.com");
  });
  it("keeps dots for non-gmail", () => {
    expect(canonicalize("jane.doe", "outlook.com")).toBe("jane.doe@outlook.com");
  });
});

describe("classifyDomain", () => {
  it("detects free providers", () => {
    const d = classifyDomain("gmail.com", validMx([{ exchange: "gmail-smtp-in.l.google.com", priority: 5 }]));
    expect(d.kind).toBe("free");
    expect(d.isFreeProvider).toBe(true);
    expect(d.mailProvider).toBe("google-workspace");
  });

  it("detects disposable domains", () => {
    const d = classifyDomain("mailinator.com", validMx([{ exchange: "mail.mailinator.com", priority: 10 }]));
    expect(d.isDisposable).toBe(true);
    expect(d.kind).toBe("disposable");
  });

  it("classifies a purchased/custom domain and names its host", () => {
    const d = classifyDomain(
      "acmecorp.com",
      validMx([{ exchange: "acmecorp-com.mail.protection.outlook.com", priority: 0 }]),
    );
    expect(d.isCustomDomain).toBe(true);
    expect(d.kind).toBe("custom");
    expect(d.mailProvider).toBe("microsoft-365");
  });

  it("honors allowlist and blocklist", () => {
    const allow = classifyDomain("mailinator.com", validMx([{ exchange: "x", priority: 1 }]), {
      allowlist: new Set(["mailinator.com"]),
    });
    expect(allow.isDisposable).toBe(false);

    const block = classifyDomain("example.com", validMx([{ exchange: "x", priority: 1 }]), {
      blocklist: new Set(["example.com"]),
    });
    expect(block.isDisposable).toBe(true);
  });
});

describe("suggestTypo", () => {
  it.each([
    ["gmial.com", "gmail.com"],
    ["gmai.com", "gmail.com"],
    ["yahooo.com", "yahoo.com"],
    ["hotmial.com", "hotmail.com"],
    ["outlok.com", "outlook.com"],
  ])("%s -> %s", (typo, fix) => {
    expect(suggestTypo(typo)?.domain).toBe(fix);
  });

  it("fixes mistyped TLDs", () => {
    expect(suggestTypo("gmail.con")?.domain).toBe("gmail.com");
  });

  it("returns null for exact popular domains", () => {
    expect(suggestTypo("gmail.com")).toBeNull();
  });

  it("returns null for clearly different domains", () => {
    expect(suggestTypo("mycompany.io")).toBeNull();
  });

  it("never suggests a typo for a known disposable domain (yopmail regression)", () => {
    // yopmail.com is edit-distance 2 from hotmail.com but is a real disposable domain.
    expect(suggestTypo("yopmail.com")).toBeNull();
  });

  it("never suggests a typo for a known free provider", () => {
    expect(suggestTypo("gmx.com")).toBeNull();
  });
});

describe("bundled datasets", () => {
  it("loads a large disposable set", () => {
    expect(getDisposableSet().size).toBe(BUNDLED_COUNTS.disposable);
    expect(getDisposableSet().size).toBeGreaterThan(100_000);
    expect(getDisposableSet().has("mailinator.com")).toBe(true);
  });
  it("loads free providers and never mislabels majors", () => {
    expect(getFreeProviderSet().has("gmail.com")).toBe(true);
    expect(getDisposableSet().has("gmail.com")).toBe(false);
  });
});

describe("verifyEmail (mocked DNS)", () => {
  const resolveMx = async (domain: string): Promise<MxRecord[]> => {
    if (domain === "gmail.com") return [{ exchange: "gmail-smtp-in.l.google.com", priority: 5 }];
    if (domain === "acmecorp.com")
      return [{ exchange: "acmecorp-com.mail.protection.outlook.com", priority: 0 }];
    const e = new Error("not found") as NodeJS.ErrnoException;
    e.code = "ENOTFOUND";
    throw e;
  };

  it("scores a free-provider address highly", async () => {
    const r = await verifyEmail("someone@gmail.com", { resolveMx, cacheTtlMs: 0 });
    expect(r.valid).toBe(true);
    expect(r.domain.kind).toBe("free");
    expect(r.score).toBeGreaterThanOrEqual(70);
    expect(r.risk).toBe("low");
  });

  it("flags a role account on a custom domain", async () => {
    const r = await verifyEmail("info@acmecorp.com", { resolveMx, cacheTtlMs: 0 });
    expect(r.isRoleAccount).toBe(true);
    expect(r.domain.isCustomDomain).toBe(true);
    expect(r.reasons).toContain("role_account");
    expect(r.reasons).toContain("custom_domain");
  });

  it("fails on non-existent domain", async () => {
    const r = await verifyEmail("test@no-such-domain-xyz.com", { resolveMx, cacheTtlMs: 0 });
    expect(r.valid).toBe(false);
    expect(r.mx.valid).toBe(false);
    expect(r.score).toBeLessThan(20);
  });

  it("returns a typo suggestion", async () => {
    const r = await verifyEmail("jane@gmial.com", { resolveMx, cacheTtlMs: 0 });
    expect(r.didYouMean?.suggestion).toBe("jane@gmail.com");
  });

  it("short-circuits on bad syntax without DNS", async () => {
    const r = await verifyEmail("not-an-email", { resolveMx, cacheTtlMs: 0 });
    expect(r.valid).toBe(false);
    expect(r.reasons).toContain("invalid_syntax");
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
  });
});

describe("isValidSyntax", () => {
  it("is a fast network-free boolean", () => {
    expect(isValidSyntax("a@b.com")).toBe(true);
    expect(isValidSyntax("a@b")).toBe(false);
  });
});
