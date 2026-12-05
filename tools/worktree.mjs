#!/usr/bin/env node
/**
 * One worktree per task, with its own ports and whatever git does not bring, to work on several at once.
 *
 *     node tools/worktree.mjs create <topic> [--id <id>] [--type feat|fix|chore|docs]
 *     node tools/worktree.mjs remove <topic> [--delete-branch] [--unmerged] [--confirm]
 *     node tools/worktree.mjs list
 *     node tools/worktree.mjs --version
 *
 * The worktree lives in a sibling folder of the repository, `../<repo>-<topic>`: inside the repository,
 * tools that walk folders (tests, linters, the agent itself) would see two copies of the code. The
 * settings come from `superdev.json` → `worktree`:
 *
 * - `copy`: files git does not bring because they are ignored (the `.env` files). Copied if they exist.
 * - `ports`: per file, the port variables and their base value. Each worktree gets a block, and its
 *   ports shift by `portStep × block`, so two worktrees running at once do not collide.
 * - `onCreate` / `onRemove`: commands run inside the worktree, with the placeholders {topic},
 *   {branch}, {block}, {dir} and {root}. This is where the stack goes: installing dependencies,
 *   creating a database of its own, applying migrations, dropping it on removal.
 *
 * `remove` without `--confirm` only says what it would do and what blocks it. It refuses if run from
 * inside the worktree, if there are uncommitted changes, if a port of its block is listening —a live
 * process leaves the folder half-deleted— or if its branch is not merged into the base branch;
 * `--unmerged` skips that last guard, and then the branch is not deleted. It never uses `--force`: if
 * git refuses, you see why and a person decides. It only deletes the branch `create` registered for
 * that topic.
 */

import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Bumped whenever this file changes. A project keeps its own copy of this tool, so `session-resume`
 * compares this number with the plugin's copy to tell when the project's copy is out of date.
 */
export const VERSION = "1.0.0";

const TYPES = ["feat", "fix", "chore", "docs"];
const VALID_TOPIC = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function branchName({ type = "feat", topic, id, prefix }) {
  if (!TYPES.includes(type)) {
    throw new Error(`The type "${type}" does not exist. Use one of: ${TYPES.join(", ")}.`);
  }
  if (!VALID_TOPIC.test(topic ?? "")) {
    throw new Error(`The topic "${topic}" must be lowercase with hyphens, like "login-with-google".`);
  }
  if (id === undefined || id === null || id === "") return `${type}/${topic}`;
  return `${type}/${prefix ?? ""}${id}-${topic}`;
}

export function worktreeDir(root, topic) {
  return join(dirname(root), `${basename(root)}-${topic}`);
}

export function nextBlock(registry) {
  const used = new Set(Object.values(registry).map((entry) => entry.block));
  let block = 1;
  while (used.has(block)) block++;
  return block;
}

export function blockPorts(ports, block, step) {
  const result = {};
  for (const [file, variables] of Object.entries(ports)) {
    result[file] = {};
    for (const [name, base] of Object.entries(variables)) {
      result[file][name] = Number(base) + block * step;
    }
  }
  return result;
}

export function withVariables(text, values) {
  const pending = new Map(Object.entries(values));
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const updated = lines.map((line) => {
    const name = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1];
    if (name === undefined || !pending.has(name)) return line;
    const value = pending.get(name);
    pending.delete(name);
    return `${name}=${value}`;
  });
  for (const [name, value] of pending) updated.push(`${name}=${value}`);
  return `${updated.join("\n")}\n`;
}

export function substitute(command, context) {
  return command.replace(/\{([a-zA-Z]+)\}/g, (placeholder, name) => {
    if (!(name in context)) {
      throw new Error(
        `The command "${command}" uses ${placeholder}, which does not exist. Placeholders: {topic}, {branch}, {block}, {dir}, {root}.`,
      );
    }
    return String(context[name]);
  });
}

export function removalBlockers({ inside, changes, livePorts, merged, allowUnmerged }) {
  const blockers = [];
  if (inside) blockers.push("Run from inside the worktree: go to the main folder and try again.");
  if (changes.length > 0) {
    blockers.push(`The worktree has uncommitted changes:\n  ${changes.join("\n  ")}`);
  }
  if (livePorts.length > 0) {
    blockers.push(`Processes are listening on ports ${livePorts.join(", ")}: stop them before removing it.`);
  }
  if (!merged && !allowUnmerged) {
    blockers.push(
      "The branch is not merged into the base branch. If that is on purpose, repeat with --unmerged (the branch will not be deleted).",
    );
  }
  return blockers;
}

