import { createConnection, type Socket } from "node:net";
import { randomBytes } from "node:crypto";
import type { MxRecord, SmtpOptions, SmtpResult } from "../types.js";

interface SmtpReply {
  code: number;
  message: string;
}

/**
 * A tiny line-buffered SMTP client. Handles multiline replies
 * (`250-foo` … `250 bar`) and resolves one reply at a time.
 */
class SmtpSession {
  private socket: Socket;
  private buffer = "";
  private queue: { resolve: (r: SmtpReply) => void; reject: (e: Error) => void }[] = [];
  private pending: SmtpReply | null = null;
  private lines: string[] = [];
  private closed = false;

  constructor(socket: Socket) {
    this.socket = socket;
    socket.setEncoding("ascii");
    socket.on("data", (chunk: string) => this.onData(chunk));
    socket.on("error", (err) => this.fail(err));
    socket.on("close", () => this.fail(new Error("connection closed")));
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, "");
      this.buffer = this.buffer.slice(idx + 1);
      // Format: "250-text" (more to come) or "250 text" (final).
      const m = /^(\d{3})([ -])?(.*)$/.exec(line);
      if (!m) continue;
      const code = Number(m[1]);
      const isFinal = m[2] !== "-";
      this.lines.push(m[3] ?? "");
      if (isFinal) {
        const reply: SmtpReply = { code, message: this.lines.join(" ") };
        this.lines = [];
        const waiter = this.queue.shift();
        if (waiter) waiter.resolve(reply);
        else this.pending = reply;
      }
    }
  }

  private fail(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.queue) w.reject(err);
    this.queue = [];
  }

  /** Awaits the next server reply. */
  read(): Promise<SmtpReply> {
    if (this.pending) {
      const r = this.pending;
      this.pending = null;
      return Promise.resolve(r);
    }
    if (this.closed) return Promise.reject(new Error("connection closed"));
    return new Promise((resolve, reject) => this.queue.push({ resolve, reject }));
  }

  /** Sends a command and awaits its reply. */
  async command(line: string): Promise<SmtpReply> {
    this.socket.write(line + "\r\n");
    return this.read();
  }

  quit(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.write("QUIT\r\n");
    } catch {
      /* ignore */
    }
    this.socket.destroy();
  }
}

function connect(host: string, port: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("connection timed out"));
    }, timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function randomLocalPart(): string {
  return `no-such-user-${randomBytes(8).toString("hex")}`;
}

const OK = (c: number) => c >= 200 && c < 300;

async function probeHost(
  host: string,
  email: string,
  domain: string,
  opts: Required<Omit<SmtpOptions, "enabled">>,
): Promise<SmtpResult> {
  const start = Date.now();
  const base: SmtpResult = {
    verdict: "unknown",
    host,
    code: null,
    message: null,
    catchAll: null,
    latencyMs: 0,
  };
  let session: SmtpSession | null = null;
  try {
    const socket = await connect(host, opts.port, opts.timeoutMs);
    socket.setTimeout(opts.timeoutMs, () => socket.destroy());
    session = new SmtpSession(socket);

    const greeting = await session.read();
    if (!OK(greeting.code)) {
      return { ...base, verdict: "blocked", code: greeting.code, message: greeting.message, latencyMs: Date.now() - start };
    }

    let helo = await session.command(`EHLO ${opts.heloHost}`);
    if (!OK(helo.code)) helo = await session.command(`HELO ${opts.heloHost}`);
    if (!OK(helo.code)) {
      return { ...base, verdict: "blocked", code: helo.code, message: helo.message, latencyMs: Date.now() - start };
    }

    const mailFrom = await session.command(`MAIL FROM:<${opts.from}>`);
    if (!OK(mailFrom.code)) {
      return { ...base, verdict: "blocked", code: mailFrom.code, message: mailFrom.message, latencyMs: Date.now() - start };
    }

    const rcpt = await session.command(`RCPT TO:<${email}>`);
    const realExists = OK(rcpt.code);

    // Greylisting: temporary 4xx means "try again later", not a verdict.
    if (rcpt.code >= 400 && rcpt.code < 500) {
      return { ...base, verdict: "greylisted", code: rcpt.code, message: rcpt.message, latencyMs: Date.now() - start };
    }

    let catchAll: boolean | null = null;
    if (opts.detectCatchAll && realExists) {
      const decoy = await session.command(`RCPT TO:<${randomLocalPart()}@${domain}>`);
      catchAll = OK(decoy.code);
    }

    session.quit();

    let verdict: SmtpResult["verdict"];
    if (catchAll === true) verdict = "catch_all";
    else if (realExists) verdict = "deliverable";
    else verdict = "undeliverable";

    return {
      verdict,
      host,
      code: rcpt.code,
      message: rcpt.message,
      catchAll,
      latencyMs: Date.now() - start,
    };
  } catch (err) {
    const msg = (err as Error).message || String(err);
    const timedOut = /timed out|timeout/i.test(msg);
    const refused = /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ECONNRESET/i.test(msg);
    return {
      ...base,
      verdict: timedOut ? "timeout" : refused ? "blocked" : "unknown",
      message: msg,
      latencyMs: Date.now() - start,
    };
  } finally {
    session?.quit();
  }
}

/**
 * Verifies a mailbox by walking the domain's MX hosts in priority order and
 * performing a real SMTP RCPT TO handshake (no message is ever sent).
 *
 * NOTE: outbound port 25 is blocked on most cloud providers (AWS, GCP, Azure,
 * many PaaS). When the handshake can't be completed the verdict is `blocked`
 * or `timeout` rather than a false negative.
 */
export async function checkSmtp(
  email: string,
  domain: string,
  mxRecords: readonly MxRecord[],
  options: SmtpOptions = {},
): Promise<SmtpResult> {
  if (options.enabled === false || options.enabled === undefined) {
    return { verdict: "skipped", host: null, code: null, message: null, catchAll: null, latencyMs: 0 };
  }

  const opts = {
    from: options.from ?? `verify@${options.heloHost ?? "verifier.local"}`,
    heloHost: options.heloHost ?? "verifier.local",
    port: options.port ?? 25,
    timeoutMs: options.timeoutMs ?? 5000,
    detectCatchAll: options.detectCatchAll ?? true,
    maxHosts: options.maxHosts ?? 2,
  };

  const hosts = mxRecords.map((r) => r.exchange).filter(Boolean).slice(0, opts.maxHosts);
  if (hosts.length === 0) {
    return { verdict: "unknown", host: null, code: null, message: "no MX hosts to probe", catchAll: null, latencyMs: 0 };
  }

  let last: SmtpResult | null = null;
  for (const host of hosts) {
    const result = await probeHost(host, email, domain, opts);
    // A conclusive verdict from any host wins immediately.
    if (["deliverable", "undeliverable", "catch_all", "greylisted"].includes(result.verdict)) {
      return result;
    }
    last = result;
  }
  return last as SmtpResult;
}
