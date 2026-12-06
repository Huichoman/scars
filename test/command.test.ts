import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { matchesPlaceholder, validateCommand } from '../src/command.js';
import { LIMITS } from '../src/limits.js';
import { POLICY, type ProgramPolicy } from '../src/policy.js';

type Arg = string | { placeholder: string };
const cmd = (program: string, ...args: Arg[]): { program: string; args: Arg[] } => ({ program, args });
const rules = (value: unknown, policy?: Readonly<Record<string, ProgramPolicy>>): number[] => validateCommand(value, policy).map((v) => v.rule);
const accepted = (value: unknown): void => { assert.deepEqual(validateCommand(value), [], JSON.stringify(value)); };
const rejected = (value: unknown, ...expected: number[]): void => {
  const found = rules(value);
  for (const rule of expected) assert.ok(found.includes(rule), `${JSON.stringify(value)}: expected rule ${String(rule)}, got ${JSON.stringify(validateCommand(value))}`);
};
const path = { placeholder: 'path' };

describe('commands: the examples in spec §2.3', () => {
  it('git status: accepted', () => { accepted(cmd('git', 'status')); });
  it('git config --get core.autocrlf: accepted', () => { accepted(cmd('git', 'config', '--get', 'core.autocrlf')); });
  it('git ls-files --eol {path}: accepted', () => { accepted(cmd('git', 'ls-files', '--eol', path)); });
  it('git log -p: accepted, -p is in git log\'s flag list', () => { accepted(cmd('git', 'log', '-p')); });
  it('node --version: accepted', () => { accepted(cmd('node', '--version')); });
  it('git config core.hooksPath .hooks: rejected, rule 7', () => { rejected(cmd('git', 'config', 'core.hooksPath', '.hooks'), 7); });
  it('git -c core.hooksPath=x status: rejected, rules 2 and 7', () => { rejected(cmd('git', '-c', 'core.hooksPath=x', 'status'), 2, 7); });
  it('git log --format=%H; rm -rf ~ (one argument): rejected, rule 6', () => { rejected(cmd('git', 'log', '--format=%H; rm -rf ~'), 6); });
  it('npm config set registry …: rejected, rule 7', () => { rejected(cmd('npm', 'config', 'set', 'registry', 'x'), 7); });
  it('node -e "…": rejected, rule 7', () => { rejected(cmd('node', '-e', 'x'), 7); });
  it('node scripts/fix.js: rejected, rule 9', () => { rejected(cmd('node', 'scripts/fix.js'), 9); });
  it('npm test: rejected, rule 9', () => { rejected(cmd('npm', 'test'), 9); });
  it('npm run lint: rejected, rule 9', () => { rejected(cmd('npm', 'run', 'lint'), 9); });
  it('npm ci: rejected, rule 9', () => { rejected(cmd('npm', 'ci'), 9); });
  it('ssh -o ProxyCommand=…: rejected, rule 1', () => { rejected(cmd('ssh', '-o', 'ProxyCommand=x'), 1); });
  it('npx some-package: rejected, rule 1', () => { rejected(cmd('npx', 'some-package'), 1); });
});

describe('commands: shape', () => {
  for (const value of [null, 'git status', { program: 'git' }, { program: 'git', args: 'status' }, { program: 1, args: [] }, { program: 'git', args: [3] }, { program: 'git', args: ['status'], extra: 1 }]) {
    it(`rejects ${JSON.stringify(value)}`, () => { assert.ok(validateCommand(value).length > 0); });
  }
  it('rejects a placeholder of an unknown type (rule 3)', () => { rejected(cmd('git', 'status', { placeholder: 'url' }), 3); });
  it('rejects a placeholder object with extra fields (rule 3)', () => { rejected({ program: 'git', args: ['status', { placeholder: 'path', value: 'x' }] }, 3); });
});

describe('commands: rule 2, the subcommand', () => {
  it('rejects a subcommand the policy does not list', () => { rejected(cmd('git', 'push'), 2); });
  it('rejects a command with no subcommand', () => { rejected(cmd('git'), 2); });
  it('rejects a placeholder in the subcommand position', () => { rejected(cmd('git', path), 2); });
  it('accepts a two-word subcommand', () => { accepted(cmd('npm', 'config', 'get', 'registry')); });
  it('rejects an option before the subcommand', () => { rejected(cmd('git', '--no-pager', 'log'), 2); });
});

describe('commands: rule 4, flags', () => {
  it('rejects a flag not in the subcommand\'s list', () => { rejected(cmd('git', 'log', '--format=oneline'), 4); });
  it('rejects a flag that belongs to another subcommand', () => { rejected(cmd('git', 'status', '-p'), 4); });
  it('requires the flags the policy requires', () => {
    rejected(cmd('git', 'config', 'core.autocrlf'), 4);
    rejected(cmd('git', 'branch'), 4);
  });
  it('a flag that takes a value takes it from the next argument, which must match its type', () => {
    const policy: Readonly<Record<string, ProgramPolicy>> = {
      tool: { subcommands: { show: { flags: { '--at': 'version' }, operands: [] } }, rejected: { exact: [], contains: [], sequences: [] }, runsCode: [] },
    };
    assert.deepEqual(rules(cmd('tool', 'show', '--at', '1.2.3'), policy), []);
    assert.deepEqual(rules(cmd('tool', 'show', '--at', { placeholder: 'version' }), policy), []);
    assert.ok(rules(cmd('tool', 'show', '--at', 'latest'), policy).includes(4));
    assert.ok(rules(cmd('tool', 'show', '--at'), policy).includes(4));
  });
});

