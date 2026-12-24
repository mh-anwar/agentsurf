// MCP revision 2026-07-28 ("modern" in the specification's words): no handshake and no protocol session. Every request
// says in `params._meta` which version it speaks and what its client can do. This file reads and checks that envelope
// (and, over HTTP, the headers that repeat it); mcp.ts answers. Clients of the older versions keep their handshake: a
// request without the envelope never comes through here.
//
// https://modelcontextprotocol.io/specification/2026-07-28/basic/index#_meta and …/basic/transports/streamable-http

import type { JsonRpcError } from './mcp.ts';

/** Versions that need no handshake, newest first. */
export const MODERN_PROTOCOL_VERSIONS: readonly string[] = ['2026-07-28'];

export const Meta = {
  version: 'io.modelcontextprotocol/protocolVersion',
  capabilities: 'io.modelcontextprotocol/clientCapabilities',
  serverInfo: 'io.modelcontextprotocol/serverInfo',
} as const;

/** Codes the specification reserves for itself (-32020 … -32099). */
export const ModernCode = { HeaderMismatch: -32020, UnsupportedProtocolVersion: -32022 } as const;

/** How long a client may keep the tool list and the discovery answer: they change only when the server restarts. */
export const CACHE = { ttlMs: 300_000, cacheScope: 'private' } as const;

export interface Envelope {
  version: string;
  capabilities: Record<string, unknown>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Does this message carry the new envelope (or can it only belong to the new version)? */
export function isModern(msg: unknown): boolean {
  if (!isObj(msg)) return false;
  if (msg.method === 'server/discover') return true;
  const meta = isObj(msg.params) ? msg.params._meta : undefined;
  return isObj(meta) && Meta.version in meta;
}

/** The envelope of a request, or the error it is refused with. */
export function readEnvelope(params: Record<string, unknown>): { ok: true; env: Envelope } | { ok: false; error: JsonRpcError } {
  const meta = isObj(params._meta) ? params._meta : {};
  const version = meta[Meta.version];
  const bad = (message: string) => ({ ok: false as const, error: { code: -32602, message: `Invalid params: ${message}` } });
  if (typeof version !== 'string') return bad(`_meta["${Meta.version}"] is required and must be a string`);
  if (!MODERN_PROTOCOL_VERSIONS.includes(version)) {
    // the older versions are served only after their own handshake, so they are not offered to a request without one
    return { ok: false, error: { code: ModernCode.UnsupportedProtocolVersion, message: 'Unsupported protocol version', data: { supported: MODERN_PROTOCOL_VERSIONS, requested: version.slice(0, 64) } } };
  }
  const capabilities = meta[Meta.capabilities];
  if (!isObj(capabilities)) return bad(`_meta["${Meta.capabilities}"] is required and must be an object`);
  return { ok: true, env: { version, capabilities } };
}

/** `=?base64?…?=` → the value it stands for (header values that are not plain ASCII are sent that way). */
function decodeHeader(v: string): string | undefined {
  const m = /^=\?base64\?(.*)\?=$/.exec(v);
  if (!m) return v;
  return /^[A-Za-z0-9+/]*={0,2}$/.test(m[1]) ? Buffer.from(m[1], 'base64').toString('utf8') : undefined;
}

/** Methods whose `Mcp-Name` header repeats a parameter. */
const NAMED: Record<string, string> = { 'tools/call': 'name', 'prompts/get': 'name', 'resources/read': 'uri' };

/** The headers of a POST must say what its body says, or a proxy that routes by header could be led astray. */
export function headerMismatch(msg: Record<string, unknown>, header: (name: string) => string | undefined): JsonRpcError | undefined {
  const no = (message: string): JsonRpcError => ({ code: ModernCode.HeaderMismatch, message: `Header mismatch: ${message}` });
  const params = isObj(msg.params) ? msg.params : {};
  const check = (name: string, want: unknown, decode = false): JsonRpcError | undefined => {
    const raw = header(name.toLowerCase());
    if (raw === undefined) return no(`the ${name} header is required`);
    const got = decode ? decodeHeader(raw) : raw;
    return got === want ? undefined : no(`the ${name} header does not match the request body`);
  };
  const meta = isObj(params._meta) ? params._meta : {};
  // a body without the field is refused for that (-32602), not for its header
  const version = meta[Meta.version] === undefined ? undefined : check('MCP-Protocol-Version', meta[Meta.version]);
  const named = NAMED[msg.method as string];
  return version ?? check('Mcp-Method', msg.method) ?? (named && typeof params[named] === 'string' ? check('Mcp-Name', params[named], true) : undefined);
}
