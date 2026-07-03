/**
 * Lazy loaders for the bundled datasets.
 *
 * The lists (~140k disposable domains + ~4.5k free providers) are embedded as
 * gzip+base64 blobs and inflated with node:zlib on first access, so importing
 * the package stays instant and there are ZERO runtime dependencies.
 */
import { gunzipSync } from "node:zlib";
import { DISPOSABLE_GZ_B64, DISPOSABLE_COUNT } from "./disposable.data.js";
import { FREE_GZ_B64, FREE_COUNT } from "./free.data.js";

function inflate(b64: string): Set<string> {
  const text = gunzipSync(Buffer.from(b64, "base64")).toString("utf8");
  return new Set(text.split("\n"));
}

let disposable: Set<string> | null = null;
let free: Set<string> | null = null;

/** ~140k known disposable / temporary email domains (lazily inflated, cached). */
export function getDisposableSet(): ReadonlySet<string> {
  return (disposable ??= inflate(DISPOSABLE_GZ_B64));
}

/** ~4.5k known free public mailbox providers (lazily inflated, cached). */
export function getFreeProviderSet(): ReadonlySet<string> {
  return (free ??= inflate(FREE_GZ_B64));
}

export const BUNDLED_COUNTS = {
  disposable: DISPOSABLE_COUNT,
  freeProviders: FREE_COUNT,
} as const;

/**
 * Checks a domain against a set, walking up parent domains so that
 * `foo.bar.mailinator.com` matches a `mailinator.com` entry.
 */
export function matchDomainOrParent(domain: string, set: ReadonlySet<string>): string | null {
  let d = domain;
  for (;;) {
    if (set.has(d)) return d;
    const dot = d.indexOf(".");
    if (dot === -1) return null;
    d = d.slice(dot + 1);
    if (!d.includes(".")) {
      // Reached the bare TLD — one last exact check then stop.
      return set.has(d) ? d : null;
    }
  }
}
