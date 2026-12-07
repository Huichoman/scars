// An entry and its rules: docs/specification.md §2.1 (fields), §2.2 (text), §2.3 (commands), §2.4 (trust).
import { validateCommand } from './command.js';
import { LIMITS } from './limits.js';
import type { Placeholder } from './policy.js';
import { characterCount, checkText } from './text.js';

export type Trust = 'community' | 'verified';
export type Arg = string | { readonly placeholder: Placeholder };
export interface Command { readonly program: string; readonly args: readonly Arg[] }
export interface Entry {
  readonly id: string; readonly tool: string; readonly symptom: string; readonly cause: string; readonly fix: string;
  readonly commands?: readonly Command[]; readonly trust: Trust; readonly updated: string;
}

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

interface StringField { readonly max?: number; readonly pattern?: RegExp; readonly lineFeed: boolean }
const STRING_FIELDS: Readonly<Record<string, StringField>> = {
  id: { max: LIMITS.maxIdLength, pattern: NAME, lineFeed: false },
  tool: { max: LIMITS.maxToolLength, pattern: NAME, lineFeed: false },
  symptom: { max: LIMITS.maxSymptomLength, lineFeed: false },
  cause: { max: LIMITS.maxCauseLength, lineFeed: true },
  fix: { max: LIMITS.maxFixLength, lineFeed: true },
  trust: { lineFeed: false },
  updated: { lineFeed: false },
};
// Only a maintainer sets these, by merging into the base (spec §2.4), so propose does not take them.
const SET_BY_MAINTAINER = new Set(['trust', 'updated']);
const PROPOSAL_STRING_FIELDS = Object.fromEntries(Object.entries(STRING_FIELDS).filter(([name]) => !SET_BY_MAINTAINER.has(name)));

function isRealDate(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function stringFieldErrors(name: string, value: string, rule: StringField): string[] {
  if (value === '') return [`${name}: empty`];
  const errors: string[] = [];
  if (rule.max !== undefined && characterCount(value) > rule.max) errors.push(`${name}: longer than ${String(rule.max)} characters`);
  if (rule.pattern && !rule.pattern.test(value)) errors.push(`${name}: does not match ${String(rule.pattern)}`);
  for (const v of checkText(value, { allowLineFeed: rule.lineFeed })) errors.push(`${name}: rule ${String(v.rule)} (${v.reason})`);
  return errors;
}

export function validateEntry(value: unknown): string[] {
  return validateRecord(value, STRING_FIELDS);
}

export type Proposal = Omit<Entry, 'trust' | 'updated'>;

export function validateProposal(value: unknown): string[] {
  return validateRecord(value, PROPOSAL_STRING_FIELDS);
}

function validateRecord(value: unknown, fields: Readonly<Record<string, StringField>>): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return ['not an object'];
  const record = value as Record<string, unknown>;
  const errors: string[] = [];
  const known = new Set([...Object.keys(fields), 'commands']);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) errors.push(SET_BY_MAINTAINER.has(key) ? `${key}: not an input` : `${key}: unknown field`);
  }
  for (const [name, rule] of Object.entries(fields)) {
    const field = record[name];
    if (field === undefined) errors.push(`${name}: missing`);
    else if (typeof field !== 'string') errors.push(`${name}: must be a string`);
    else errors.push(...stringFieldErrors(name, field, rule));
  }
  if (known.has('trust') && typeof record.trust === 'string' && record.trust !== 'community' && record.trust !== 'verified') {
    errors.push(`trust: must be community or verified, not ${record.trust}`);
  }
  if (known.has('updated') && typeof record.updated === 'string' && !isRealDate(record.updated)) errors.push('updated: not a real YYYY-MM-DD date');
  if (record.commands !== undefined) {
    if (!Array.isArray(record.commands)) errors.push('commands: must be a list');
    else if (record.commands.length > LIMITS.maxCommands) errors.push(`commands: more than ${String(LIMITS.maxCommands)}`);
    else {
      record.commands.forEach((command: unknown, i) => {
        for (const v of validateCommand(command)) errors.push(`commands[${String(i + 1)}]: rule ${String(v.rule)} (${v.reason})`);
      });
    }
  }
  return errors;
}

// The text rules again, on an entry that already passed validateEntry (spec §4.4, item 5).
export function entryTextViolations(entry: Entry): string[] {
  const errors: string[] = [];
  for (const [name, rule] of Object.entries(STRING_FIELDS)) {
    const value = (entry as unknown as Record<string, unknown>)[name];
    if (typeof value === 'string') {
      for (const v of checkText(value, { allowLineFeed: rule.lineFeed })) errors.push(`${name}: rule ${String(v.rule)} (${v.reason})`);
    }
  }
  (entry.commands ?? []).forEach((command, i) => {
    for (const text of [command.program, ...command.args.flatMap((a) => (typeof a === 'string' ? [a] : []))]) {
      for (const v of checkText(text, { allowLineFeed: false })) errors.push(`commands[${String(i + 1)}]: rule ${String(v.rule)} (${v.reason})`);
    }
  });
  return errors;
}
