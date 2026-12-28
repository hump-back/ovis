import { readBoundedBytes } from "../protocol/bounded-bytes.ts";
import { isMachinePath, machinePath, wsEventsPath as socketPath } from "../protocol/machines.ts";
import { SDK_CLIENT_HEADER } from "../protocol/delegation.ts";
import type { SessionSnapshot } from "../protocol/protocol.ts";
import { SDK_CALLS, type SdkCall, type SdkCallName } from "./calls.ts";
import { OvisError, assertKnownKeys, fromHttpError, toOvisError } from "./errors.ts";
import { connectionBarred, failedWith, NO_NETWORK, NO_NETWORK_HINT } from "./no-network.ts";
import { RESTART_WAIT_MS, RestartWait, type GaveUp, type Tried } from "./restart.ts";

/** Bivariant event handler compatible with DOM WebSocket, Bun WebSocket, and custom test fakes. */
type BivariantHandler<E> = { handle(event: E): void }["handle"];

export interface OvisSocketMessageEvent {
  readonly data: unknown;
}

export interface OvisSocketCloseEvent {
  readonly code?: number;
  readonly reason?: string;
}

/** Minimal WebSocket surface required by the portable SDK (compatible with DOM and Bun WebSocket). */
export interface OvisWebSocketLike {
  readonly CONNECTING: 0;
  readonly OPEN: 1;
  readonly CLOSING: 2;
  readonly CLOSED: 3;
  readonly readyState: number;
  readonly bufferedAmount?: number;
  onopen: BivariantHandler<unknown> | null;
  onmessage: BivariantHandler<OvisSocketMessageEvent> | null;
  onclose: BivariantHandler<OvisSocketCloseEvent> | null;
  onerror: BivariantHandler<unknown> | null;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

/** Minimal EventSource surface for optional SSE consumers. */
export interface OvisEventSourceLike {
  readonly readyState: number;
  onopen: BivariantHandler<unknown> | null;
  onmessage: BivariantHandler<OvisSocketMessageEvent> | null;
  onerror: BivariantHandler<unknown> | null;
  close(): void;
}

/** Pluggable transport abstraction for Ovis HTTP, WebSocket, and optional SSE endpoints. */
export interface OvisTransport {
  readonly baseUrl?: string;
  /** How its calls wait for an Ovis that restarts. Without it, a call that lost its Ovis fails at once. */
  readonly restart?: RestartWait;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  openSocket(path: string): OvisWebSocketLike;
  openEventSource?(path: string): OvisEventSourceLike;
}

export type OvisWebSocketConstructor = new (url: string, options?: unknown) => OvisWebSocketLike;
export type OvisEventSourceConstructor = new (url: string) => OvisEventSourceLike;

/**
 * How a program names itself to the host it drives: the host's remote action log (docs/remote-audit.md) records the
 * name, and the tool it was running when there is one. A name is 1-64 letters, digits and `._:/@+-`; a program with any
 * other name, or none, is sent as `sdk`. It changes no permission.
 */
export interface OvisCaller {
  readonly name: string;
  readonly tool?: string | undefined;
}

export interface HttpTransportOptions {
  readonly url: string;
  /** sent with each request and socket as `x-ovis-client` (and `x-ovis-tool`); a function is asked at each request */
  readonly client?: string | OvisCaller | (() => OvisCaller | undefined) | undefined;
  readonly token?: string | undefined;
  readonly deviceToken?: string | undefined;
  readonly origin?: string | undefined;
  readonly allowInsecureTransport?: boolean | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly WebSocketImpl?: OvisWebSocketConstructor | undefined;
  readonly EventSourceImpl?: OvisEventSourceConstructor | undefined;
  /**
   * How long a call that lost its Ovis waits for it to come back at the same address, in milliseconds: a read, or a
   * write whose key the host takes once. 30 000 without it. 0 fails at once.
   */
  readonly restartWaitMs?: number | undefined;
  /** Told once when calls begin to wait for a lost Ovis. */
  readonly onRestartWait?: ((wait: { readonly url: string; readonly waitMs: number }) => void) | undefined;
}

const HTTP_TRANSPORT_OPTION_KEYS = [
  "url",
  "client",
  "token",
  "deviceToken",
  "origin",
  "allowInsecureTransport",
  "fetchImpl",
  "WebSocketImpl",
  "EventSourceImpl",
  "restartWaitMs",
  "onRestartWait",
] as const;

const MACHINE_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_ERROR_BODY_BYTES = 64 * 1024;

/** Validates that a machine identifier is a single canonical non-dot path segment. */
export function assertValidMachineId(machineId: string): string {
  if (
    typeof machineId !== "string" ||
    machineId.length === 0 ||
    machineId === "." ||
    machineId === ".." ||
    !MACHINE_ID_RE.test(machineId)
  ) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_machine_id",
      message: "Machine id must be a single canonical path segment (1-128 ASCII letters, digits, '.', '_', '-', and not '.' or '..').",
    });
  }
  return machineId;
}

