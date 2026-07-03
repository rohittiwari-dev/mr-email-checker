/** Local parts that indicate a role / functional mailbox rather than a person. */
export const ROLE_ACCOUNTS: ReadonlySet<string> = new Set([
  "abuse", "admin", "administrator", "billing", "careers", "compliance",
  "contact", "customercare", "customerservice", "dev", "developer", "devops",
  "dns", "enquiries", "enquiry", "everyone", "feedback", "finance", "ftp",
  "hello", "help", "helpdesk", "hostmaster", "hr", "info", "inquiries",
  "inquiry", "invoice", "invoices", "it", "jobs", "legal", "list", "mail",
  "mailer-daemon", "marketing", "media", "newsletter", "no-reply", "noc",
  "noreply", "no.reply", "notifications", "office", "operations", "orders",
  "partners", "payments", "postmaster", "press", "privacy", "recruiting",
  "recruitment", "root", "sales", "security", "service", "services", "spam",
  "staff", "subscribe", "support", "sysadmin", "team", "tech", "unsubscribe",
  "usenet", "uucp", "webmaster", "www",
]);

/**
 * High-traffic domains used for "did you mean …?" typo detection.
 * Kept intentionally small — suggestions must be high-precision.
 */
export const POPULAR_DOMAINS: readonly string[] = [
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "yahoo.co.in",
  "hotmail.com", "hotmail.co.uk", "outlook.com", "live.com", "msn.com",
  "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com",
  "zoho.com", "fastmail.com", "gmx.com", "gmx.de", "web.de", "mail.com",
  "mail.ru", "yandex.com", "yandex.ru", "qq.com", "163.com", "126.com",
  "naver.com", "rediffmail.com", "comcast.net", "verizon.net", "att.net",
  "btinternet.com", "orange.fr", "free.fr", "t-online.de", "libero.it",
  "uol.com.br", "wp.pl", "seznam.cz",
];

/** Common misspellings of top-level domains, mapped to their correction. */
export const TLD_TYPOS: Readonly<Record<string, string>> = {
  "con": "com", "cmo": "com", "ocm": "com", "co,": "com", "vom": "com",
  "xom": "com", "comm": "com", "cim": "com", "cpm": "com", "com,": "com",
  "ner": "net", "nte": "net", "met": "net", "ogr": "org", "orh": "org",
  "or": "org",
};

/**
 * MX host suffix → provider fingerprint. Lets callers see *who actually hosts*
 * the mailbox — the strongest signal that a custom domain is a purchased,
 * professionally hosted mailbox (e.g. Google Workspace on a company domain).
 */
export const MX_PROVIDERS: readonly { suffix: string; provider: string }[] = [
  { suffix: ".google.com", provider: "google-workspace" },
  { suffix: ".googlemail.com", provider: "google-workspace" },
  { suffix: ".outlook.com", provider: "microsoft-365" },
  { suffix: ".olc.protection.outlook.com", provider: "microsoft-365" },
  { suffix: ".mail.protection.outlook.com", provider: "microsoft-365" },
  { suffix: ".zoho.com", provider: "zoho" },
  { suffix: ".zoho.in", provider: "zoho" },
  { suffix: ".zoho.eu", provider: "zoho" },
  { suffix: ".protonmail.ch", provider: "protonmail" },
  { suffix: ".messagingengine.com", provider: "fastmail" },
  { suffix: ".yandex.net", provider: "yandex" },
  { suffix: ".mail.ru", provider: "mail-ru" },
  { suffix: ".qq.com", provider: "tencent" },
  { suffix: ".icloud.com", provider: "apple-icloud" },
  { suffix: ".mimecast.com", provider: "mimecast" },
  { suffix: ".pphosted.com", provider: "proofpoint" },
  { suffix: ".ppe-hosted.com", provider: "proofpoint" },
  { suffix: ".barracudanetworks.com", provider: "barracuda" },
  { suffix: ".secureserver.net", provider: "godaddy" },
  { suffix: ".emailsrvr.com", provider: "rackspace" },
  { suffix: ".privateemail.com", provider: "namecheap" },
  { suffix: ".registrar-servers.com", provider: "namecheap" },
  { suffix: ".hostinger.com", provider: "hostinger" },
  { suffix: ".titan.email", provider: "titan" },
  { suffix: ".ovh.net", provider: "ovh" },
  { suffix: ".ionos.com", provider: "ionos" },
  { suffix: ".ionos.de", provider: "ionos" },
  { suffix: ".kundenserver.de", provider: "ionos" },
  { suffix: ".amazonaws.com", provider: "amazon-ses/workmail" },
  { suffix: ".awsapps.com", provider: "amazon-workmail" },
  { suffix: ".mailgun.org", provider: "mailgun" },
  { suffix: ".sendgrid.net", provider: "sendgrid" },
  { suffix: ".mxrouting.net", provider: "mxroute" },
  { suffix: ".migadu.com", provider: "migadu" },
  { suffix: ".mxhichina.com", provider: "alibaba-mail" },
  { suffix: ".naver.com", provider: "naver-works" },
  { suffix: ".daum.net", provider: "kakao" },
  { suffix: ".hiworks.co.kr", provider: "hiworks" },
  { suffix: ".yahoodns.net", provider: "yahoo" },
  { suffix: ".gmx.net", provider: "gmx" },
  { suffix: ".rzone.de", provider: "strato" },
  { suffix: ".cloudflare.net", provider: "cloudflare-email-routing" },
  { suffix: ".mx.cloudflare.net", provider: "cloudflare-email-routing" },
  { suffix: ".improvmx.com", provider: "improvmx" },
  { suffix: ".forwardemail.net", provider: "forwardemail" },
  { suffix: ".simplelogin.co", provider: "simplelogin" },
];

/** Identify the mailbox provider from a list of MX exchanges. */
export function identifyProvider(exchanges: readonly string[]): string | null {
  for (const raw of exchanges) {
    const host = raw.toLowerCase().replace(/\.$/, "");
    for (const { suffix, provider } of MX_PROVIDERS) {
      if (host.endsWith(suffix) || host === suffix.slice(1)) return provider;
    }
  }
  return null;
}
