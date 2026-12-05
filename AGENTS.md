<!-- superdev-method: 1.0.1 -->
# Working method

This project works with the **superdev** method. It applies equally to any coding agent —Claude Code,
Antigravity or another—: the rules are these, and the memory lives in project files, not in any agent's
own memory.

**The project settings are in [`superdev.json`](superdev.json)**: language, verification command, base
branch, task prefix, whether there are ADRs, the main agent and the second opinion. **Everything you write
for people —documents, commits, PRs, messages— goes in that file's `language`.** Technical jargon is not
translated.

---

## 1. Project memory

**The memory is `.superdev/`, and only that.** If your agent has a memory of its own, it is not the
source: whatever matters between sessions is written here, so whoever comes next can read it, the same
agent or another.

| File | What it holds | How it is written |
|---|---|---|
| `state.md` | Where the project stands now and what the next step is | Rewritten in full at every close. If it grows past one screen, something is accumulating |
| `decisions.md` | Product and design decisions that still shape work, with who and when | Nothing is deleted: what was carried out moves to "Closed" with its pointer |
| `debt.md` | What is pending, with **its trigger** —the moment it can no longer wait— and **who it depends on** | Settled items move down with their pointer |
| `environment.md` | How the project runs locally and the stumbles specific to this machine | Corrected, not accumulated |
| `log.md` | One entry per session, newest on top | Written by `session-close` |
| `activity.log` | Who worked, when and on which branch | Written by a hook, never edited |

`.superdev/` is not versioned: it is working memory, not product documentation.

**What is being discussed is not recorded.** An "I think so" stays as "under discussion" and is recorded
when whoever decides says it is settled.

## 2. Resuming and closing

- **At the start, `session-resume`.** It reads the memory and checks it against reality —git, CI, the
  tools—: what the log says is a hypothesis until checked.
- **At the end, `session-close`.** It checks, refreshes the memory, and leaves the log entry ready for
  whoever comes next.

## 3. Before starting a task

1. **Read the stumbles for the tools you will touch** in [`docs/stumbles.md`](docs/stumbles.md), before
   starting and not when you trip. Before pushing a branch, the ones for git and the secret scan.
2. **Current documentation for every library before using it**: the official one, or a tool that serves
   it up to date. Not the one you remember. That something works when you run it proves that path works,
   not that it is the right path.
3. **Read how it is already done in that file and copy the pattern.** If there are five similar items, the
   sixth is identical. Do not use a function without opening its definition first.
4. **One task, one branch, one worktree** (§6).

## 4. Test first

**The test for a rule is seen failing before the code that satisfies it is written.** It is written, run,
and fails **on its assertion** —not on a compilation error or a missing import—. If it passes without the
change, it proves nothing and is fixed before moving on. Then the minimal change and green.

| Situation | What evidence counts |
|---|---|
| New rule | New test, red on its assertion and then green |
| Existing behavior that the change touches | A test proving it stays the same, green before and after |
| Code without tests that must change | First a characterization test that pins down what it does today |
| A test that was already failing before touching anything | Say so, and do not count it as the change's red |
| Documentation, configuration, behavior-free text and styles, visual finish | An exception stated with its reason, verified another way: by reading, in the browser, with the command that uses it |

And one question for every change with side effects: **if this fails halfway, what state does it leave?**
A success record written before the effect, or an effect without its record, is a defect even if the
tests pass.

## 5. Verify before claiming

- **A change is closed by stating what was expected and what was obtained**, with the output that backs
  it. "It should work" is a hypothesis in the tone of a result.
- **What was checked and clean is kept apart from what was never checked.** What was not verified is said.
- **The state of an external service, an environment, or what a subagent did is not claimed from
  memory**: it is checked at the source, or it is said that it was not checked.
- **Three attempts without progress mean the hypothesis is wrong.** Stop, write down what was ruled out
  and what was learned, and rethink:

