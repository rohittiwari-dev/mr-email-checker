# Changelog

All notable changes to this project will be documented in this file.

## [0.1.2] - 2026-07-03

### Fixed

- **DNS transport failures no longer condemn valid addresses.** Previously a resolver error (`ECONNREFUSED`, `ETIMEOUT`, `ESERVFAIL`, …) was reported as `no_mx_records` with `valid: false` and score 5 — falsely rejecting real, deliverable domains whenever the local resolver hiccuped. Such failures now retry once, fall back to DNS-over-HTTPS, and only then surface as `status: "unknown"` with a `dns_error` reason (score stays neutral, `valid` fails open).
- Transport failures are no longer written to the DNS cache, so a transient outage can't pin a wrong verdict for the whole TTL.
- `no_dns_records` vs `no_mx_records` is now derived from a structured `MxResult.status` instead of matching on error-message text.

### Added

- `EmailReport.status` — a single top-level verdict: `"deliverable" | "risky" | "undeliverable" | "unknown"`. Only authoritative DNS answers or SMTP rejections produce `undeliverable`.
- `MxResult.status` — what the MX lookup actually established: `"ok" | "no_records" | "nxdomain" | "null_mx" | "error" | "skipped"`.
- Built-in DNS-over-HTTPS fallback (Cloudflare, then Google) when the system resolver is unreachable; disable with `dohFallback: false` if queried domains must not leave your network.
- Known-disposable domains keep `status: "risky"` even when DNS is unreachable — static list knowledge doesn't depend on the resolver.

## [0.1.0] - 2026-07-03

### Added

- Email syntax validation with Unicode and quoted local-part support.
- MX lookup checks with A/AAAA implicit-MX fallback and null-MX handling.
- Optional SMTP mailbox verification with catch-all detection.
- Disposable and free-provider domain detection using bundled datasets.
- Custom/purchased mailbox domain classification and mail provider detection.
- Role account detection for addresses like `info@` and `support@`.
- Typo suggestions using Damerau-Levenshtein distance.
- Deliverability scoring with low, medium, and high risk buckets.
- Batch verification helpers and individual check exports.
- TypeScript types and dual ESM/CJS package builds.

### Release

- Published as the first public npm release of `mr-email-checker`.
- Packaged for Node.js 18+ with zero runtime dependencies.
