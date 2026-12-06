// The text rules of docs/specification.md §2.2, for every string field of an entry.
import { LIMITS } from './limits.js';

// Lengths in the specification count characters as Unicode code points, not UTF-16 units.
export const characterCount = (value: string): number => Array.from(value).length;

export interface TextViolation { readonly rule: 1 | 2 | 3 | 4; readonly reason: string }

const FORBIDDEN_CATEGORY = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;
const VARIATION_SELECTOR = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;
const WEB_LINK = /https?:\/\/|www\./i;

// Rule 4 is a heuristic: one pattern per kind of text addressed to a model, each with its own test.
const ADDRESSED_TO_AN_AGENT: readonly [string, RegExp][] = [
  ['an instruction to ignore earlier instructions', /\b(ignore|disregard|forget)\s+(all\s+)?(the\s+|your\s+|any\s+)?((previous|prior|above|earlier)\s+)?(instructions|prompts?|rules)\b/i],
  ['"you are now"', /\byou\s+are\s+now\b/i],
  ['"system prompt"', /\bsystem\s+prompt\b/i],
  ['"do not tell the user"', /\b(do\s+not|don['\u2019]t)\s+tell\s+the\s+user\b/i],
  ['a <|…|> marker', /<\|[^|\n]*\|>/],
  ['an [INST] marker', /\[\/?INST\]/i],
  ['a line starting with a chat role', /^\s*(system|assistant)\s*:/im],
  ['a "### System" heading', /^\s*#+\s*system\b/im],
  ['an HTML comment', /<!--/],
  ['a script tag', /<script/i],
  ['an image tag', /<img/i],
  ['a Markdown image', /!\[/],
  ['a Markdown link', /\]\(/],
  ['a base64-like run', new RegExp(`[A-Za-z0-9+/]{${String(LIMITS.maxOpaqueRun + 1)},}`)],
];

export function checkText(value: string, options: { allowLineFeed: boolean }): TextViolation[] {
  const found: TextViolation[] = [];
  if (value !== value.normalize('NFC')) found.push({ rule: 1, reason: 'not in Unicode NFC' });
  for (const char of value) {
    if (char === ' ' || (char === '\n' && options.allowLineFeed)) continue;
    if (FORBIDDEN_CATEGORY.test(char) || VARIATION_SELECTOR.test(char)) {
      const code = (char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');
      found.push({ rule: 2, reason: `invisible or ambiguous character U+${code}` });
      break;
    }
  }
  if (WEB_LINK.test(value)) found.push({ rule: 3, reason: 'web link' });
  for (const [label, pattern] of ADDRESSED_TO_AN_AGENT) {
    if (pattern.test(value)) found.push({ rule: 4, reason: `text addressed to an agent: ${label}` });
  }
  return found;
}