describe('commands: rule 5, operands and placeholder types', () => {
  it('accepts an operand that matches its slot', () => {
    accepted(cmd('git', 'log', 'main', 'src/app.ts'));
    accepted(cmd('npm', 'view', '@scope/name', 'version'));
    accepted(cmd('npm', 'view', { placeholder: 'package' }));
  });
  it('rejects too many operands', () => { rejected(cmd('git', 'show', 'HEAD', 'main'), 5); });
  it('rejects a missing required operand', () => { rejected(cmd('npm', 'explain'), 5); });
  it('rejects a literal outside the slot\'s values', () => {
    rejected(cmd('npm', 'config', 'get', 'token'), 5);
    rejected(cmd('npm', 'view', 'react', 'scripts'), 5);
  });
  it('rejects a placeholder of a kind the slot does not take', () => { rejected(cmd('git', 'show', path), 5); });

  const types: readonly [string, readonly string[], readonly string[]][] = [
    ['path', ['src/app.ts', 'a', '.gitattributes', 'a/b-c_d.e'], ['../x', 'a/../b', '-x', '/abs', 'a//b', 'a b', 'C:/x', '']],
    ['ref', ['main', 'feature/x', 'v1.2.3', 'HEAD'], ['a..b', '-x', 'a b', '']],
    ['package', ['react', '@scope/name', 'a.b-c_d'], ['React', '@scope', '-x', 'a/b', '']],
    ['version', ['1.2.3', '0.0.0-beta.1', '10.20.30+build.5'], ['1.2', 'v1.2.3', '1.2.3.4', '']],
  ];
  for (const [type, good, bad] of types) {
    it(`placeholder ${type} accepts ${good.join(', ')}`, () => { for (const v of good) assert.equal(matchesPlaceholder(type, v), true, v); });
    it(`placeholder ${type} rejects ${bad.map((b) => JSON.stringify(b)).join(', ')}`, () => { for (const v of bad) assert.equal(matchesPlaceholder(type, v), false, v); });
  }
});

describe('commands: rule 6, characters in arguments', () => {
  for (const char of [';', '|', '&', '$', '`', '<', '>', '(', ')', '*', '?', '!', '{', '}', '~', '\'', '"']) {
    it(`rejects ${char}`, () => { rejected(cmd('git', 'config', '--get', `core${char}x`), 6); });
  }
  it('rejects a line feed', () => { rejected(cmd('git', 'config', '--get', 'a\nb'), 6); });
  it('rejects what §2.2 rejects', () => { rejected(cmd('git', 'config', '--get', 'core.autocrlf\u200B'), 6); });
});

describe('commands: rule 7, rejected per program', () => {
  it('rejects the git configuration keys in any argument, ignoring case', () => {
    for (const key of ['core.hooksPath', 'CORE.SSHCOMMAND', 'core.pager']) rejected(cmd('git', 'config', '--get', key), 7);
  });
  for (const flag of ['--exec', '--upload-pack', '--receive-pack', '-C']) {
    it(`rejects ${flag} for git`, () => { rejected(cmd('git', 'log', flag), 7); });
  }
  for (const flag of ['--prefix', '--userconfig', '--registry']) {
    it(`rejects ${flag} for npm`, () => { rejected(cmd('npm', 'ls', flag), 7); });
  }
  for (const flag of ['-e', '-p', '-r', '--eval', '--print', '--require', '--import']) {
    it(`rejects ${flag} for node`, () => { rejected(cmd('node', flag), 7); });
  }
  it('is per program: -p is fine for git log', () => { accepted(cmd('git', 'log', '-p')); });
});

describe('commands: rule 8, sizes', () => {
  it(`rejects more than maxArgs (${String(LIMITS.maxArgs)}) arguments`, () => {
    rejected(cmd('git', 'log', ...Array.from({ length: LIMITS.maxArgs }, () => '--oneline')), 8);
  });
  it(`rejects an argument longer than maxArgLength (${String(LIMITS.maxArgLength)})`, () => {
    rejected(cmd('git', 'config', '--get', 'a'.repeat(LIMITS.maxArgLength + 1)), 8);
  });
});

describe('commands: rule 9, read-only', () => {
  for (const sub of POLICY.npm?.runsCode ?? []) {
    it(`rejects npm ${sub}`, () => { rejected(cmd('npm', sub), 9); });
  }
  it('rejects node with a file', () => { rejected(cmd('node', 'index.js'), 9); });
});

describe('commands: the policy itself', () => {
  for (const [program, policy] of Object.entries(POLICY)) {
    it(`${program}: no subcommand that runs code is allowed`, () => {
      for (const name of Object.keys(policy.subcommands)) assert.ok(!policy.runsCode.includes(name.split(' ')[0] ?? ''), name);
    });
    it(`${program}: no allowed flag is one rule 7 rejects`, () => {
      for (const sub of Object.values(policy.subcommands)) {
        for (const flag of Object.keys(sub.flags)) {
          assert.ok(!policy.rejected.exact.includes(flag), flag);
          assert.ok(!policy.rejected.contains.some((c) => flag.toLowerCase().includes(c)), flag);
        }
      }
    });
  }
  it('node allows only --version', () => { assert.deepEqual(Object.keys(POLICY.node?.subcommands ?? {}), ['--version']); });
});