export function isLinkedWorktree(gitDir, commonDir) {
  return resolve(gitDir) !== resolve(commonDir);
}

// ── What touches the disk, git and the network ────────────────────────────────────────────────────

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function tryGit(args, cwd) {
  try {
    return { ok: true, output: git(args, cwd) };
  } catch (error) {
    return { ok: false, output: String(error.stderr ?? error.message).trim() };
  }
}

function mainRoot(cwd) {
  return dirname(resolve(cwd, git(["rev-parse", "--git-common-dir"], cwd)));
}

function readSettings(root) {
  const path = join(root, "superdev.json");
  if (!existsSync(path)) throw new Error(`${path} not found. Run init-project first.`);
  const settings = JSON.parse(readFileSync(path, "utf8"));
  return {
    baseBranch: settings.baseBranch ?? "main",
    prefix: settings.taskPrefix ?? null,
    copy: settings.worktree?.copy ?? [],
    ports: settings.worktree?.ports ?? {},
    step: settings.worktree?.portStep ?? 10,
    onCreate: settings.worktree?.onCreate ?? [],
    onRemove: settings.worktree?.onRemove ?? [],
  };
}

function registryPath(root) {
  return join(root, ".superdev", "worktrees.json");
}

function readRegistry(root) {
  const path = registryPath(root);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

function saveRegistry(root, registry) {
  mkdirSync(join(root, ".superdev"), { recursive: true });
  writeFileSync(registryPath(root), `${JSON.stringify(registry, null, 2)}\n`);
}

function portIsListening(port) {
  return new Promise((done) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.setTimeout(500);
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      done(false);
    });
    socket.once("error", () => done(false));
  });
}

function run(commands, context, cwd) {
  for (const template of commands) {
    const command = substitute(template, context);
    console.log(`   $ ${command}`);
    execSync(command, { cwd, stdio: "inherit" });
  }
}

/** So Claude Code can work in the sibling folder without asking for permission on every file. */
function claudePermission(root, dir, add) {
  if (!existsSync(join(root, ".claude"))) return;
  const path = join(root, ".claude", "settings.local.json");
  const settings = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const current = new Set(settings.permissions?.additionalDirectories ?? []);
  if (add) current.add(dir);
  else current.delete(dir);
  settings.permissions = { ...(settings.permissions ?? {}), additionalDirectories: [...current] };
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
}

function parseOptions(args) {
  const result = { positional: [] };
  for (let i = 0; i < args.length; i++) {
    const current = args[i];
    if (!current.startsWith("--")) {
      result.positional.push(current);
      continue;
    }
    const name = current.slice(2);
    const next = args[i + 1];
    if (["id", "type"].includes(name) && next !== undefined && !next.startsWith("--")) {
      result[name] = next;
      i++;
    } else {
      result[name] = true;
    }
  }
  return result;
}

async function create(topic, options) {
  const cwd = process.cwd();
  const gitDir = resolve(cwd, git(["rev-parse", "--git-dir"], cwd));
  const commonDir = resolve(cwd, git(["rev-parse", "--git-common-dir"], cwd));
  if (isLinkedWorktree(gitDir, commonDir)) {
    throw new Error("You are inside a worktree. Create worktrees from the repository's main folder.");
  }
  const root = mainRoot(cwd);
  const settings = readSettings(root);
  const branch = branchName({ type: options.type ?? "feat", topic, id: options.id, prefix: settings.prefix });
  const dir = worktreeDir(root, topic);
  const registry = readRegistry(root);
  if (registry[topic] !== undefined || existsSync(dir)) {
    throw new Error(`A worktree for "${topic}" already exists (${dir}). Use another topic or remove it first.`);
  }
  if (tryGit(["rev-parse", "--verify", `refs/heads/${branch}`], root).ok) {
    throw new Error(`The branch ${branch} already exists. A branch lives in a single worktree.`);
  }

  const hasRemote = tryGit(["fetch", "origin", settings.baseBranch], root).ok;
  const source = hasRemote ? `origin/${settings.baseBranch}` : settings.baseBranch;
  const block = nextBlock(registry);
  console.log(`── create ${topic}\n   branch ${branch} from ${source}\n   folder ${dir}\n   port block ${block}`);
  git(["worktree", "add", "-b", branch, dir, source], root);

  for (const file of settings.copy) {
    const from = join(root, file);
    if (!existsSync(from)) continue;
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(from, join(dir, file));
    console.log(`   copied ${file}`);
  }
  for (const [file, values] of Object.entries(blockPorts(settings.ports, block, settings.step))) {
    const path = join(dir, file);
    const before = existsSync(path) ? readFileSync(path, "utf8") : "";
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, withVariables(before, values));
    console.log(`   ${file}: ${Object.entries(values).map(([n, v]) => `${n}=${v}`).join(" ")}`);
  }

  registry[topic] = { branch, dir, block, createdAt: new Date().toISOString() };
  saveRegistry(root, registry);
  claudePermission(root, dir, true);
  run(settings.onCreate, { topic, branch, block, dir, root }, dir);
  console.log(`✓ worktree ready at ${dir}`);
}

