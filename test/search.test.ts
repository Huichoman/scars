import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Entry } from '../src/entry.js';
import { LIMITS } from '../src/limits.js';
import { findById, normalize, search } from '../src/search.js';

const entry = (id: string, symptom: string, trust: Entry['trust'] = 'verified', tool = 'git'): Entry => ({
  id, tool, symptom, cause: 'c', fix: 'f', trust, updated: '2026-12-05',
});
const ids = (found: readonly Entry[]): string[] => found.map((e) => e.id);
const crlf = entry('git-crlf', 'LF will be replaced by CRLF the next time Git touches it');

describe('search: the examples in spec §4.3', () => {
  it('crlf the next time matches', () => { assert.deepEqual(ids(search([crlf], 'crlf the next time', { serveCommunity: false })), ['git-crlf']); });
  it('LF  WILL be matches (case and spaces normalized)', () => { assert.deepEqual(ids(search([crlf], 'LF  WILL be', { serveCommunity: false })), ['git-crlf']); });
  it('CRLF.*Git does not match (not a regular expression)', () => { assert.deepEqual(search([crlf], 'CRLF.*Git', { serveCommunity: false }), []); });
});

describe('search: normalization', () => {
  it('applies NFC, lowercases, trims and collapses whitespace', () => {
    assert.equal(normalize('  Cafe\u0301   AU\tLait  '), 'caf\u00E9 au lait');
  });
  it('matches a query in NFD against a symptom in NFC', () => {
    assert.deepEqual(ids(search([entry('e', 'caf\u00E9 not found')], 'Cafe\u0301 NOT', { serveCommunity: false })), ['e']);
  });
});

describe('search: what is served', () => {
  const community = entry('c-one', 'fatal: bad object', 'community');
  const verified = entry('v-one', 'fatal: bad object', 'verified');
  it('serves verified entries only, by default', () => {
    assert.deepEqual(ids(search([community, verified], 'bad object', { serveCommunity: false })), ['v-one']);
  });
  it('serves community entries too with --serve community, verified first', () => {
    assert.deepEqual(ids(search([community, verified], 'bad object', { serveCommunity: true })), ['v-one', 'c-one']);
  });
});

describe('search: order and limits', () => {
  it('puts an exact match first within a trust level, then orders by id', () => {
    const found = search([entry('b', 'fatal: bad object HEAD'), entry('c', 'bad object'), entry('a', 'error: bad object x')], 'bad object', { serveCommunity: false });
    assert.deepEqual(ids(found), ['c', 'a', 'b']);
  });
  it('filters by tool', () => {
    const found = search([entry('g', 'permission denied', 'verified', 'git'), entry('n', 'permission denied', 'verified', 'npm')], 'permission', { tool: 'npm', serveCommunity: false });
    assert.deepEqual(ids(found), ['n']);
  });
  it(`returns at most defaultResults (${String(LIMITS.defaultResults)}) unless a limit is given`, () => {
    const many = Array.from({ length: LIMITS.maxResults + 5 }, (_, i) => entry(`e${String(i).padStart(2, '0')}`, 'same symptom'));
    assert.equal(search(many, 'same', { serveCommunity: false }).length, LIMITS.defaultResults);
    assert.equal(search(many, 'same', { serveCommunity: false, limit: LIMITS.maxResults }).length, LIMITS.maxResults);
  });
});

describe('get: one entry by id (spec §4.3), served under the same trust rules as search (§2.4)', () => {
  const verified = entry('v-one', 'fatal: bad object', 'verified');
  const community = entry('c-one', 'fatal: bad object', 'community');
  it('finds a verified entry by its id', () => { assert.equal(findById([community, verified], 'v-one', false), verified); });
  it('does not find a community entry unless community is served', () => {
    assert.equal(findById([community, verified], 'c-one', false), undefined);
    assert.equal(findById([community, verified], 'c-one', true), community);
  });
  it('does not find an id that is not in the base', () => { assert.equal(findById([verified], 'v-two', true), undefined); });
  it('matches the id exactly: no normalization, no partial match', () => {
    assert.equal(findById([verified], 'v-one', false), verified);
    assert.equal(findById([verified], 'V-ONE', false), undefined);
    assert.equal(findById([verified], 'v-on', false), undefined);
  });
});
