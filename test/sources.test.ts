import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkText } from '../src/text.js';

// The repository's own code must not carry the characters it refuses in entries: an invisible character
// in a pattern or a fixture changes what it matches without showing in review. Write them as escapes.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('sources: no invisible or ambiguous characters (spec §2.2 rule 2)', () => {
  for (const folder of ['src', 'test']) {
    for (const name of readdirSync(join(root, folder)).filter((n) => n.endsWith('.ts'))) {
      it(`${folder}/${name}`, () => {
        const lines = readFileSync(join(root, folder, name), 'utf8').split('\n');
        const bad = lines.flatMap((line, i) => checkText(line, { allowLineFeed: false })
          .filter((v) => v.rule === 2 || v.rule === 1)
          .map((v) => `line ${String(i + 1)}: ${v.reason}`));
        assert.deepEqual(bad, []);
      });
    }
  }
});
