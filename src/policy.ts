// The command policy of docs/specification.md §2.3: which programs, subcommands, flags and operands an
// entry's commands may use. Every command here is read-only in the policy's sense: it does not run project
// or package code. A change to this file is reviewed as security code.

export const PLACEHOLDERS = ['path', 'ref', 'package', 'version'] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

// An operand slot accepts a placeholder of one of its kinds, a literal matching one of those kinds, or,
// with 'literal', any literal; `values` narrows it to an exact list.
export type OperandKind = Placeholder | 'literal';
export interface Slot { readonly kinds: readonly OperandKind[]; readonly values?: readonly string[]; readonly required?: boolean }

export interface Subcommand {
  // A flag maps to null when it takes no value, or to the type of the value it takes from the next argument.
  readonly flags: Readonly<Record<string, Placeholder | null>>;
  readonly requiredFlags?: readonly string[];
  readonly operands: readonly Slot[];
}

export interface ProgramPolicy {
  // Keyed by the first argument, or the first two joined by a space (`config get`). A key starting with `-`
  // is the whole command (`--version`).
  readonly subcommands: Readonly<Record<string, Subcommand>>;
  // Spec §2.3 rule 7: rejected whatever the flag lists say. `exact` matches a whole argument; `contains`
  // matches inside any argument, ignoring case; `sequences` matches consecutive arguments.
  readonly rejected: { readonly exact: readonly string[]; readonly contains: readonly string[]; readonly sequences: readonly (readonly string[])[] };
  // Spec §2.3 rule 9: subcommands that run project or package code, and whether a first argument that is
  // not an option is a file the program runs.
  readonly runsCode: readonly string[];
  readonly runsFiles?: boolean;
}

const NONE: readonly Slot[] = [];
const refOrPath: Slot = { kinds: ['ref', 'path'] };

export const POLICY: Readonly<Record<string, ProgramPolicy>> = {
  git: {
    subcommands: {
      '--version': { flags: {}, operands: NONE },
      status: { flags: { '--short': null, '-s': null, '--branch': null, '-b': null, '--porcelain': null }, operands: [{ kinds: ['path'] }] },
      log: { flags: { '--oneline': null, '--stat': null, '-p': null, '--graph': null, '--decorate': null, '--all': null }, operands: [refOrPath, refOrPath] },
      diff: { flags: { '--stat': null, '--name-only': null, '--cached': null, '--staged': null }, operands: [refOrPath, refOrPath] },
      show: { flags: { '--stat': null, '--name-only': null }, operands: [{ kinds: ['ref'] }] },
      'ls-files': { flags: { '--eol': null, '--stage': null, '--others': null, '--ignored': null, '--exclude-standard': null }, operands: [{ kinds: ['path'] }] },
      'check-attr': { flags: { '--all': null, '-a': null }, operands: [{ kinds: ['literal', 'path'] }, { kinds: ['path'] }] },
      'check-ignore': { flags: { '--verbose': null, '-v': null, '--no-index': null }, operands: [{ kinds: ['path'], required: true }] },
      config: { flags: { '--get': null, '--show-origin': null }, requiredFlags: ['--get'], operands: [{ kinds: ['literal'], required: true }] },
      'rev-parse': { flags: { '--show-toplevel': null, '--abbrev-ref': null, '--git-dir': null, '--is-inside-work-tree': null }, operands: [{ kinds: ['ref'] }] },
      branch: { flags: { '--show-current': null }, requiredFlags: ['--show-current'], operands: NONE },
      remote: { flags: { '-v': null }, requiredFlags: ['-v'], operands: NONE },
    },
    rejected: {
      exact: ['-c', '-C', '--exec', '--upload-pack', '--receive-pack'],
      contains: ['core.hookspath', 'core.sshcommand', 'core.pager'],
      sequences: [],
    },
    runsCode: [],
  },
  npm: {
    subcommands: {
      '--version': { flags: {}, operands: NONE },
      ls: { flags: { '--all': null, '--json': null }, operands: [{ kinds: ['package'] }] },
      view: { flags: { '--json': null }, operands: [{ kinds: ['package'], required: true }, { kinds: ['literal'], values: ['version', 'versions', 'dist-tags', 'engines'] }] },
      explain: { flags: {}, operands: [{ kinds: ['package'], required: true }] },
      'config get': { flags: {}, operands: [{ kinds: ['literal'], values: ['registry', 'prefix', 'cache', 'ignore-scripts', 'save-exact', 'engine-strict'], required: true }] },
    },
    rejected: {
      exact: ['--prefix', '--userconfig', '--registry'],
      contains: [],
      sequences: [['config', 'set']],
    },
    runsCode: ['test', 'run', 'run-script', 'start', 'install', 'i', 'ci', 'exec', 'x'],
  },
  node: {
    subcommands: {
      '--version': { flags: {}, operands: NONE },
    },
    rejected: {
      exact: ['-e', '-p', '-r', '--eval', '--print', '--require', '--import'],
      contains: [],
      sequences: [],
    },
    runsCode: [],
    runsFiles: true,
  },
};