async function remove(topic, options) {
  const cwd = process.cwd();
  const root = mainRoot(cwd);
  const settings = readSettings(root);
  const registry = readRegistry(root);
  const entry = registry[topic];
  if (entry === undefined) {
    throw new Error(`No worktree is registered with the topic "${topic}". \`list\` shows the ones there are.`);
  }
  const { branch, dir, block } = entry;
  const rel = relative(dir, cwd);
  const inside = rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  const status = existsSync(dir) ? tryGit(["status", "--porcelain", "-uall"], dir) : { ok: true, output: "" };
  const changes = status.output === "" ? [] : status.output.split("\n");
  const ports = Object.values(blockPorts(settings.ports, block, settings.step)).flatMap(Object.values);
  const livePorts = [];
  for (const port of ports) if (await portIsListening(port)) livePorts.push(port);
  tryGit(["fetch", "origin", settings.baseBranch], root);
  const base = tryGit(["rev-parse", "--verify", `origin/${settings.baseBranch}`], root).ok
    ? `origin/${settings.baseBranch}`
    : settings.baseBranch;
  const merged = tryGit(["merge-base", "--is-ancestor", branch, base], root).ok;
  const allowUnmerged = options.unmerged === true;
  const blockers = removalBlockers({ inside, changes, livePorts, merged, allowUnmerged });
  const deleteBranch = options["delete-branch"] === true && merged;

  console.log(`── remove ${topic}\n   folder ${dir}\n   branch ${branch} (${merged ? "merged" : "not merged"} into ${base})`);
  console.log(`   ${deleteBranch ? "the branch will be deleted" : "the branch stays"}`);
  if (blockers.length > 0) {
    console.log(`\n✗ Cannot remove:\n- ${blockers.join("\n- ")}`);
    process.exitCode = 1;
    return;
  }
  if (options.confirm !== true) {
    console.log("\nNothing was deleted. Repeat with --confirm to do it.");
    return;
  }
  run(settings.onRemove, { topic, branch, block, dir, root }, existsSync(dir) ? dir : root);
  if (existsSync(dir)) {
    const removed = tryGit(["worktree", "remove", dir], root);
    if (!removed.ok) {
      console.log(`\n✗ git refused to remove the worktree, and it is not forced:\n${removed.output}`);
      process.exitCode = 1;
      return;
    }
  }
  if (deleteBranch) {
    const deleted = tryGit(["branch", "-d", branch], root);
    console.log(deleted.ok ? `   branch ${branch} deleted` : `   the branch was not deleted: ${deleted.output}`);
  }
  delete registry[topic];
  saveRegistry(root, registry);
  claudePermission(root, dir, false);
  console.log(`✓ worktree ${topic} removed`);
}

function list() {
  const registry = readRegistry(mainRoot(process.cwd()));
  const topics = Object.entries(registry);
  if (topics.length === 0) {
    console.log("No worktrees registered.");
    return;
  }
  for (const [topic, { branch, dir, block }] of topics) console.log(`${topic}\t${branch}\tblock ${block}\t${dir}`);
}

async function main(args) {
  const [command, ...rest] = args;
  if (command === "--version" || command === "version") {
    console.log(VERSION);
    return;
  }
  const options = parseOptions(rest);
  const topic = options.positional[0];
  if (command === "create" && topic) return create(topic, options);
  if (command === "remove" && topic) return remove(topic, options);
  if (command === "list") return list();
  console.error(
    "Usage: node tools/worktree.mjs create <topic> [--id <id>] [--type feat|fix|chore|docs]\n" +
      "       node tools/worktree.mjs remove <topic> [--delete-branch] [--unmerged] [--confirm]\n" +
      "       node tools/worktree.mjs list\n" +
      "       node tools/worktree.mjs --version",
  );
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`✗ ${error.message}`);
    process.exitCode = 1;
  });
}
