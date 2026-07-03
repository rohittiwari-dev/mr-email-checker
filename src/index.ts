/**
 * mr-email-checker
 * Production-grade email validation & verification for Node.js — zero dependencies.
 *
 * @packageDocumentation
 */

export {
  verifyEmail,
  verifyEmails,
  isValidEmail,
  isValidSyntax,
} from "./verify.js";

// Individual checks, exported for advanced/composed usage.
export { checkSyntax, canonicalize } from "./checks/syntax.js";
export { checkMx, clearMxCache } from "./checks/mx.js";
export { checkSmtp } from "./checks/smtp.js";
export { classifyDomain, suggestTypo } from "./checks/domain.js";

// Dataset access.
export {
  getDisposableSet,
  getFreeProviderSet,
  matchDomainOrParent,
  BUNDLED_COUNTS,
} from "./constants/lists.js";
export { identifyProvider, ROLE_ACCOUNTS, POPULAR_DOMAINS } from "./constants/meta.js";

// Types.
export type {
  EmailReport,
  EmailStatus,
  SyntaxResult,
  MxResult,
  MxRecord,
  MxStatus,
  SmtpResult,
  DomainInfo,
  DomainKind,
  SmtpVerdict,
  ReasonCode,
  TypoSuggestion,
  VerifyOptions,
  BatchOptions,
  SmtpOptions,
} from "./types.js";
