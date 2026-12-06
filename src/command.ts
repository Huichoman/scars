// Checks one command against docs/specification.md §2.3 and the command policy (src/policy.ts).
// A command is data to read: the server never runs one.
import { LIMITS } from './limits.js';
import { PLACEHOLDERS, POLICY, type Placeholder, type ProgramPolicy, type Slot, type Subcommand } from './policy.js';
import { characterCount, checkText } from './text.js';

export interface CommandViolation { readonly rule: number; readonly reason: string }

type Arg = { readonly literal: string } | { readonly placeholder: Placeholder };

const PLACEHOLDER_PATTERNS: Readonly<Record<Placeholder, (value: string) => boolean>> = {
  path: (v) => /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(v) && !v.startsWith('-') && !v.split('/').includes('..'),
  ref: (v) => /^[A-Za-z0-9._/-]+$/.test(v) && !v.startsWith('-') && !v.includes('..'),
  package: (v) => /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(v),
  version: (v) => /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(v),
};

// Rule 6: shell metacharacters, quotes and line breaks.
const METACHARACTERS = /[;|&$`<>()*?!{}~'"\n\r]/;

const isPlaceholder = (value: string): value is Placeholder => (PLACEHOLDERS as readonly string[]).includes(value);

export function matchesPlaceholder(type: string, value: string): boolean {
  return isPlaceholder(type) && PLACEHOLDER_PATTERNS[type](value);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function parseArg(value: unknown): Arg | undefined {
  if (typeof value === 'string') return { literal: value };
  if (isRecord(value) && Object.keys(value).length === 1 && typeof value.placeholder === 'string' && isPlaceholder(value.placeholder)) {
    return { placeholder: value.placeholder };
  }
  return undefined;
}

function fitsSlot(arg: Arg, slot: Slot): boolean {
  if ('placeholder' in arg) return slot.kinds.includes(arg.placeholder);
  if (slot.values) return slot.values.includes(arg.literal);
  return slot.kinds.some((kind) => kind === 'literal' || matchesPlaceholder(kind, arg.literal));
}

const show = (arg: Arg): string => ('literal' in arg ? arg.literal : `{${arg.placeholder}}`);

export function validateCommand(value: unknown, policy: Readonly<Record<string, ProgramPolicy>> = POLICY): CommandViolation[] {
  const found: CommandViolation[] = [];
  const add = (rule: number, reason: string): void => { found.push({ rule, reason }); };

  if (!isRecord(value)) return [{ rule: 3, reason: 'a command is an object with program and args' }];
  for (const key of Object.keys(value)) if (key !== 'program' && key !== 'args') add(3, `unknown field ${key}`);
  const { program, args: rawArgs } = value;
  if (typeof program !== 'string') return [...found, { rule: 3, reason: 'program must be a string' }];
  if (!Array.isArray(rawArgs)) return [...found, { rule: 3, reason: 'args must be a list' }];
  const args: Arg[] = [];
  for (const [i, raw] of rawArgs.entries()) {
    const arg = parseArg(raw);
    if (!arg) return [...found, { rule: 3, reason: `argument ${String(i + 1)} is neither a string nor a known placeholder` }];
    args.push(arg);
  }
  if (!Object.hasOwn(policy, program)) return [...found, { rule: 1, reason: `${program} is not in the program allowlist` }];
  const rules = policy[program] as ProgramPolicy;

  if (args.length > LIMITS.maxArgs) add(8, `more than ${String(LIMITS.maxArgs)} arguments`);
  const literals = args.flatMap((a) => ('literal' in a ? [a.literal] : []));
  for (const literal of literals) {
    if (characterCount(literal) > LIMITS.maxArgLength) add(8, `an argument is longer than ${String(LIMITS.maxArgLength)} characters`);
    if (METACHARACTERS.test(literal)) add(6, `shell metacharacter, quote or line break in ${JSON.stringify(literal)}`);
    for (const v of checkText(literal, { allowLineFeed: false })) add(6, `${JSON.stringify(literal)} breaks text rule ${String(v.rule)}: ${v.reason}`);
    if (rules.rejected.exact.includes(literal)) add(7, `${literal} is rejected for ${program}`);
    const lower = literal.toLowerCase();
    for (const part of rules.rejected.contains) if (lower.includes(part)) add(7, `${part} is rejected for ${program}`);
  }
  for (const sequence of rules.rejected.sequences) {
    const joined = args.map(show);
    if (joined.some((_, i) => sequence.every((word, j) => joined[i + j] === word))) add(7, `${sequence.join(' ')} is rejected for ${program}`);
  }

  const first = args[0];
  const firstLiteral = first && 'literal' in first ? first.literal : undefined;
  let runsCode = false;
  if (firstLiteral !== undefined && rules.runsCode.includes(firstLiteral)) {
    add(9, `${program} ${firstLiteral} runs project or package code`);
    runsCode = true;
  }
  if (firstLiteral !== undefined && rules.runsFiles === true && !firstLiteral.startsWith('-')) {
    add(9, `${program} ${firstLiteral} runs a file`);
    runsCode = true;
  }

  // Rule 2: the subcommand, possibly two words, before any option.
  const second = args[1];
  const twoWords = firstLiteral !== undefined && second && 'literal' in second ? `${firstLiteral} ${second.literal}` : undefined;
  let name: string;
  let sub: Subcommand;
  let rest: Arg[];
  if (twoWords !== undefined && Object.hasOwn(rules.subcommands, twoWords)) {
    [name, sub, rest] = [twoWords, rules.subcommands[twoWords] as Subcommand, args.slice(2)];
  } else if (firstLiteral !== undefined && Object.hasOwn(rules.subcommands, firstLiteral)) {
    [name, sub, rest] = [firstLiteral, rules.subcommands[firstLiteral] as Subcommand, args.slice(1)];
  } else {
    if (firstLiteral === undefined) add(2, `${program} needs a subcommand as its first argument`);
    else if (firstLiteral.startsWith('-')) add(2, `option ${firstLiteral} before the subcommand`);
    else if (!runsCode) add(2, `${program} ${firstLiteral} is not an allowed subcommand`);
    return found;
  }

  // Rules 4 and 5: flags from the subcommand's list, operands in its slots.
  const seen = new Set<string>();
  let slot = 0;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] as Arg;
    if ('literal' in arg && arg.literal.startsWith('-')) {
      if (!Object.hasOwn(sub.flags, arg.literal)) { add(4, `${arg.literal} is not an allowed flag for ${program} ${name}`); continue; }
      seen.add(arg.literal);
      const type = sub.flags[arg.literal];
      if (type === null || type === undefined) continue;
      const next = rest[i + 1];
      if (!next) add(4, `${arg.literal} needs a value of type ${type}`);
      else if (!fitsSlot(next, { kinds: [type] })) add(4, `${show(next)} is not a ${type} for ${arg.literal}`);
      i++;
      continue;
    }
    const target = sub.operands[slot++];
    if (!target) add(5, `too many operands for ${program} ${name}: ${show(arg)}`);
    else if (!fitsSlot(arg, target)) add(5, `${show(arg)} is not accepted here (${target.values ? target.values.join(', ') : target.kinds.join(' or ')})`);
  }
  for (const flag of sub.requiredFlags ?? []) if (!seen.has(flag)) add(4, `${program} ${name} requires ${flag}`);
  for (const missing of sub.operands.slice(slot)) if (missing.required === true) add(5, `${program} ${name} is missing an operand (${missing.kinds.join(' or ')})`);
  return found;
}
