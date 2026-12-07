import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Proposal } from '../src/entry.js';
import { LIMITS } from '../src/limits.js';
import { clientOf, type Encoded, encodeProposal } from '../src/proposal.js';

const entry: Proposal = { id: 'git-crlf', tool: 'git', symptom: 'LF will be replaced by CRLF', cause: 'c', fix: 'f' };
const client = { name: 'some-client', version: '1.2.3' };
const now = new Date('2026-12-06T10:00:00.000Z');
const reasonOf = (result: Encoded): string => {
  if (result.ok) assert.fail(`expected a refusal, got ${JSON.stringify(result)}`);
  return result.reason;
};
const fileOf = (e: Proposal, c: typeof client | null = client): string =>
  JSON.stringify({ format: 1, proposedAt: now.toISOString(), client: c, entry: e });

describe('proposal: the file written to a slot (spec §5.1, item 2)', () => {
  it('is the JSON object with format, proposedAt, client and entry, as UTF-8', () => {
    const encoded = encodeProposal(entry, client, now);
    assert.ok(encoded.ok, JSON.stringify(encoded));
    assert.equal(encoded.bytes.toString('utf8'), fileOf(entry));
  });
  it('keeps the commands of the entry', () => {
    const withCommands: Proposal = { ...entry, commands: [{ program: 'git', args: ['ls-files', '--eol', { placeholder: 'path' }] }] };
    const encoded = encodeProposal(withCommands, client, now);
    assert.ok(encoded.ok, JSON.stringify(encoded));
    assert.deepEqual(JSON.parse(encoded.bytes.toString('utf8')), JSON.parse(fileOf(withCommands)));
  });
  it('writes client null when the client gave no name and version', () => {
    const encoded = encodeProposal(entry, null, now);
    assert.ok(encoded.ok, JSON.stringify(encoded));
    assert.equal(encoded.bytes.toString('utf8'), fileOf(entry, null));
  });
});

describe(`proposal: at most maxProposalBytes (${String(LIMITS.maxProposalBytes)}) bytes of UTF-8`, () => {
  const padded = (bytes: number): Proposal => {
    const empty = Buffer.byteLength(fileOf({ ...entry, fix: '' }));
    return { ...entry, fix: 'x'.repeat(bytes - empty) };
  };
  it('accepts a file of exactly maxProposalBytes', () => {
    const e = padded(LIMITS.maxProposalBytes);
    assert.equal(Buffer.byteLength(fileOf(e)), LIMITS.maxProposalBytes);
    const encoded = encodeProposal(e, client, now);
    assert.ok(encoded.ok, JSON.stringify(encoded));
  });
  it('refuses a file of maxProposalBytes + 1', () => {
    const encoded = encodeProposal(padded(LIMITS.maxProposalBytes + 1), client, now);
    assert.equal(encoded.ok, false);
    assert.match(reasonOf(encoded), /too large/);
  });
  it('counts bytes, not characters', () => {
    const empty = Buffer.byteLength(fileOf({ ...entry, fix: '' }));
    const fix = 'ñ'.repeat(LIMITS.maxProposalBytes - empty);
    assert.ok(Buffer.byteLength(fileOf({ ...entry, fix })) > LIMITS.maxProposalBytes);
    assert.equal(encodeProposal({ ...entry, fix }, client, now).ok, false);
    assert.equal(encodeProposal({ ...entry, fix: 'x'.repeat(fix.length) }, client, now).ok, true, 'the same characters in ASCII fit');
  });
});

describe('proposal: the client, as it gave its name and version (untrusted)', () => {
  const envelopeKey = 'io.modelcontextprotocol/clientInfo';
  it('reads the per-request envelope first', () => {
    assert.deepEqual(clientOf({ [envelopeKey]: client }, { name: 'other', version: '0' }), client);
  });
  it('falls back to what the client gave at initialize', () => {
    assert.deepEqual(clientOf(undefined, client), client);
    assert.deepEqual(clientOf({}, client), client);
  });
  it('keeps only name and version', () => {
    assert.deepEqual(clientOf(undefined, { ...client, title: 'Some Client', websiteUrl: 'x' }), client);
  });
  it('gives null when there is no name and version as strings', () => {
    assert.deepEqual(clientOf(undefined, client), client);
    assert.equal(clientOf(undefined, undefined), null);
    assert.equal(clientOf({ [envelopeKey]: { name: 1, version: '0' } }, { name: 'x' }), null);
  });
});