/** An omitted id or `local` is this host; an explicit empty id is invalid, never silently local. */
function normalizeOptionalMachineId(machineId?: string): string | undefined {
  if (machineId === undefined || machineId === "local") return undefined;
  return assertValidMachineId(machineId);
}

/** Returns true iff `hostname` is an explicit loopback host (`127.0.0.1`, `localhost`, or `::1`). */
export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

function assertTransportSecurity(target: URL, allowInsecureTransport: boolean): void {
  const isPlaintext = target.protocol === "http:" || target.protocol === "ws:";
  if (isPlaintext && !isLoopbackHostname(target.hostname) && !allowInsecureTransport) {
    throw new OvisError({
      kind: "usage",
      code: "insecure_transport",
      message: "Refusing plaintext HTTP/WS transport for a non-loopback host. Use https:// or set allowInsecureTransport: true.",
    });
  }
}

function resolveBaseUrl(rawUrl: string, allowInsecureTransport: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (cause) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_url",
      message: "Invalid Ovis host URL.",
      hint: "Provide an http:// or https:// URL such as http://127.0.0.1:7317.",
      cause,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new OvisError({
      kind: "usage",
      code: "invalid_url",
      message: `Unsupported URL protocol "${parsed.protocol}": expected http: or https:.`,
    });
  }
  assertTransportSecurity(parsed, allowInsecureTransport);
  return parsed;
}

function toWebSocketUrl(url: URL): URL {
  const ws = new URL(url.toString());
  ws.protocol = ws.protocol === "https:" ? "wss:" : "ws:";
  return ws;
}

/**
 * Creates a portable HTTP/WebSocket transport targeting an Ovis host.
 * Attaches `Authorization: Bearer <token>` or `Authorization: Device <deviceToken>`,
 * `Origin`, and `X-Herdr-Machine: 1` for `/api/machines` paths only when the resolved URL
 * matches the configured base origin. To a request with `credentials: "omit"`
 * it adds no `Authorization`; one the caller put there itself stays.
 */
