// Transport-independent MCP core: JSON-RPC 2.0 dispatch for the one agentsurf tool.
//
// Transports (stdio, Streamable HTTP) parse bytes into JSON values and hand them to
// `McpCore.handle`, together with a `CallContext` that says who is calling and how tool-level
// session names map to runtime session ids. The core never touches sockets or streams.

import { randomBytes } from 'node:crypto';
import { AwError } from '../types.ts';
import type { RunOptions, RunResult, Runtime, ToolSpec } from '../types.ts';
import { VERSION } from '../version.ts';
import { CACHE, Meta, MODERN_PROTOCOL_VERSIONS, isModern, readEnvelope } from './modern.ts';
import type { Envelope } from './modern.ts';
import type { Answer, AskPerson, AskingRunOptions, Question } from '../guard/ask.ts';
import { ASK_MS, LATE_MS, canAsk, form, readAnswer } from './questions.ts';

// ───────────────────────────── protocol constants ─────────────────────────────

/**
 * Versions that begin with an `initialize` handshake, newest first. The first entry is what we answer when a client asks
 * for something unknown. The versions without a handshake are in modern.ts; both are served side by side, per request.
 */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export function negotiateVersion(requested: unknown): string {
  return typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
}

export const RpcCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
} as const;

export type JsonRpcId = string | number;
export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}
export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: JsonRpcId | null; result: unknown }
  | { jsonrpc: '2.0'; id: JsonRpcId | null; error: JsonRpcError };

export function rpcError(id: JsonRpcId | null, code: number, message: string, data?: unknown): JsonRpcResponse {
  const error: JsonRpcError = data === undefined ? { code, message } : { code, message, data };
  return { jsonrpc: '2.0', id, error };
}

// ───────────────────────────── errors surfaced to agents ─────────────────────────────

/** An error raised by a server layer (limits, shutdown, cancellation) that is safe to show. */
export class ServerError extends Error {
  code: string;
  status: number;
  hint?: string;
  retryAfterSec?: number;
  constructor(code: string, status: number, message: string, hint?: string, retryAfterSec?: number) {
    super(message);
    this.name = 'ServerError';
    this.code = code;
    this.status = status;
    this.hint = hint;
    this.retryAfterSec = retryAfterSec;
  }
}

/** Turn an abort reason into an error an agent can read. */
export function abortError(reason: unknown): Error {
  if (reason instanceof AwError || reason instanceof ServerError) return reason;
  if (reason instanceof Error && reason.name === 'TimeoutError') return new AwError('timeout', 'the call timed out');
  return new ServerError('cancelled', 499, 'the call was cancelled');
}

/** Text an agent sees for a failed call. Unknown errors are not echoed (they may hold internals). */
export function errorText(e: unknown): string {
  if (e instanceof AwError || e instanceof ServerError) {
    return `error (${e.code}): ${e.message}${e.hint ? `\nhint: ${e.hint}` : ''}`;
  }
  return 'error (internal): the server failed while running this program; try again';
}

// ───────────────────────────── tool arguments ─────────────────────────────

export interface ToolArgs {
  run: string;
  session: string;
  budget?: number;
  fork?: string;
}

export type ParsedArgs = { ok: true; args: ToolArgs } | { ok: false; message: string };

const DEFAULT_SESSION = 'default';
const MAX_PROGRAM_CHARS = 100_000;
const MAX_BUDGET = 1_000_000;
const NAME_RE = /^[A-Za-z0-9._:@+~-]{1,128}$/;
const KNOWN_ARGS = new Set(['run', 'session', 'budget', 'fork']);
/** names a busy-session copy can take (`<session>-2` … `<session>-99`) */
const COPY_NAME_RE = /-[1-9]\d?$/;
const MAX_NAMED = 10_000;
const RUN_ALIASES = ['program', 'code', 'script', 'command', 'commands', 'input', 'query', 'steps', 'url'];

/** `name` or `scope/name` (scope = another MCP session's scope, or `rest`). */
function isForkRef(s: string): boolean {
  const i = s.indexOf('/');
  if (i < 0) return NAME_RE.test(s);
  return NAME_RE.test(s.slice(0, i)) && NAME_RE.test(s.slice(i + 1));
}

