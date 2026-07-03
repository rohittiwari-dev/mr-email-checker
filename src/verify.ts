import type {
  BatchOptions,
  EmailReport,
  EmailStatus,
  ReasonCode,
  VerifyOptions,
} from "./types.js";
import { checkSyntax, canonicalize } from "./checks/syntax.js";
import { checkMx } from "./checks/mx.js";
import { checkSmtp } from "./checks/smtp.js";
import { classifyDomain, suggestTypo } from "./checks/domain.js";
import { ROLE_ACCOUNTS } from "./constants/meta.js";
import { pool } from "./utils/index.js";

function toSet(it: Iterable<string> | undefined): ReadonlySet<string> | undefined {
  if (!it) return undefined;
  const s = new Set<string>();
  for (const v of it) s.add(v.toLowerCase().trim());
  return s;
}

function riskFromScore(score: number): "low" | "medium" | "high" {
  if (score >= 70) return "low";
  if (score >= 40) return "medium";
  return "high";
}

/**
 * Fully verifies a single email address.
 *
 * The pipeline short-circuits on syntax failure, then resolves MX, classifies
 * the domain, optionally performs a live SMTP mailbox probe, and finally
 * folds every signal into a 0–100 deliverability score.
 */
export async function verifyEmail(input: string, options: VerifyOptions = {}): Promise<EmailReport> {
  const started = Date.now();
  const reasons = new Set<ReasonCode>();

  const syntax = checkSyntax(input);

  const emptyMx = (): EmailReport["mx"] => ({ valid: false, status: "skipped", records: [], usedImplicitMx: false, error: null });
  const skippedSmtp = {
    verdict: "skipped" as const,
    host: null,
    code: null,
    message: null,
    catchAll: null,
    latencyMs: 0,
  };

  if (!syntax.valid || syntax.domain === null || syntax.localPart === null) {
    reasons.add("invalid_syntax");
    return {
      input,
      email: null,
      canonical: null,
      status: "undeliverable",
      valid: false,
      score: 0,
      risk: "high",
      reasons: [...reasons],
      syntax,
      mx: emptyMx(),
      smtp: skippedSmtp,
      domain: { kind: "unknown", isFreeProvider: false, isDisposable: false, isCustomDomain: false, mailProvider: null },
      isRoleAccount: false,
      didYouMean: null,
      durationMs: Date.now() - started,
    };
  }

  const { domain, localPart } = syntax;
  if (syntax.unicode) reasons.add("unicode_local_part");
  if (syntax.quoted) reasons.add("quoted_local_part");
  if (syntax.subaddress) reasons.add("subaddressed");

  // Role account?
  const bareLocal = (syntax.subaddress ? localPart.slice(0, localPart.indexOf("+")) : localPart).toLowerCase();
  const isRoleAccount = ROLE_ACCOUNTS.has(bareLocal);
  if (isRoleAccount) reasons.add("role_account");

  // Typo suggestion.
  const didYouMean =
    options.suggestTypos === false
      ? null
      : (() => {
          const t = suggestTypo(domain, options.typoThreshold ?? 1);
          if (!t) return null;
          reasons.add("possible_typo");
          return { ...t, suggestion: `${localPart}@${t.domain}` };
        })();

  // MX resolution.
  const mx = await checkMx(domain, {
    timeoutMs: options.dnsTimeoutMs ?? 5000,
    cacheTtlMs: options.cacheTtlMs ?? 300_000,
    ...(options.resolveMx ? { resolveMx: options.resolveMx } : {}),
    ...(options.dohFallback !== undefined ? { dohFallback: options.dohFallback } : {}),
  });
  if (mx.status === "error") {
    // The lookup itself failed — that's a fact about our network, not the domain.
    reasons.add("dns_error");
  } else if (mx.status === "nxdomain") {
    reasons.add("no_dns_records");
  } else if (!mx.valid) {
    reasons.add("no_mx_records");
  }

  // Domain classification.
  const extraDisposable = toSet(options.extraDisposableDomains);
  const extraFree = toSet(options.extraFreeProviders);
  const allowlist = toSet(options.allowlist);
  const blocklist = toSet(options.blocklist);
  const classifyOpts: Parameters<typeof classifyDomain>[2] = {};
  if (extraDisposable) classifyOpts.extraDisposable = extraDisposable;
  if (extraFree) classifyOpts.extraFree = extraFree;
  if (allowlist) classifyOpts.allowlist = allowlist;
  if (blocklist) classifyOpts.blocklist = blocklist;
  const domainInfo = classifyDomain(domain, mx, classifyOpts);
  if (domainInfo.isDisposable) reasons.add("disposable_domain");
  if (domainInfo.isFreeProvider) reasons.add("free_provider");
  if (domainInfo.isCustomDomain) reasons.add("custom_domain");

  // SMTP mailbox probe (only if enabled and the domain can receive mail).
  let smtp = skippedSmtp as EmailReport["smtp"];
  if (options.smtp?.enabled && mx.valid && mx.records.length > 0) {
    smtp = await checkSmtp(syntax.normalized as string, domain, mx.records, options.smtp);
    switch (smtp.verdict) {
      case "deliverable":
        reasons.add("mailbox_exists");
        break;
      case "undeliverable":
        reasons.add("mailbox_not_found");
        break;
      case "catch_all":
        reasons.add("catch_all_domain");
        break;
      case "greylisted":
        reasons.add("smtp_greylisted");
        break;
      case "blocked":
        reasons.add("smtp_blocked");
        break;
      case "timeout":
        reasons.add("smtp_timeout");
        break;
    }
  } else if (options.smtp?.enabled) {
    reasons.add("smtp_skipped");
  }

  const score = computeScore({ mx, smtp, domainInfo, isRoleAccount, hasTypo: didYouMean !== null });
  const status = computeStatus(mx, smtp, domainInfo);
  const valid = status !== "undeliverable" && !domainInfo.isDisposable;

  return {
    input,
    email: syntax.normalized,
    canonical: canonicalize(localPart, domain),
    status,
    valid,
    score,
    risk: riskFromScore(score),
    reasons: [...reasons],
    syntax,
    mx,
    smtp,
    domain: domainInfo,
    isRoleAccount,
    didYouMean,
    durationMs: Date.now() - started,
  };
}