export function createHttpTransport(options: HttpTransportOptions): OvisTransport {
  assertKnownKeys(options as unknown as Record<string, unknown>, HTTP_TRANSPORT_OPTION_KEYS, "createHttpTransport");
  if (options.token !== undefined && options.deviceToken !== undefined) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_auth",
      message: "Specify at most one of token or deviceToken.",
    });
  }

  const restartWaitMs = options.restartWaitMs ?? RESTART_WAIT_MS;
  if (!Number.isFinite(restartWaitMs) || restartWaitMs < 0) {
    throw new OvisError({ kind: "usage", code: "invalid_options", message: "restartWaitMs must be 0 or a number of milliseconds." });
  }

  const allowInsecure = options.allowInsecureTransport === true;
  const base = resolveBaseUrl(options.url, allowInsecure);
  const origin = options.origin ?? base.origin;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const authHeader = options.token !== undefined
    ? `Bearer ${options.token}`
    : options.deviceToken !== undefined
      ? `Device ${options.deviceToken}`
      : undefined;
  const callerHeaders = (): Record<string, string> => {
    const caller = typeof options.client === "function" ? options.client() : typeof options.client === "string" ? { name: options.client } : options.client;
    // the host keeps only plain names, and a header refuses anything outside ASCII: neither may fail the request
    const plain = (label: string | undefined): label is string => label !== undefined && /^[A-Za-z0-9._:/@+-]{1,64}$/.test(label);
    // one without a plain name still says that it is a client, never a window: a delegated pane's approvals, and a page
    // that a person holds, stay with that person
    return { [SDK_CLIENT_HEADER]: plain(caller?.name) ? caller.name : "sdk", ...(plain(caller?.tool) ? { "x-ovis-tool": caller.tool } : {}) };
  };

  const buildHeaders = (target: URL, sameOrigin: boolean, input?: RequestInit["headers"], anonymous = false): Headers => {
    const headers = new Headers(input);
    if (sameOrigin) for (const [name, value] of Object.entries(callerHeaders())) if (!headers.has(name)) headers.set(name, value);
    if (sameOrigin && !anonymous && authHeader !== undefined && !headers.has("authorization")) {
      headers.set("authorization", authHeader);
    }
    if (sameOrigin && !headers.has("origin")) {
      headers.set("origin", origin);
    }
    if (sameOrigin && isMachinePath(target.pathname) && !headers.has("x-herdr-machine")) {
      headers.set("x-herdr-machine", "1");
    }
    return headers;
  };

  const resolveTarget = (path: string): URL => {
    let target: URL;
    try {
      target = new URL(path, base);
    } catch (cause) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_url",
        message: "Invalid request target URL.",
        cause,
      });
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      throw new OvisError({
        kind: "usage",
        code: "invalid_url",
        message: `Unsupported URL protocol "${target.protocol}": expected http: or https:.`,
      });
    }
    assertTransportSecurity(target, allowInsecure);
    return target;
  };

  const openSocket = (path: string): OvisWebSocketLike => {
    const WsCtor = options.WebSocketImpl ?? (globalThis.WebSocket as unknown as OvisWebSocketConstructor | undefined);
    if (WsCtor === undefined) {
      throw new OvisError({
        kind: "unsupported",
        code: "websocket_unavailable",
        message: "No WebSocket implementation is available in this runtime.",
        hint: "Pass WebSocketImpl in createHttpTransport options.",
      });
    }
    const target = resolveTarget(path);
    const sameOrigin = target.origin === base.origin;
    const wsTarget = toWebSocketUrl(target);
    assertTransportSecurity(wsTarget, allowInsecure);
    const wsUrl = wsTarget.toString();
    const socketHeaders: Record<string, string> = {};
    if (sameOrigin) {
      socketHeaders["Origin"] = origin;
      if (authHeader !== undefined) socketHeaders["Authorization"] = authHeader;
      Object.assign(socketHeaders, callerHeaders());
    }
    // Browsers interpret the second WebSocket constructor argument as subprotocols, not headers.
    const isBrowserGlobal = options.WebSocketImpl === undefined && typeof globalThis === "object" && "window" in globalThis;
    if (isBrowserGlobal) return new WsCtor(wsUrl);
    return new WsCtor(wsUrl, { headers: socketHeaders });
  };

  const EventSourceCtor = options.EventSourceImpl
    ?? (typeof globalThis === "object" && "EventSource" in globalThis
      ? (globalThis as { EventSource?: OvisEventSourceConstructor }).EventSource
      : undefined);

  const transport: OvisTransport = {
    baseUrl: base.origin,
    restart: new RestartWait(restartWaitMs, now, () => options.onRestartWait?.({ url: base.origin, waitMs: restartWaitMs })),
    fetch(path: string, init?: RequestInit): Promise<Response> {
      const target = resolveTarget(path);
      const sameOrigin = target.origin === base.origin;
      const headers = buildHeaders(target, sameOrigin, init?.headers, init?.credentials === "omit");
      // judged on what is actually sent: a configured token, one the caller put in the request, or a cookie, and a
      // browser sends its own cookies on any same-origin request unless told to omit them
      const isCredentialed = headers.has("authorization") || headers.has("cookie") || init?.credentials === "include"
        || (sameOrigin && init?.credentials !== "omit");
      if (isCredentialed && !sameOrigin) {
        throw new OvisError({
          kind: "usage",
          code: "credential_cross_origin",
          message: "A request carrying credentials may only go to the configured Ovis host.",
        });
      }
      // an anonymous request off the configured host stays anonymous: no cookie the browser holds for that origin
      return fetchFn(target.toString(), {
        ...init,
        headers,
        ...(isCredentialed ? { redirect: "error" as const } : { credentials: "omit" as const }),
      });
    },
    openSocket,
    ...(EventSourceCtor !== undefined
      ? {
          openEventSource(path: string): OvisEventSourceLike {
            return new EventSourceCtor(resolveTarget(path).toString());
          },
        }
      : {}),
  };

  return transport;
}