const show = (v: unknown) => (typeof v === 'string' ? JSON.stringify(v.length > 40 ? v.slice(0, 40) + '…' : v) : typeof v === 'object' ? (v === null ? 'null' : Array.isArray(v) ? 'an array' : 'an object') : String(v));

const allowedCache = new WeakMap<ToolSpec, Set<string>>();
function allowedArgs(spec?: ToolSpec): Set<string> {
  if (!spec) return KNOWN_ARGS;
  let s = allowedCache.get(spec);
  if (!s) {
    s = new Set(KNOWN_ARGS);
    const declared = spec.inputSchema?.properties;
    if (declared && typeof declared === 'object') for (const k of Object.keys(declared)) s.add(k);
    allowedCache.set(spec, s);
  }
  return s;
}

/**
 * Validate the tool's arguments. Messages are written for the model that sent them: they say
 * what was wrong and what a correct call looks like.
 */
export function parseToolArgs(input: unknown, spec?: ToolSpec): ParsedArgs {
  if (input === undefined || input === null) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: `arguments must be an object like {"run": "open https://example.com"}, got ${show(input)}` };
  }
  const a = input as Record<string, unknown>;
  const allowed = allowedArgs(spec);
  const unknown: string[] = [];
  for (const k in a) if (!allowed.has(k)) unknown.push(k);

  if (a.run === undefined) {
    const alias = unknown.find((k) => RUN_ALIASES.includes(k.toLowerCase()));
    if (alias) return { ok: false, message: `put the program in "run", not "${alias}": {"run": ${show(a[alias])}}` };
    return { ok: false, message: 'missing "run": pass the program text, e.g. {"run": "open https://example.com"}' };
  }
  if (unknown.length) {
    return { ok: false, message: `unknown argument${unknown.length > 1 ? 's' : ''} ${unknown.map((k) => `"${k}"`).join(', ')}; allowed: ${[...allowed].map((k) => `"${k}"`).join(', ')}` };
  }
  if (typeof a.run !== 'string') return { ok: false, message: `"run" must be a string holding the program, got ${show(a.run)}` };
  if (!a.run.trim()) return { ok: false, message: '"run" is empty: pass at least one step, e.g. "open https://example.com"' };
  if (a.run.length > MAX_PROGRAM_CHARS) return { ok: false, message: `"run" is ${a.run.length} characters; the limit is ${MAX_PROGRAM_CHARS}. Split it into several calls` };

  let session = DEFAULT_SESSION;
  if (a.session !== undefined && a.session !== null && a.session !== '') {
    if (typeof a.session !== 'string') return { ok: false, message: `"session" must be a string name, got ${show(a.session)}` };
    if (!NAME_RE.test(a.session)) return { ok: false, message: `"session" ${show(a.session)} is not a valid name: use 1-128 of A-Z a-z 0-9 . _ : @ + ~ - (no slashes)` };
    session = a.session;
  }

  let budget: number | undefined;
  if (a.budget !== undefined && a.budget !== null) {
    let b = a.budget;
    if (typeof b === 'string' && /^\s*\d+\s*$/.test(b)) b = Number(b);
    if (typeof b !== 'number' || !Number.isInteger(b)) return { ok: false, message: `"budget" must be an integer number of tokens, got ${show(a.budget)}` };
    if (b < 1 || b > MAX_BUDGET) return { ok: false, message: `"budget" must be between 1 and ${MAX_BUDGET}, got ${b}` };
    budget = b;
  }

  let fork: string | undefined;
  if (a.fork !== undefined && a.fork !== null && a.fork !== '') {
    if (typeof a.fork !== 'string') return { ok: false, message: `"fork" must be the name of an existing session, got ${show(a.fork)}` };
    if (!isForkRef(a.fork)) return { ok: false, message: `"fork" ${show(a.fork)} is not a valid session name` };
    if (a.fork === session) return { ok: false, message: `"fork" names the session itself (${show(session)}); pick a new "session" name to fork into` };
    fork = a.fork;
  }
  return { ok: true, args: { run: a.run, session, budget, fork } };
}

// ───────────────────────────── tool results ─────────────────────────────

