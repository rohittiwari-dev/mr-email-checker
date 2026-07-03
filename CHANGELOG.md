# Changelog

All notable changes to this project will be documented in this file.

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
