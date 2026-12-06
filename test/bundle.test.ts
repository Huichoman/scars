import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseBundle } from '../src/bundle.js';
import { Refusal } from '../src/launcher.js';
import { validEntry } from './fixtures.js';

const bytes = (value: unknown): Buffer => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
const refuses = (value: unknown, pattern: RegExp): void => {
  assert.throws(() => parseBundle(bytes(value)), (e: unknown) => e instanceof Refusal && pattern.test(e.message));
};

describe('bundle', () => {
  it('returns the entries of a valid bundle', () => {
    const second = { ...validEntry, id: 'second', trust: 'community' };
    assert.deepEqual(parseBundle(bytes({ format: 1, entries: [validEntry, second] })), [validEntry, second]);
  });
  it('accepts an empty bundle', () => { assert.deepEqual(parseBundle(bytes({ format: 1, entries: [] })), []); });

  it('refuses text that is not JSON', () => { refuses('{not json', /the base bundle is not valid JSON/); });
  it('refuses bytes that are not UTF-8', () => {
    assert.throws(() => parseBundle(Buffer.from([0x7b, 0xff, 0x7d])), (e: unknown) => e instanceof Refusal && /not valid UTF-8/.test(e.message));
  });
  it('refuses another format version or shape', () => {
    refuses({ format: 2, entries: [] }, /format/);
    refuses({ entries: [] }, /format/);
    refuses({ format: 1 }, /entries/);
    refuses([validEntry], /format/);
    refuses({ format: 1, entries: [], extra: true }, /unknown field: extra/);
  });
  it('refuses a bundle with an invalid entry, naming it', () => {
    refuses({ format: 1, entries: [validEntry, { ...validEntry, id: 'bad-one', fix: 'see https://x.y' }] }, /entry bad-one: fix: rule 3/);
  });
  it('names an invalid entry by position when it has no usable id', () => {
    refuses({ format: 1, entries: [{ ...validEntry, id: 7 }] }, /entry #1: id: must be a string/);
  });
  it('refuses a duplicated id', () => {
    refuses({ format: 1, entries: [validEntry, validEntry] }, new RegExp(`entry ${validEntry.id}: duplicated id`));
  });
});