export type ContentItem = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export interface CallToolResult {
  content: ContentItem[];
  isError?: boolean;
}

export function toCallResult(r: RunResult): CallToolResult {
  const content: ContentItem[] = [{ type: 'text', text: typeof r.text === 'string' ? r.text : String(r.text ?? '') }];
  if (Array.isArray(r.images)) for (const im of r.images) if (im && typeof im.data === 'string') content.push({ type: 'image', data: im.data, mimeType: im.mime || 'image/png' });
  return r.ok ? { content } : { content, isError: true };
}

function errorResult(e: unknown): CallToolResult {
  return { content: [{ type: 'text', text: errorText(e) }], isError: true };
}

// ───────────────────────────── the core ─────────────────────────────

export type RunFn = (session: string, program: string, opts: RunOptions) => Promise<RunResult>;

export interface CallContext {
  /** connection key; scopes request ids for notifications/cancelled */
  conn?: string;
  tenant?: string;
  /** maps the tool's `session` argument to a runtime session id */
  sessionId(name: string): string;
  /** maps the tool's `fork` argument (`name` or `scope/name`) to a runtime session id */
  forkId(ref: string): string;
  /** aborts every tool call of this request (timeout, disconnect, shutdown) */
  signal?: AbortSignal;
  /** replaces runtime.run (limits, metrics); must return the runtime's own promise */
  run?: RunFn;
  /**
   * A full session name for a bare one, where the transport has nothing else to tell two clients apart by (HTTP since
   * 2026-07-28, which has no protocol sessions). undefined: the name is already one. The agent is told and passes it on.
   */
  mint?(name: string): string | undefined;
  /** the way back to a client with a handshake that takes requests of ours (stdio); absent: it is never asked anything */
  peer?: Peer;
  /** false: the client's next request may reach another process, so a run cannot wait here for an answer (a cluster) */
  holds?: boolean;
}

export interface Peer {
  send(message: unknown): void;
  /** set at the handshake: this client shows questions to a person */
  canAsk?: boolean;
}

/** One tools/call while its run lasts, across the requests a question splits it into. */
interface Talk {
  ac: AbortController;
  /** who called, and with what: only the same call may go on */
  of: string;
  done: Promise<CallToolResult | undefined>;
  ask?: AskPerson;
  /** the question the run is waiting on (2026-07-28) */
  open?: { token: string; form: Record<string, unknown>; end(a: Answer): void };
  /** every requestState given out for it */
  tokens: string[];
  /** tells the attached request that a question is open */
  wake?(): void;
}

const ASK_KEY = 'approval';
const identity = (a: ToolArgs, ctx: CallContext) => JSON.stringify([ctx.tenant ?? '', a.run, a.session, a.budget ?? null, a.fork ?? null]);

export interface McpOptions {
  /** how long a person has to answer a question (default 5 minutes) */
  askTimeoutMs?: number;
  serverName?: string;
  serverVersion?: string;
  instructions?: string;
  /** diagnostics; never stdout */
  log?: (line: string) => void;
}

/** Answer a value received from a transport: a message, a batch, or garbage. */
export class McpCore {
  readonly runtime: Runtime;
  #opts: McpOptions;
  #spec: ToolSpec | undefined;
  #inflight = new Map<string, AbortController>();
  /** runtime session id -> tool calls running on it now */
  #busy = new Map<string, number>();
  /**
   * runtime session ids of the form `name-N` that the agent called by name: a busy-session copy (which replaces its
   * target) never takes one of these, or it would wipe the agent's work there. Oldest dropped past MAX_NAMED.
   */
  #named = new Set<string>();
  /** requestState -> the call it goes on with */
  #talks = new Map<string, Talk>();
  /** ends every open question as nobody's */
  #questions = new Set<() => void>();
  /** connection + our request id -> what to do with the client's response */
  #sent = new Map<string, (m: Record<string, unknown>) => void>();
  #asked = 0;
  #hungUp = false;

  constructor(runtime: Runtime, opts: McpOptions = {}) {
    this.runtime = runtime;
    this.#opts = opts;
  }