/** Returns `/ws` for local or `/ws?machine_id=<id>` for a remote machine. */
export function wsEventsPath(machineId?: string): string {
  return socketPath(normalizeOptionalMachineId(machineId));
}

async function readBoundedErrorBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    try {
      await response.body?.cancel();
    } catch {
      // ignore cancellation failure
    }
    return null;
  }
  if (response.body === null) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }
  try {
    const bytes = await readBoundedBytes(response.body, MAX_ERROR_BODY_BYTES);
    return bytes === null ? null : JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

const aborted = (cause?: unknown) => new OvisError({ kind: "timeout", code: "aborted", message: "The request was aborted.", retryable: true, cause });

const now = () => performance.now();
const NO_WAIT = new RestartWait(0, now, () => {});
const BACK_PATH = "/api/health?scope=bridge";
const BACK_MS = 1_500;
/** What a proxy in front of Ovis (tailscale serve, nginx) answers while nothing listens behind it. */
const AWAY_STATUS: ReadonlySet<number> = new Set([502, 503, 504]);

/** Ovis writes a code into every refusal. A proxy in front of it does not. */
function fromOvis(body: unknown): boolean {
  const error = typeof body === "object" && body !== null ? (body as { error?: { code?: unknown } | null }).error : undefined;
  return typeof error?.code === "string";
}

const REFUSED: ReadonlySet<unknown> = new Set(["ECONNREFUSED", "ConnectionRefused"]);
/** The address refused the connection, so nothing took the request. */
const refusedConnection = (error: unknown): boolean => failedWith(error, REFUSED);

/** The error of a call whose shell may not open connections (no-network.ts). `forbidden`: no wait and no retry changes it. */
export const networkForbidden = (url: string | undefined, cause?: unknown): OvisError => new OvisError({
  kind: "forbidden", code: "network_forbidden", message: `Nothing was sent to Ovis at ${url ?? "its address"}: ${NO_NETWORK}.`, hint: NO_NETWORK_HINT, cause,
});

/** The command's own transport found no Ovis at the address, and sent it nothing (apps/cli/sdk-cmd.ts). Another program there is no Ovis that restarts. */
const awayAtAddress = (error: unknown): boolean =>
  error instanceof OvisError && error.code === "host_unverified" && error.details?.["answered"] !== true;

/** The bytes of an answer ended before they were all there: its reader failed on them and not on what they say. */
function cutOff(error: unknown): boolean {
  const cause = error instanceof OvisError ? error.cause : error;
  return cause !== undefined && !(cause instanceof SyntaxError) && !(cause instanceof OvisError);
}

const LOOK_FIRST = "Look first. Send it again only when it did not happen.";
const SAME_AGAIN = "Once Ovis answers, send exactly the same call again: the host takes it once.";

/** The error of a call that got no answer, in words that say what may have happened. Its kind and code stay the lost request's own. */
function lostCall({ error, sent, waited }: GaveUp, call: SdkCall, name: string, url: string | undefined, waitMs: number): OvisError {
  const lost = toOvisError(error);
  const ovis = `Ovis at ${url ?? "its address"}`;
  const seconds = Math.round(waitMs / 1000);
  const { kind, code, details, upstream } = lost;
  const same = { kind, code, details, upstream, ownWords: true, cause: error };
  if (call.repeat === "read") {
    const nothing = lost.code === "host_unverified" ? lost.message : `${ovis} did not answer.`;
    return new OvisError({ ...same, retryable: lost.retryable,
      message: waited ? `${nothing} It was asked again for ${seconds} s.` : nothing,
      hint: lost.hint ?? "A read changes nothing. `ovis status` says whether Ovis runs." });
  }
  if (!sent) {
    return new OvisError({ ...same, retryable: lost.retryable,
      message: `${name} was not sent: ${ovis} did not answer${waited ? ` for ${seconds} s` : ""}.`,
      hint: "Nothing happened. Send it again once Ovis answers: a read, such as machines.list, waits for it." });
  }
  const unknown = `The outcome of ${name} is not known: ${ovis} went away before it answered`;
  return new OvisError({ ...same, retryable: false,
    message: call.repeat === "keyed"
      ? `${unknown}${waited ? `, and gave no answer within ${seconds} s` : ""}. ${call.look}`
      : `${unknown}. It was not sent again, as it could happen twice. ${call.look}`,
    hint: call.repeat === "keyed" ? SAME_AGAIN : LOOK_FIRST });
}

const unnamed = (method: string): SdkCall => ({ repeat: method === "GET" ? "read" : "never", look: "Read what it changes." });

/** Sends a request and reads its answer, through a restart of Ovis where `call` allows it (restart.ts). */
export async function transportRead<T>(
  transport: OvisTransport,
  path: string,
  init: RequestInit | undefined,
  readAnswer: (response: Response) => Promise<T> | T,
  name?: SdkCallName,
): Promise<T> {
  const signal = init?.signal ?? undefined;
  const method = init?.method?.toUpperCase() ?? "GET";
  const call = name === undefined ? unnamed(method) : SDK_CALLS[name];

  const send = async (): Promise<Tried<() => T>> => {
    let response: Response;
    try {
      response = await transport.fetch(path, init);
    } catch (cause) {
      if (cause instanceof OvisError) {
        if (awayAtAddress(cause)) return { lost: { error: cause, unsent: true } };
        throw cause;
      }
      if (signal?.aborted) throw aborted(cause);
      if (connectionBarred(cause)) throw networkForbidden(transport.baseUrl, cause);
      return {
        lost: {
          error: new OvisError({
            kind: "unreachable", code: "network_error", message: "Failed to reach the Ovis host.", retryable: true, upstream: true, cause,
          }),
          unsent: refusedConnection(cause),
        },
      };
    }
    if (!response.ok) {
      const body = await readBoundedErrorBody(response);
      const error = fromHttpError(response.status, body);
      if (AWAY_STATUS.has(response.status) && !fromOvis(body)) return { lost: { error, unsent: false } };
      return { answer: () => { throw error; } };
    }
    try {
      const value = await readAnswer(response);
      return { answer: () => value };
    } catch (error) {
      if (!signal?.aborted && cutOff(error)) return { lost: { error, unsent: false } };
      return { answer: () => { throw error; } };
    }
  };
  const back = async (): Promise<boolean> => {
    const limit = AbortSignal.timeout(BACK_MS);
    try {
      // without the credential: an Ovis tells anyone that it is one, and another program may have taken the port meanwhile
      const response = await transport.fetch(BACK_PATH, { method: "GET", cache: "no-store", credentials: "omit", redirect: "error", signal: signal ? AbortSignal.any([signal, limit]) : limit });
      if (!response.ok) {
        await response.body?.cancel();
        return false;
      }
      const health = await response.json() as { ok?: unknown; bridge_protocol?: unknown } | null;
      if (health?.ok === true && Number.isInteger(health.bridge_protocol)) return true;
    } catch (error) {
      if (error instanceof OvisError && !awayAtAddress(error)) throw error;
      if (!(error instanceof SyntaxError)) return false;
    }
    throw new Error("Another program answers at the address.");
  };
  const pause = (ms: number) => new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
    if (signal?.aborted) done();
  });

  const wait = transport.restart ?? NO_WAIT;
  const ended = await wait.through({ repeat: call.repeat !== "never", send, back, pause, stopped: () => signal?.aborted === true });
  if ("answer" in ended) return ended.answer();
  if (signal?.aborted) throw aborted(ended.gaveUp.error);
  throw lostCall(ended.gaveUp, call, name ?? "The change", transport.baseUrl, wait.waitMs);
}