| If this happens | Most likely |
|---|---|
| Each hypothesis points to a different subsystem | You do not understand the flow yet: trace it end to end before another hypothesis |
| The evidence contradicts itself | You are looking at two different things: another process, another version, another cache |
| It passes locally and fails in CI, or the reverse | It is the environment, not the code: versions, variables, order, clock |
| The fix works but you predicted something else | You do not know why it works: it is not fixed yet |

A good hypothesis predicts something you have not looked at yet. Changing things at random until it
passes is not debugging.

## 6. Git and worktrees

- **Nothing is committed or pushed unless asked.** The work is left ready; publishing it is a separate
  decision of whoever asked for it.
- **Before `git commit` and `git push`, the superdev hook asks the person to confirm**, in a dialog only
  they see. You will not see it, and you get no output from it: a commit that went through was approved.
  Do not report the confirmation as missing; if in doubt, ask the person.
- **Commands that depend on each other run one after another, never in parallel**: `git push` only after
  `git commit` has finished.
- **Branches:** `type/<id>-<topic>` with the `taskPrefix` from `superdev.json`, or `type/<topic>` if there
  is none. Types: `feat`, `fix`, `chore`, `docs`. They branch off `baseBranch` and return to it by PR.
- **One worktree per task**, in a sibling folder of the repository: `node tools/worktree.mjs create
  <topic>`. It gives it its own ports and copies what git does not bring. `remove` only says what it would
  delete until it gets `--confirm`, and refuses with uncommitted changes or live processes.
- **A branch lives in a single worktree, and two agents never work in the same folder at the same time.**
- **A test secret is assembled at run time** from readable parts, never written as a literal shaped like a
  key: the secret scan cannot tell a test secret from a real one.
- **A PR is not ready until its CI has finished.** Local verification does not run everything CI runs.

## 7. Decisions

- **The test for telling a business rule from an architecture decision:** *if you changed language, cloud
  and tools, would it still be true?* If yes, it is a business rule: it is specified with examples and
  lives in the code with its tests. If not, it is an architecture decision.
- **If `adr` is `true` in `superdev.json`, architecture decisions go in `docs/adr/`.** An accepted ADR is
  not edited: it is superseded by another one that says so.
- **A business rule is written only once.** Two copies diverge, and a duplicated table of examples
  diverges too, only silently.
- **A number is written in a single place.** In two, it goes stale in the second.

## 8. Delegating

- **Delegate for a reason, not because of size.** What can be understood in about three reads is done
  inline.
- **A task with open decisions is not delegated**: it is resolved with whoever decides.
- **The `implementer` agent** gets an already-specified task and its worktree, and returns a fixed-format
  report. **The reviewers** (`prose-reviewer`, `silent-failure-hunter`) are read-only: they flag, they do
  not fix.
- **What the main session does with each implementer status:**

| Status | What is done |
|---|---|
| `done` | The diff and the evidence in `.superdev/reports/` are reviewed before accepting it |
| `done-with-concerns` | The same, and the concerns are resolved before publishing |
| `needs-context` | It gets what it asks for and is relaunched |
| `needs-decision` | The question goes to whoever decides, with its scene; it is not decided for them |
| `blocked` | The cause is diagnosed. It is never relaunched unchanged hoping for another result |

- **A reviewer gets the material, not your conclusion.** If you give it your conclusion, it hands it back
  confirmed.
- **What comes back from a subagent or another agent is verified** before being accepted.
- **The other agent's second opinion** (`second-opinion`) only runs if `superdev.json` turns it on.

## 9. Code

- **A comment explains why, not what.** The what is said by the code; if it is not, fix the name. A
  comment that repeats the code starts lying as soon as the code changes.
- **No secrets in the repository.** Credentials live in environment variables.

## 10. Communication

- **A question to whoever decides opens with the real scene** —who does what, and what happens— and ends
  with your recommendation. Recommend one option; do not present a catalog.
- **Discuss before drafting** a document for others.
- **What goes out to other people is written to a file, reviewed, and sent in a separate step.**
- **A text for others is written for them**: their vocabulary, their level of detail. No closing
  flourishes, no summary at the end, no intensity adjectives.