  tool(): ToolSpec {
    return (this.#spec ??= this.runtime.tool());
  }

  /** Number of tools/call requests in a payload (used by transports for admission). */
  static countCalls(payload: unknown): number {
    const one = (m: unknown) => (m && typeof m === 'object' && (m as { method?: unknown }).method === 'tools/call' && 'id' in m ? 1 : 0);
    return Array.isArray(payload) ? payload.reduce((n: number, m) => n + one(m), 0) : one(payload);
  }

  async handleText(text: string, ctx: CallContext): Promise<string | undefined> {
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return JSON.stringify(rpcError(null, RpcCode.ParseError, 'Parse error: body is not valid JSON'));
    }
    const out = await this.handle(payload, ctx);
    return out === undefined ? undefined : JSON.stringify(out);
  }

  async handle(payload: unknown, ctx: CallContext): Promise<JsonRpcResponse | JsonRpcResponse[] | undefined> {
    if (!Array.isArray(payload)) return this.handleMessage(payload, ctx);
    if (payload.length === 0) return rpcError(null, RpcCode.InvalidRequest, 'Invalid Request: empty batch');
    if (payload.some(isModern)) return rpcError(null, RpcCode.InvalidRequest, 'Invalid Request: this protocol version has no batches; send one message at a time');
    const outs = await Promise.all(payload.map((m) => this.handleMessage(m, ctx)));
    const answered = outs.filter((o): o is JsonRpcResponse => o !== undefined);
    return answered.length ? answered : undefined;
  }

  async handleMessage(msg: unknown, ctx: CallContext): Promise<JsonRpcResponse | undefined> {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return rpcError(null, RpcCode.InvalidRequest, 'Invalid Request: expected a JSON-RPC object');
    }
    const m = msg as Record<string, unknown>;
    const hasId = 'id' in m;
    const id = m.id;
    const validId = typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
    const replyId: JsonRpcId | null = validId ? (id as JsonRpcId) : null;

