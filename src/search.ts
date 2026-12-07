// Literal search over symptoms: docs/specification.md §4.3.
import type { Entry } from './entry.js';
import { LIMITS } from './limits.js';

export interface SearchOptions { readonly tool?: string; readonly limit?: number; readonly serveCommunity: boolean }

export function normalize(text: string): string {
  return text.normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ');
}

const LEVEL = { verified: 0, community: 1 } as const;

// get (spec §4.3): an exact id, under the same trust rule as search (§2.4).
export function findById(entries: readonly Entry[], id: string, serveCommunity: boolean): Entry | undefined {
  return entries.find((e) => e.id === id && (serveCommunity || e.trust === 'verified'));
}

export function search(entries: readonly Entry[], query: string, options: SearchOptions): Entry[] {
  const wanted = normalize(query);
  const hits = entries
    .filter((e) => options.serveCommunity || e.trust === 'verified')
    .filter((e) => options.tool === undefined || e.tool === options.tool)
    .map((e) => ({ entry: e, symptom: normalize(e.symptom) }))
    .filter((h) => h.symptom.includes(wanted));
  hits.sort((a, b) =>
    LEVEL[a.entry.trust] - LEVEL[b.entry.trust]
    || Number(b.symptom === wanted) - Number(a.symptom === wanted)
    || (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0));
  return hits.slice(0, options.limit ?? LIMITS.defaultResults).map((h) => h.entry);
}
