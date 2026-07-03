import type { DomainInfo, MxResult, TypoSuggestion } from "../types.js";
import { getDisposableSet, getFreeProviderSet, matchDomainOrParent } from "../constants/lists.js";
import { POPULAR_DOMAINS, TLD_TYPOS, identifyProvider } from "../constants/meta.js";
import { damerauLevenshtein } from "../utils/index.js";

export interface ClassifyOptions {
  extraDisposable?: ReadonlySet<string>;
  extraFree?: ReadonlySet<string>;
  allowlist?: ReadonlySet<string>;
  blocklist?: ReadonlySet<string>;
}

/**
 * Classifies a domain as free / disposable / custom and — when MX records are
 * available — names the hosting provider.
 *
 * "custom" means a purchased / self-hosted mailbox domain: it isn't a known
 * free provider and isn't disposable. `mailProvider` reveals whether that
 * custom domain is actually hosted on Google Workspace, Microsoft 365, Zoho, etc.
 */
export function classifyDomain(
  domain: string,
  mx: MxResult | null,
  options: ClassifyOptions = {},
): DomainInfo {
  const { extraDisposable, extraFree, allowlist, blocklist } = options;

  const inAllow = allowlist?.has(domain) ?? false;
  const forcedDisposable = blocklist?.has(domain) ?? false;

  const isFreeProvider =
    (extraFree?.has(domain) ?? false) ||
    getFreeProviderSet().has(domain) ||
    matchDomainOrParent(domain, getFreeProviderSet()) !== null;

  let isDisposable = false;
  if (forcedDisposable) {
    isDisposable = true;
  } else if (!inAllow) {
    isDisposable =
      (extraDisposable?.has(domain) ?? false) ||
      matchDomainOrParent(domain, getDisposableSet()) !== null;
  }

  const mailProvider = mx && mx.records.length > 0 ? identifyProvider(mx.records.map((r) => r.exchange)) : null;

  // A custom domain: resolvable, accepts mail, not free, not disposable.
  const canReceive = mx?.valid ?? false;
  const isCustomDomain = !isFreeProvider && !isDisposable && canReceive;

  let kind: DomainInfo["kind"];
  if (isDisposable) kind = "disposable";
  else if (isFreeProvider) kind = "free";
  else if (isCustomDomain) kind = "custom";
  else kind = "unknown";

  return { kind, isFreeProvider, isDisposable, isCustomDomain, mailProvider };
}

/**
 * Suggests a correction when the domain looks like a near-miss of a popular one
 * (e.g. `gmial.com` → `gmail.com`, `gmail.con` → `gmail.com`).
 */
export function suggestTypo(domain: string, threshold = 1): TypoSuggestion | null {
  if (POPULAR_DOMAINS.includes(domain)) return null;

  // A known free provider is a real domain people use intentionally — never a typo.
  if (getFreeProviderSet().has(domain)) return null;

  // First, fix an obviously mistyped TLD (fast path, distance 0 on the SLD).
  const lastDot = domain.lastIndexOf(".");
  if (lastDot > 0) {
    const sld = domain.slice(0, lastDot);
    const tld = domain.slice(lastDot + 1);
    const fixedTld = TLD_TYPOS[tld];
    if (fixedTld) {
      const candidate = `${sld}.${fixedTld}`;
      if (POPULAR_DOMAINS.includes(candidate)) {
        return { suggestion: "", domain: candidate, distance: 1 };
      }
    }
  }

  // Damerau-Levenshtein so a single adjacent-letter swap (the most common typo)
  // counts as distance 1. With the default threshold of 1 this catches real
  // slips ("gmial" → "gmail") while rejecting different-but-close words
  // ("yopmail" vs "hotmail", which is 2 substitutions).
  let best: TypoSuggestion | null = null;
  for (const popular of POPULAR_DOMAINS) {
    const dist = damerauLevenshtein(domain, popular, threshold);
    if (dist > 0 && dist <= threshold && (best === null || dist < best.distance)) {
      best = { suggestion: "", domain: popular, distance: dist };
    }
  }
  return best;
}