    if (typeof m.method !== 'string') {
      // A response from the client (to a question of ours, or to nothing we know) or garbage. Responses get no reply.
      if (hasId && ('result' in m || 'error' in m)) {
        this.#sent.get(`${ctx.conn ?? ''}\u0000${id}`)?.(m);
        return undefined;
      }
      return rpcError(replyId, RpcCode.InvalidRequest, 'Invalid Request: missing "method"');
    }
    if (m.jsonrpc !== '2.0') {
      return hasId ? rpcError(replyId, RpcCode.InvalidRequest, 'Invalid Request: "jsonrpc" must be "2.0"') : undefined;
    }
    if (!hasId) {
      this.#notification(m.method, m.params, ctx);
      return undefined;
    }
    if (!validId) return rpcError(null, RpcCode.InvalidRequest, 'Invalid Request: "id" must be a string or a number');
    const params = m.params;
    if (params !== undefined && (params === null || typeof params !== 'object' || Array.isArray(params))) {
      return rpcError(replyId, RpcCode.InvalidParams, 'Invalid params: "params" must be an object');
    }
    try {
      if (isModern(m)) return await this.#modern(replyId as JsonRpcId, m.method, (params ?? {}) as Record<string, unknown>, ctx);
      return await this.#request(replyId as JsonRpcId, m.method, (params ?? {}) as Record<string, unknown>, ctx);
    } catch (e) {
      this.#log(`agentsurf mcp: ${m.method} failed: ${e instanceof Error ? e.stack || e.message : String(e)}`);
      return rpcError(replyId, RpcCode.InternalError, 'Internal error');
    }
  }

  #info(): { name: string; version: string } {
    return { name: this.#opts.serverName ?? 'agentsurf', version: this.#opts.serverVersion ?? VERSION };
  }

  /** A request of revision 2026-07-28: it carries its own version and capabilities, and nothing before it counts. */
  async #modern(id: JsonRpcId, method: string, params: Record<string, unknown>, ctx: CallContext): Promise<JsonRpcResponse | undefined> {
    const e = readEnvelope(params);
    if (!e.ok) return { jsonrpc: '2.0', id, error: e.error };
    const ok = (result: object, cache?: typeof CACHE): JsonRpcResponse => ({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...result, ...cache, _meta: { [Meta.serverInfo]: this.#info() } } });
    switch (method) {
      case 'server/discover':
        return ok({ supportedVersions: MODERN_PROTOCOL_VERSIONS, capabilities: { tools: {} }, ...(this.#opts.instructions ? { instructions: this.#opts.instructions } : {}) }, CACHE);
      case 'tools/list':
        return ok({ tools: [this.#listedTool()] }, CACHE);
      case 'tools/call': {
        const r = await this.#call(id, params, ctx, e.env);
        return r && 'result' in r ? ok(r.result as object) : r;
      }
      default:
        return rpcError(id, RpcCode.MethodNotFound, `Method not found: ${method}`);
    }
  }

  async #request(id: JsonRpcId, method: string, params: Record<string, unknown>, ctx: CallContext): Promise<JsonRpcResponse | undefined> {
    const ok = (result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result });
    switch (method) {
      case 'initialize': {
        const protocolVersion = negotiateVersion(params.protocolVersion);
        // questions came with 2025-06-18
        if (ctx.peer) ctx.peer.canAsk = protocolVersion >= '2025-06-18' && canAsk(params.capabilities);
        const result: Record<string, unknown> = {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: this.#info(),
        };
        if (this.#opts.instructions) result.instructions = this.#opts.instructions;
        return ok(result);
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: [this.#listedTool()] });
      case 'tools/call':
        return this.#call(id, params, ctx);
      // Harmless empty answers for clients that probe these without checking capabilities.
      case 'resources/list':
        return ok({ resources: [] });
      case 'resources/templates/list':
        return ok({ resourceTemplates: [] });
      case 'prompts/list':
        return ok({ prompts: [] });
      case 'logging/setLevel':
        return ok({});
      default:
        return rpcError(id, RpcCode.MethodNotFound, `Method not found: ${method}`);
    }
  }

  #listedTool(): Record<string, unknown> {
    const t = this.tool();
    return { name: t.name, description: t.description, inputSchema: t.inputSchema };
  }

  async #call(id: JsonRpcId, params: Record<string, unknown>, ctx: CallContext, env?: Envelope): Promise<JsonRpcResponse | undefined> {
    const spec = this.tool();
    if (typeof params.name !== 'string') return rpcError(id, RpcCode.InvalidParams, `Invalid params: "name" is required (the tool is "${spec.name}")`);
    if (params.name !== spec.name) return rpcError(id, RpcCode.InvalidParams, `Unknown tool: "${params.name}". This server has one tool, "${spec.name}"`);
    const parsed = parseToolArgs(params.arguments, spec);
    // Argument errors are tool errors, not protocol errors, so the model sees them and can fix the call.
    if (!parsed.ok) return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `error (bad_request): ${parsed.message}` }], isError: true } };
    if (env && params.requestState !== undefined) return this.#resume(id, params, parsed.args, ctx);
    const talk: Talk = { ac: new AbortController(), of: identity(parsed.args, ctx), tokens: [], done: Promise.resolve(undefined) };
    const signal = talk.ac.signal;
    const peer = ctx.peer;
    if (env) {
      if (ctx.holds !== false && canAsk(env.capabilities)) talk.ask = (q) => this.#open(signal, (end) => this.#hold(talk, q, end));
    } else if (peer?.canAsk) talk.ask = (q) => this.#open(signal, (end) => this.#send(peer, ctx.conn, q, end));
    talk.done = this.#run(talk, parsed.args, ctx);
    return this.#follow(talk, id, ctx);
  }

  /** The run behind a call: it may outlast the request that started it, while a person is deciding. */
  async #run(talk: Talk, args: ToolArgs, ctx: CallContext): Promise<CallToolResult | undefined> {
    const { run, budget, fork } = args;
    let session = args.session;
    // A call for a session that another call is still using (the model sent them in parallel): queueing it would let it
    // replace the page under the first one, so it runs in a copy of the session under a free name, and says so.
    let moved: string | undefined;
    const minted = ctx.mint?.(session);
    if (minted !== undefined) session = minted;
    let sid = ctx.sessionId(session);
    if (COPY_NAME_RE.test(session) && !this.#named.has(sid)) {
      if (this.#named.size >= MAX_NAMED) this.#named.delete(this.#named.values().next().value!);
      this.#named.add(sid);
    }
    if (fork === undefined && (this.#busy.get(sid) ?? 0) > 0) {
      for (let i = 2; i < 100; i++) {
        const name = `${session.slice(0, 120)}-${i}`;
        const cand = ctx.sessionId(name);
        if ((this.#busy.get(cand) ?? 0) > 0 || this.#named.has(cand)) continue;
        moved = sid;
        session = name;
        sid = ctx.sessionId(name);
        break;
      }
    }
    this.#busy.set(sid, (this.#busy.get(sid) ?? 0) + 1);

    const signal = talk.ac.signal;
    try {
      const opts: AskingRunOptions = { signal, interactive: true };
      if (budget !== undefined) opts.budget = budget;
      if (ctx.tenant !== undefined) opts.tenant = ctx.tenant;
      if (fork !== undefined) opts.fork = ctx.forkId(fork);
      if (moved !== undefined) {
        opts.fork = moved;
        opts.refork = true;
      }
      if (talk.ask) opts.ask = talk.ask;
      const runFn: RunFn = ctx.run ?? ((s, p, o) => this.runtime.run(s, p, o));
      const result = await raceAbort(() => runFn(sid, run, opts), signal);
      if (moved !== undefined) {
        const note = `note: session '${args.session}' was busy with another call, so this ran in a copy of it, session='${session}' (pass it to continue there). Parallel calls need different session names`;
        return toCallResult({ ...result, text: `${note}\n${result.text}` });
      }
      if (minted !== undefined) return toCallResult({ ...result, text: `session='${session}' (new; pass it in every call to continue here)\n${result.text}` });
      return toCallResult(result);
    } catch (e) {
      // cancelled requests get no response
      if (signal.reason instanceof ServerError && signal.reason.code === 'cancelled_by_client') return undefined;
      if (!(e instanceof AwError || e instanceof ServerError)) this.#log(`agentsurf mcp: run failed: ${e instanceof Error ? e.stack || e.message : String(e)}`);
      return errorResult(e);
    } finally {
      const left = (this.#busy.get(sid) ?? 1) - 1;
      if (left > 0) this.#busy.set(sid, left);
      else this.#busy.delete(sid);
      if (talk.tokens.length) setTimeout(() => talk.tokens.forEach((t) => this.#talks.delete(t)), LATE_MS).unref();
    }
  }

  /** Wait on behalf of one request until the run ends or stops for a question. While attached, the request's end is the run's. */
  async #follow(talk: Talk, id: JsonRpcId, ctx: CallContext): Promise<JsonRpcResponse | undefined> {
    const key = `${ctx.conn ?? ''}\u0000${typeof id}:${id}`;
    const outer = ctx.signal;
    const onOuter = () => talk.ac.abort(outer?.reason);
    if (outer?.aborted) onOuter();
    else outer?.addEventListener('abort', onOuter, { once: true });
    this.#inflight.set(key, talk.ac);
    try {
      const asked = new Promise<void>((resolve) => {
        talk.wake = resolve;
        if (talk.open) resolve();
      });
      await Promise.race([talk.done, asked]);
      const q = talk.open;
      if (q) return { jsonrpc: '2.0', id, result: { resultType: 'input_required', inputRequests: { [ASK_KEY]: { method: 'elicitation/create', params: { mode: 'form', ...q.form } } }, requestState: q.token } };
      const result = await talk.done;
      return result && { jsonrpc: '2.0', id, result };
    } finally {
      outer?.removeEventListener('abort', onOuter);
      if (this.#inflight.get(key) === talk.ac) this.#inflight.delete(key);
    }
  }

  /**
   * The client repeats a call that stopped for a question, with the person's answer beside the arguments. The state it
   * brings is only a key to what is kept here; it opens nothing for another tenant or another call, and answers once.
   */
  #resume(id: JsonRpcId, params: Record<string, unknown>, args: ToolArgs, ctx: CallContext): Promise<JsonRpcResponse | undefined> | JsonRpcResponse {
    const state = params.requestState;
    const talk = typeof state === 'string' ? this.#talks.get(state) : undefined;
    if (!talk || talk.of !== identity(args, ctx)) {
      return rpcError(id, RpcCode.InvalidParams, 'Invalid params: no question is open for this requestState (it was asked too long ago, the server was restarted, or it belongs to another call). Look at the page to see where things stand before doing the step again');
    }
    const given = params.inputResponses;
    const answer = given && typeof given === 'object' ? (given as Record<string, unknown>)[ASK_KEY] : undefined;
    // without an answer the same question is given again; an answer to an earlier question changes nothing
    const open = talk.open;
    if (answer !== undefined && open && open.token === state) open.end(readAnswer(answer));
    return this.#follow(talk, id, ctx);
  }

  /** Put one question and wait: `put` shows it and returns how to take it back. */
  #open(signal: AbortSignal, put: (end: (a: Answer) => void) => (answered: boolean) => void): Promise<Answer> {
    if (this.#hungUp || signal.aborted) return Promise.resolve('gone');
    return new Promise((resolve) => {
      let over = false;
      let close: ((answered: boolean) => void) | undefined;
      const end = (a: Answer) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', gone);
        this.#questions.delete(gone);
        close?.(a !== 'timeout' && a !== 'gone');
        resolve(a);
      };
      const gone = () => end('gone');
      const timer = setTimeout(() => end('timeout'), this.#opts.askTimeoutMs ?? ASK_MS);
      signal.addEventListener('abort', gone, { once: true });
      this.#questions.add(gone);
      close = put(end);
      if (over) close(true);
    });
  }

  /** Revision 2026-07-28: the question is the answer to the request; the run waits for the request to come back. */
  #hold(talk: Talk, q: Question, end: (a: Answer) => void): () => void {
    const token = randomBytes(18).toString('base64url');
    talk.open = { token, form: form(q), end };
    talk.tokens.push(token);
    this.#talks.set(token, talk);
    talk.wake?.();
    return () => (talk.open = undefined);
  }

  /** Versions with a handshake: a request to the client while its own is still open. */
  #send(peer: Peer, conn: string | undefined, q: Question, end: (a: Answer) => void): (answered: boolean) => void {
    const id = `ask-${++this.#asked}`;
    const key = `${conn ?? ''}\u0000${id}`;
    this.#sent.set(key, (m) => end('error' in m ? 'dismissed' : readAnswer(m.result)));
    peer.send({ jsonrpc: '2.0', id, method: 'elicitation/create', params: form(q) });
    return (answered) => {
      this.#sent.delete(key);
      if (!answered) peer.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'no longer needed' } });
    };
  }

  /** Nobody is there to ask any more: open questions end unapproved, new ones are not put. Resolves when their runs are done. */
  async hangUp(): Promise<void> {
    this.#hungUp = true;
    const waiting = [...new Set(this.#talks.values())].map((t) => t.done);
    for (const gone of [...this.#questions]) gone();
    await Promise.allSettled(waiting);
  }

  #notification(method: string, params: unknown, ctx: CallContext): void {
    if (method === 'notifications/cancelled' && params && typeof params === 'object') {
      const rid = (params as { requestId?: unknown }).requestId;
      if (typeof rid === 'string' || typeof rid === 'number') {
        const ac = this.#inflight.get(`${ctx.conn ?? ''}\u0000${typeof rid}:${rid}`);
        ac?.abort(new ServerError('cancelled_by_client', 499, 'cancelled by the client'));
      }
    }
    // notifications/initialized, progress, roots/list_changed, …: accepted, never answered.
  }

  /** number of tool calls currently running through this core */
  get inflight(): number {
    return this.#inflight.size;
  }

  #log(line: string): void {
    (this.#opts.log ?? ((l: string) => process.stderr.write(l + '\n')))(line);
  }
}

/**
 * Run `fn`, but settle as soon as `signal` aborts even if the runtime ignores the signal. The
 * runtime's own promise keeps running to completion (and its rejection is swallowed here).
 */
export function raceAbort<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal.reason));
  let p: Promise<T>;
  try {
    p = fn();
  } catch (e) {
    return Promise.reject(e);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal.reason));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        // An abort-induced rejection from the runtime reads better as the abort reason.
        reject(signal.aborted ? abortError(signal.reason) : e);
      },
    );
  });
}
