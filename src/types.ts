/**
 * mr-email-checker — public type definitions.
 */

/**
 * The one field to look at: overall deliverability verdict.
 *
 * - `deliverable`   — the domain verifiably accepts mail and nothing disproved the mailbox.
 * - `risky`         — mail arrives, but you probably don't want to send it (disposable, catch-all).
 * - `undeliverable` — proven bad: invalid syntax, non-existent domain, no mail servers, or mailbox rejected.
 * - `unknown`       — verification itself failed (e.g. DNS was unreachable); NOT evidence against the address.
 */
export type EmailStatus = "deliverable" | "risky" | "undeliverable" | "unknown";

/** What the MX lookup actually established. */
export type MxStatus =
  | "ok" // domain can receive mail (MX, or implicit A/AAAA fallback)
  | "no_records" // authoritative answer: no MX, A or AAAA records
  | "nxdomain" // authoritative answer: the domain does not exist
  | "null_mx" // RFC 7505 null MX — the domain explicitly refuses mail
  | "error" // DNS lookup failed (network/resolver) — says nothing about the domain
  | "skipped"; // lookup never ran (e.g. syntax already failed)

/** How a domain is classified once all signals are combined. */
export type DomainKind =
  | "free" // gmail.com, yahoo.com, outlook.com …
  | "disposable" // mailinator.com, 10minutemail.com …
  | "custom" // a purchased / corporate / self-hosted mailbox domain
  | "unknown"; // could not resolve enough signal (e.g. DNS failed)

/** Deliverability verdict of the SMTP handshake. */
export type SmtpVerdict =
  | "deliverable" // RCPT TO accepted for the exact mailbox
  | "undeliverable" // RCPT TO rejected with a permanent 5xx
  | "catch_all" // server accepts every mailbox — cannot prove existence
  | "greylisted" // temporary 4xx — retry later
  | "blocked" // connection refused / our IP is blocked / port 25 filtered
  | "timeout" // server never answered in time
  | "skipped" // SMTP probing was disabled
  | "unknown"; // anything else

/** Machine-readable reason codes attached to a result. */
export type ReasonCode =
  | "invalid_syntax"
  | "local_part_too_long"
  | "domain_too_long"
  | "email_too_long"
  | "no_mx_records"
  | "no_dns_records"
  | "dns_error"
  | "disposable_domain"
  | "free_provider"
  | "custom_domain"
  | "role_account"
  | "mailbox_exists"
  | "mailbox_not_found"
  | "catch_all_domain"
  | "smtp_greylisted"
  | "smtp_blocked"
  | "smtp_timeout"
  | "smtp_skipped"
  | "possible_typo"
  | "subaddressed"
  | "unicode_local_part"
  | "quoted_local_part";

export interface SyntaxResult {
  /** True when the address is syntactically valid per the practical RFC 5321/5322 subset. */
  valid: boolean;
  /** Normalized form: trimmed + lowercased domain (local part case preserved). */
  normalized: string | null;
  /** Part before the `@`. */
  localPart: string | null;
  /** Part after the `@` (lowercased, punycoded when IDN). */
  domain: string | null;
  /** The domain as originally written (before punycode conversion). */
  originalDomain: string | null;
  /** `user+tag@…` → `tag`. */
  subaddress: string | null;
  /** True when the local part is a quoted string like `"john doe"@x.com`. */
  quoted: boolean;
  /** True when the local part contains non-ASCII characters. */
  unicode: boolean;
  /** Human-readable syntax error, when invalid. */
  error: string | null;
}

export interface MxRecord {
  exchange: string;
  priority: number;
}

export interface MxResult {
  /** True when the domain can receive mail (has MX, or an A/AAAA fallback per RFC 5321 §5.1). */
  valid: boolean;
  /**
   * What the lookup established. Crucially, `error` means the DNS query itself
   * failed (resolver down, network blocked) — the domain may be perfectly fine.
   * Only `no_records`, `nxdomain` and `null_mx` are proof the domain can't receive mail.
   */
  status: MxStatus;
  /** MX records sorted by priority (lowest first). */
  records: MxRecord[];
  /** True when there were no MX records but an A/AAAA record exists (implicit MX). */
  usedImplicitMx: boolean;
  /** DNS-level error string when resolution failed hard. */
  error: string | null;
}

export interface SmtpResult {
  verdict: SmtpVerdict;
  /** The MX host that was contacted. */
  host: string | null;
  /** Last SMTP reply code received (e.g. 250, 550). */
  code: number | null;
  /** Last SMTP reply message. */
  message: string | null;
  /** True when the server accepted a randomly generated mailbox too. */
  catchAll: boolean | null;
  /** Total time spent probing, in ms. */
  latencyMs: number;
}

