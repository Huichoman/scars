import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateEntry, validateProposal } from '../src/entry.js';
import { LIMITS } from '../src/limits.js';
import { validEntry } from './fixtures.js';

const validProposal = Object.fromEntries(Object.entries(validEntry).filter(([key]) => key !== 'trust' && key !== 'updated'));

const errors = (changes: Record<string, unknown>, remove: readonly string[] = []): string[] => {
  const value = Object.fromEntries(Object.entries({ ...validEntry, ...changes }).filter(([key]) => !remove.includes(key)));
  return validateEntry(value);
};
const fails = (changes: Record<string, unknown>, pattern: RegExp, remove: readonly string[] = []): void => {
  const found = errors(changes, remove);
  assert.ok(found.some((e) => pattern.test(e)), `expected ${String(pattern)}, got ${JSON.stringify(found)}`);
};

describe('entry: fields (spec §2.1)', () => {
  it('accepts a valid entry', () => { assert.deepEqual(errors({}), []); });
  it('accepts community trust', () => { assert.deepEqual(errors({ trust: 'community' }), []); });

  it('rejects something that is not an object', () => {
    for (const value of [null, 'x', 1, []]) assert.ok(validateEntry(value).length > 0, JSON.stringify(value));
  });
  for (const field of ['id', 'tool', 'symptom', 'cause', 'fix', 'trust', 'updated']) {
    it(`rejects a missing ${field}`, () => { fails({}, new RegExp(`${field}: missing`), [field]); });
    it(`rejects a ${field} that is not a string`, () => { fails({ [field]: 12 }, new RegExp(`${field}: must be a string`)); });
  }
  it('rejects an unknown field', () => { fails({ source: 'x' }, /source: unknown field/); });

  it('rejects an id that breaks the pattern', () => {
    for (const id of ['Upper', 'a--b', '-a', 'a-', 'a_b', '../escape', '']) fails({ id }, /id: /);
  });
  it('rejects an id longer than maxIdLength', () => { fails({ id: 'a'.repeat(LIMITS.maxIdLength + 1) }, /id: longer than/); });
  it('accepts an id of exactly maxIdLength', () => { assert.deepEqual(errors({ id: 'a'.repeat(LIMITS.maxIdLength) }), []); });
  it('rejects a tool that breaks the pattern or is too long', () => {
    fails({ tool: 'Git' }, /tool: /);
    fails({ tool: 'a'.repeat(LIMITS.maxToolLength + 1) }, /tool: longer than/);
  });

  for (const [field, max] of [['symptom', LIMITS.maxSymptomLength], ['cause', LIMITS.maxCauseLength], ['fix', LIMITS.maxFixLength]] as const) {
    it(`rejects a ${field} longer than ${String(max)} characters, counting characters, not UTF-16 units`, () => {
      fails({ [field]: 'x'.repeat(max + 1) }, new RegExp(`${field}: longer than`));
      assert.deepEqual(errors({ [field]: '\u{1F600}'.repeat(max) }), [], 'emoji count as one character each');
    });
    it(`rejects an empty ${field}`, () => { fails({ [field]: '' }, new RegExp(`${field}: empty`)); });
  }

  it('rejects trust proposed: an entry in the base is never proposed (spec §2.4)', () => { fails({ trust: 'proposed' }, /trust: /); });
  it('rejects any other trust', () => { fails({ trust: 'trusted' }, /trust: /); });

  it('rejects an updated that is not a real YYYY-MM-DD date', () => {
    for (const updated of ['2026-13-01', '2026-02-30', '26-12-05', '2026-12-5', '2026-12-05T00:00']) fails({ updated }, /updated: /);
  });
  it('accepts 29 February in a leap year', () => { assert.deepEqual(errors({ updated: '2028-02-29' }), []); });
});

describe('entry: text rules apply to every string field (spec §2.2)', () => {
  it('rejects a line feed in symptom but accepts it in cause and fix', () => {
    fails({ symptom: 'a\nb' }, /symptom: rule 2/);
    assert.deepEqual(errors({ cause: 'line one\nline two', fix: 'step one\nstep two' }), []);
  });
  it('names the field and the rule', () => { fails({ fix: 'See https://example.com' }, /fix: rule 3/); });
});

describe('entry: commands (spec §2.3)', () => {
  it('accepts commands the policy allows', () => {
    assert.deepEqual(errors({ commands: [{ program: 'node', args: ['--version'] }, { program: 'git', args: ['ls-files', '--eol', { placeholder: 'path' }] }] }), []);
  });
  it('rejects a command the policy refuses, naming the command and the rule', () => {
    fails({ commands: [{ program: 'node', args: ['--version'] }, { program: 'npm', args: ['test'] }] }, /commands\[2\]: rule 9/);
  });
  it('rejects commands that are not a list', () => { fails({ commands: 'node --version' }, /commands: must be a list/); });
  it(`rejects more than maxCommands (${String(LIMITS.maxCommands)}) commands`, () => {
    fails({ commands: Array.from({ length: LIMITS.maxCommands + 1 }, () => ({ program: 'node', args: ['--version'] })) }, /commands: more than/);
  });
  it('accepts an empty list of commands: the specification sets only a maximum', () => { assert.deepEqual(errors({ commands: [] }), []); });
});

describe('entry: a proposal is an entry without trust and updated (spec §4.3, §5.1)', () => {
  const proposalFails = (value: Record<string, unknown>, pattern: RegExp): void => {
    const found = validateProposal(value);
    assert.ok(found.some((e) => pattern.test(e)), `expected ${String(pattern)}, got ${JSON.stringify(found)}`);
  };
  it('accepts a valid proposal, with or without commands', () => {
    assert.deepEqual(validateProposal(validProposal), []);
    assert.deepEqual(validateProposal({ ...validProposal, commands: [{ program: 'node', args: ['--version'] }] }), []);
  });
  it('refuses trust and updated: they are not inputs', () => {
    proposalFails({ ...validProposal, trust: 'verified' }, /trust: not an input/);
    proposalFails({ ...validProposal, updated: '2026-12-05' }, /updated: not an input/);
  });
  it('applies the same field, text and command rules as an entry', () => {
    proposalFails({ ...validProposal, id: '../escape' }, /id: /);
    proposalFails({ ...validProposal, fix: 'See https://example.com' }, /fix: rule 3/);
    proposalFails({ ...validProposal, commands: [{ program: 'npm', args: ['test'] }] }, /commands\[1\]: rule 9/);
    proposalFails({ ...validProposal, source: 'x' }, /source: unknown field/);
  });
  for (const field of ['id', 'tool', 'symptom', 'cause', 'fix']) {
    it(`refuses a proposal without ${field}`, () => {
      proposalFails(Object.fromEntries(Object.entries(validProposal).filter(([key]) => key !== field)), new RegExp(`${field}: missing`));
    });
  }
  it('rejects something that is not an object', () => {
    for (const value of [null, 'x', 1, []]) assert.ok(validateProposal(value).length > 0, JSON.stringify(value));
  });
});