/** Executes an HTTP request through `transport`, normalizing network, abort, and HTTP errors into `OvisError`. */
export function transportFetch(transport: OvisTransport, path: string, init?: RequestInit): Promise<Response> {
  return transportRead(transport, path, init, (response) => response);
}

/** Fetches and parses a JSON response from `transport`. */
export function requestJson<T>(transport: OvisTransport, path: string, init?: RequestInit, name?: SdkCallName): Promise<T> {
  return transportRead(transport, path, init, async (response) => {
    if (response.status === 204) return undefined as T;
    try {
      return (await response.json()) as T;
    } catch (cause) {
      throw new OvisError({
        kind: "protocol",
        code: "invalid_json",
        message: "Ovis host returned an invalid JSON response.",
        upstream: true,
        cause,
      });
    }
  }, name);
}

/** Sends a JSON request body (POST/PUT/DELETE/PATCH) and parses the JSON response. */
export function sendJson<T>(
  transport: OvisTransport,
  method: "POST" | "PUT" | "DELETE" | "PATCH",
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  name?: SdkCallName,
): Promise<T> {
  const init: RequestInit = {
    method,
    ...(body !== undefined
      ? {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
    ...(signal !== undefined ? { signal } : {}),
  };
  return requestJson<T>(transport, path, init, name);
}

export async function readSnapshot(transport: OvisTransport, machineId = "local", options?: { passive?: boolean | undefined; signal?: AbortSignal | undefined }): Promise<SessionSnapshot> {
  const path = machinePath(assertValidMachineId(machineId), options?.passive === false ? "session" : "session/passive");
  const body = await requestJson<{ snapshot: SessionSnapshot }>(transport, path, { method: "GET", ...(options?.signal && { signal: options.signal }) });
  return body.snapshot;
}

export async function sendSessionChange<T>(transport: OvisTransport, name: SdkCallName, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new OvisError({ kind: "timeout", code: "aborted", message: "The request was aborted before submission." });
  try {
    return await sendJson<T>(transport, "POST", path, body, signal, name);
  } catch (error) {
    // a host failure (5xx, "internal") can come after the change already applied, so it is as unknown as a lost reply
    if (!(error instanceof OvisError) || !["unreachable", "timeout", "protocol", "internal"].includes(error.kind)) throw error;
    const { repeat, look } = SDK_CALLS[name];
    const lost = { kind: "outcome_unknown" as const, code: error.code, cause: error };
    if (error.code !== "aborted" && error.ownWords) throw new OvisError({ ...lost, message: error.message, hint: error.hint });
    const why = error.code === "aborted" ? "the call was stopped before Ovis answered" : "Ovis answered with a failure";
    throw new OvisError({ ...lost,
      message: repeat === "read" ? `${name} got no result: ${why}.` : `The outcome of ${name} is not known: ${why}. ${look}`,
      hint: repeat === "read" ? undefined : repeat === "keyed" ? SAME_AGAIN : LOOK_FIRST });
  }
}