export interface TypoSuggestion {
  /** Full corrected address, e.g. `jane@gmail.com`. */
  suggestion: string;
  /** The corrected domain. */
  domain: string;
  /** Levenshtein distance between the written and the suggested domain. */
  distance: number;
}

export interface DomainInfo {
  kind: DomainKind;
  /** True → gmail.com / yahoo.com / … (a free public mail provider). */
  isFreeProvider: boolean;
  /** True → known disposable / temporary email service. */
  isDisposable: boolean;
  /**
   * True → the domain is most likely a purchased mailbox domain
   * (custom / corporate / self-hosted): it resolves, accepts mail,
   * and is neither a free provider nor a disposable service.
   */
  isCustomDomain: boolean;
  /**
   * The mailbox provider inferred from MX records, when recognizable.
   * e.g. "google-workspace", "microsoft-365", "zoho", "protonmail" …
   */
  mailProvider: string | null;
}

export interface EmailReport {
  /** The input, exactly as given. */
  input: string;
  /** Normalized address (lowercased domain, punycoded IDN) or null when syntax failed. */
  email: string | null;
  /**
   * Canonical identity of the mailbox for dedupe purposes:
   * gmail dots removed, subaddress (`+tag`) stripped, provider aliases folded.
   */
  canonical: string | null;
  /**
   * Overall deliverability verdict — the simplest field to act on.
   * Gate signups on `status !== "undeliverable"` (and treat `risky` per your tolerance).
   */
  status: EmailStatus;
  /**
   * Overall boolean: never proven undeliverable.
   * Fails open: when verification itself errors (see `status === "unknown"`),
   * a real address is not condemned for a network hiccup.
   */
  valid: boolean;
  /** 0–100 confidence that mail sent to this address will reach a real human mailbox. */
  score: number;
  /** Coarse bucket derived from the score. */
  risk: "low" | "medium" | "high";
  /** Machine-readable reasons that influenced the verdict. */
  reasons: ReasonCode[];
  syntax: SyntaxResult;
  mx: MxResult;
  smtp: SmtpResult;
  domain: DomainInfo;
  /** True for role addresses such as admin@, info@, support@ … */
  isRoleAccount: boolean;
  /** "Did you mean …?" suggestion when the domain looks like a typo of a popular one. */
  didYouMean: TypoSuggestion | null;
  /** Wall-clock duration of the whole verification, in ms. */
  durationMs: number;
}

export interface SmtpOptions {
  /**
   * Enable the live SMTP handshake (RCPT TO probe).
   * Requires outbound TCP on port 25, which most clouds block by default.
   * @default false
   */
  enabled?: boolean;
  /** Sender address used in `MAIL FROM`. @default "verify@<heloHost>" */
  from?: string;
  /** Hostname announced in EHLO/HELO. @default "verifier.local" */
  heloHost?: string;
  /** SMTP port. @default 25 */
  port?: number;
  /** Per-connection timeout in ms. @default 5000 */
  timeoutMs?: number;
  /** Probe a random mailbox to detect catch-all domains. @default true */
  detectCatchAll?: boolean;
  /** How many MX hosts to try (in priority order) before giving up. @default 2 */
  maxHosts?: number;
}

export interface VerifyOptions {
  /** DNS resolution timeout in ms. @default 5000 */
  dnsTimeoutMs?: number;
  /** SMTP probing configuration. Disabled by default. */
  smtp?: SmtpOptions;
  /** Extra domains to treat as disposable (merged with the built-in list). */
  extraDisposableDomains?: Iterable<string>;
  /** Extra domains to treat as free providers (merged with the built-in list). */
  extraFreeProviders?: Iterable<string>;
  /** Domains to always trust (skips the disposable check for them). */
  allowlist?: Iterable<string>;
  /** Domains to always reject (forces `disposable_domain`). */
  blocklist?: Iterable<string>;
  /** Enable "did you mean" typo suggestions. @default true */
  suggestTypos?: boolean;
  /** Max Levenshtein distance for a typo suggestion. @default 2 */
  typoThreshold?: number;
  /** Cache TTL for DNS lookups in ms. Set 0 to disable. @default 300_000 (5 min) */
  cacheTtlMs?: number;
  /** Custom DNS resolver — handy for tests or DoH setups. */
  resolveMx?: (domain: string) => Promise<MxRecord[]>;
  /**
   * Retry lookups over DNS-over-HTTPS (Cloudflare, then Google) when the
   * system resolver is unreachable. Only fires on transport failures.
   * Set false if queried domains must never leave your network.
   * @default true
   */
  dohFallback?: boolean;
}

export interface BatchOptions extends VerifyOptions {
  /** Max verifications running at once. @default 10 */
  concurrency?: number;
}