/**
 * Collapses every signal into the single verdict most callers should act on.
 * Only *authoritative* negatives produce "undeliverable" — a failed lookup
 * yields "unknown" so a network hiccup never condemns a real address.
 */
function computeStatus(
  mx: EmailReport["mx"],
  smtp: EmailReport["smtp"],
  domainInfo: EmailReport["domain"],
): EmailStatus {
  if (smtp.verdict === "undeliverable") return "undeliverable";
  if (!mx.valid && mx.status !== "error") return "undeliverable"; // nxdomain, null MX, or no records at all
  // Static list knowledge holds even when DNS was unreachable.
  if (domainInfo.isDisposable) return "risky";
  if (mx.status === "error") return "unknown";
  if (smtp.verdict === "catch_all") return "risky";
  return "deliverable";
}

interface ScoreInput {
  mx: EmailReport["mx"];
  smtp: EmailReport["smtp"];
  domainInfo: EmailReport["domain"];
  isRoleAccount: boolean;
  hasTypo: boolean;
}

/** Folds every signal into a 0–100 deliverability confidence score. */
function computeScore({ mx, smtp, domainInfo, isRoleAccount, hasTypo }: ScoreInput): number {
  if (domainInfo.isDisposable) return 2;
  if (mx.status === "error") {
    // DNS never answered — score reflects "unverified", not "bad".
    let s = 45;
    if (domainInfo.isFreeProvider) s += 15; // known major provider: the domain surely exists.
    if (isRoleAccount) s -= 8;
    if (hasTypo) s -= 25;
    return Math.max(0, Math.min(100, s));
  }
  if (!mx.valid) return 5;

  let score = 55; // baseline: syntactically valid + has MX.

  if (domainInfo.isFreeProvider) score += 15; // major provider, reliable delivery.
  if (domainInfo.isCustomDomain) score += 10;
  if (domainInfo.mailProvider) score += 5; // recognised professional host.
  if (mx.usedImplicitMx) score -= 5; // A-record fallback is weaker.

  switch (smtp.verdict) {
    case "deliverable":
      score += 35;
      break;
    case "catch_all":
      score += 5; // accepts everything → can't confirm the mailbox.
      break;
    case "undeliverable":
      return 8;
    case "greylisted":
      score += 8;
      break;
    case "blocked":
    case "timeout":
    case "unknown":
    case "skipped":
      // No SMTP signal — neither reward nor punish beyond the DNS baseline.
      break;
  }

  if (isRoleAccount) score -= 8;
  if (hasTypo) score -= 25;

  return Math.max(0, Math.min(100, Math.round(score)));
}

/** Verifies many addresses with bounded concurrency. */
export async function verifyEmails(
  emails: readonly string[],
  options: BatchOptions = {},
): Promise<EmailReport[]> {
  const { concurrency = 10, ...rest } = options;
  return pool(emails, concurrency, (email) => verifyEmail(email, rest));
}

/** True when the address is syntactically valid AND its domain can receive mail. */
export async function isValidEmail(input: string, options: VerifyOptions = {}): Promise<boolean> {
  const r = await verifyEmail(input, options);
  return r.valid;
}

/** Synchronous, network-free syntax check. Returns just the boolean. */
export function isValidSyntax(input: string): boolean {
  return checkSyntax(input).valid;
}
