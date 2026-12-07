// The proposal file the server writes to a queue slot: docs/specification.md §5.1, item 2.
import type { Proposal } from './entry.js';
import { LIMITS } from './limits.js';

export interface Client { readonly name: string; readonly version: string }

export type Encoded = { readonly ok: true; readonly bytes: Buffer } | { readonly ok: false; readonly reason: string };

const FORMAT = 1;
const CLIENT_INFO_KEY = 'io.modelcontextprotocol/clientInfo';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function asClient(value: unknown): Client | null {
  if (!isRecord(value) || typeof value.name !== 'string' || typeof value.version !== 'string') return null;
  return { name: value.name, version: value.version };
}

// Requests of the 2026-07-28 protocol carry the client in their own envelope; on 2025-era connections it
// is only what the client sent at initialize. Either way it is the client's word, stored as given.
export function clientOf(envelope: unknown, initialized: unknown): Client | null {
  return (isRecord(envelope) ? asClient(envelope[CLIENT_INFO_KEY]) : null) ?? asClient(initialized);
}

export function encodeProposal(entry: Proposal, client: Client | null, now: Date): Encoded {
  const bytes = Buffer.from(JSON.stringify({ format: FORMAT, proposedAt: now.toISOString(), client, entry }), 'utf8');
  if (bytes.length > LIMITS.maxProposalBytes) {
    return { ok: false, reason: `proposal too large: ${String(bytes.length)} bytes, at most ${String(LIMITS.maxProposalBytes)}` };
  }
  return { ok: true, bytes };
}
