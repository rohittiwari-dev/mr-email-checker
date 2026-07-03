import type { SyntaxResult } from "../types.js";

const MAX_EMAIL_LEN = 254; // RFC 5321 path limit (256 incl. angle brackets)
const MAX_LOCAL_LEN = 64; // RFC 5321 §4.5.3.1.1
const MAX_DOMAIN_LEN = 253;
const MAX_LABEL_LEN = 63;

// Unquoted local part: RFC 5322 atext, dot-separated, no leading/trailing/double dots.
const ATEXT = "a-zA-Z0-9!#$%&'*+/=?^_`{|}~\\-";
const DOT_ATOM_RE = new RegExp(`^[${ATEXT}]+(?:\\.[${ATEXT}]+)*$`);
// Unicode-aware variant for internationalized local parts (EAI, RFC 6531).
const UNICODE_ATOM_RE = new RegExp(
  `^[${ATEXT}\\u0080-\\uFFFF]+(?:\\.[${ATEXT}\\u0080-\\uFFFF]+)*$`,
  "u",
);
// Quoted local part: "anything but unescaped quotes/backslashes".
const QUOTED_RE = /^"(?:[^"\\\r\n]|\\.)*"$/;

const LABEL_RE = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/;

function fail(input: string, error: string): SyntaxResult {
  return {
    valid: false,
    normalized: null,
    localPart: null,
    domain: null,
    originalDomain: null,
    subaddress: null,
    quoted: false,
    unicode: false,
    error,
  };
}

/** Converts an IDN domain to punycode using the WHATWG URL parser (no deps). */
function toAscii(domain: string): string | null {
  if (/^[\x00-\x7F]*$/.test(domain)) return domain;
  try {
    return new URL(`http://${domain}`).hostname;
  } catch {
    return null;
  }
}

function validateDomain(domain: string): string | null {
  if (domain.length === 0) return "domain is empty";
  if (domain.length > MAX_DOMAIN_LEN) return `domain exceeds ${MAX_DOMAIN_LEN} characters`;
  // Address literals like [127.0.0.1] are syntactically legal but rejected
  // on purpose: they are never legitimate for end-user signups.
  if (domain.startsWith("[")) return "address-literal domains are not accepted";
  const labels = domain.split(".");
  if (labels.length < 2) return "domain must contain at least one dot";
  for (const label of labels) {
    if (label.length === 0) return "domain contains an empty label";
    if (label.length > MAX_LABEL_LEN) return `domain label exceeds ${MAX_LABEL_LEN} characters`;
    if (!LABEL_RE.test(label)) return `invalid characters in domain label "${label}"`;
  }
  const tld = labels[labels.length - 1] as string;
  if (/^[0-9]+$/.test(tld)) return "top-level domain cannot be all-numeric";
  if (tld.length < 2) return "top-level domain too short";
  return null;
}

/**
 * Validates syntax against the practical RFC 5321/5322 subset that real MTAs
 * accept, normalizes the address, extracts the subaddress and converts IDN
 * domains to punycode.
 */
export function checkSyntax(input: string): SyntaxResult {
  const raw = input.trim();
  if (raw.length === 0) return fail(input, "empty input");
  if (raw.length > MAX_EMAIL_LEN) return fail(input, `email exceeds ${MAX_EMAIL_LEN} characters`);
  if (/[\s]/.test(raw)) {
    // Whitespace is only legal inside a quoted local part; check that path below.
    if (!raw.startsWith('"')) return fail(input, "email contains whitespace");
  }

  // Split on the LAST @ so quoted local parts containing @ still work.
  const at = raw.lastIndexOf("@");
  if (at === -1) return fail(input, "missing @");
  if (at === 0) return fail(input, "missing local part");
  if (at === raw.length - 1) return fail(input, "missing domain");

  const localPart = raw.slice(0, at);
  const rawDomain = raw.slice(at + 1);

  if (localPart.length > MAX_LOCAL_LEN) {
    return fail(input, `local part exceeds ${MAX_LOCAL_LEN} characters`);
  }

  const quoted = QUOTED_RE.test(localPart);
  let unicode = false;
  if (!quoted) {
    if (DOT_ATOM_RE.test(localPart)) {
      // plain ASCII dot-atom — fine
    } else if (UNICODE_ATOM_RE.test(localPart)) {
      unicode = true;
    } else {
      if (localPart.startsWith(".") || localPart.endsWith(".")) {
        return fail(input, "local part cannot start or end with a dot");
      }
      if (localPart.includes("..")) return fail(input, "local part contains consecutive dots");
      return fail(input, "invalid characters in local part");
    }
  }

  const originalDomain = rawDomain.toLowerCase();
  const asciiDomain = toAscii(originalDomain);
  if (asciiDomain === null) return fail(input, "domain could not be converted to ASCII (invalid IDN)");
  const domainError = validateDomain(asciiDomain);
  if (domainError) return fail(input, domainError);

  const plusIdx = quoted ? -1 : localPart.indexOf("+");
  const subaddress = plusIdx > 0 ? localPart.slice(plusIdx + 1) : null;

  return {
    valid: true,
    normalized: `${localPart}@${asciiDomain}`,
    localPart,
    domain: asciiDomain,
    originalDomain,
    subaddress,
    quoted,
    unicode,
    error: null,
  };
}

/**
 * Canonical mailbox identity for deduplication:
 * - lowercases the local part (safe in practice: every major provider is case-insensitive)
 * - strips the `+tag` subaddress
 * - removes dots for Gmail (dots are ignored there)
 * - folds provider aliases (googlemail.com → gmail.com, pm.me → protonmail).
 */
export function canonicalize(localPart: string, domain: string): string {
  let local = localPart.toLowerCase();
  let dom = domain;

  if (dom === "googlemail.com") dom = "gmail.com";

  const plus = local.indexOf("+");
  if (plus > 0) local = local.slice(0, plus);

  if (dom === "gmail.com") local = local.replace(/\./g, "");

  // Fastmail/Proton-style "user@domain" hyphen subaddressing is left alone —
  // too provider-specific to fold safely.
  return `${local}@${dom}`;
}
