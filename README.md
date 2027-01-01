<div align="center">

# specialist-subagents

Switch MCP clients and pick up where the same subagent left off. Each seat keeps its task history and handoffs. Use the run ID to check which model was selected, which backends were tried and how many tokens the task used.

![Node >= 22.19.0](https://img.shields.io/badge/Node-%3E%3D22.19.0-339933) ![Zero npm deps](https://img.shields.io/badge/npm_deps-0-blue) ![Windows · macOS · Linux](https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-blue) ![Code license: MITNC-1.0](https://img.shields.io/badge/code_license-MITNC--1.0-green)

**`English` · [`简体中文`](./README.zh-CN.md)** · [v0.3.0 · Changelog](./CHANGELOG.md) · Spec: [`doc/PRD.md`](./doc/PRD.md)

**[From Agents to Organizations](https://homura-tokido.com/from-agents-to-organizations-en.html)** · [中文](https://homura-tokido.com/from-agents-to-organizations.html)<br>
Give one specialist a hundred documents. On the next one, what might it notice before you do?

<img src="./doc/wall-preview-en.webp" width="880" alt="Live role wall with persistent specialist seats and backend controls">

</div>

> [!TIP]
> If this multi-client orchestration approach helps your workflow, please consider giving this repo a **Star** at the top right so more builders can discover it.

## Quickstart

The installation commands below are for a fresh checkout. If you already use a downstream edition, follow its local notes and check its preferences and data directory before switching copies.

### Install with your AI agent

Paste this into a coding agent that can run local commands and configure MCP. You can also [install manually](#manual-installation).

```text
Set up https://github.com/HomuraTokido/specialist-subagents in the MCP client we're using.
Follow doc/connect.md. Reuse any existing installation and signed-in backend.
Start the service if needed and connect this client, preserving my other MCP servers.
If I need to sign in or restart the client, tell me exactly what to do next.
Verify by calling role_list from this client and tell me which roles it returns.
Ask me before running demo or dispatching any real tasks.
```

### Try your first delegation

Open a project you want to explore and paste the prompt below. **This sends a real task to a model and may incur charges.**

```text
Use specialist-subagents to send one read-only task to explorer via seat_start.
Set cwd to this project's absolute path. Ask it to find the entry point,
explain how the main components interact, and cite file paths and line numbers.
When the task finishes, summarize the findings and include the run ID.
Report the backend and model from the final result. If either is unknown, say so.
```

### Manual installation

You'll need **Git**, **Node.js >= 22.19.0**, and a signed-in `codex`, `claude`, `agy` (Antigravity), or `grok` CLI. Alternatively, install `pi` and configure `DEEPSEEK_API_KEY`. The repository itself needs no `npm install`. CLI subscriptions and metered usage can cost money.

```bash
git clone https://github.com/HomuraTokido/specialist-subagents.git
cd specialist-subagents
node src/role-contract.mjs
node bin/specialist-subagents.mjs start
```

Leave `start` running in the foreground. Open **http://127.0.0.1:43130** for the live role wall. In a second terminal, **from the same clone**, check the service and register it with your client. This example uses Claude Code in Bash or PowerShell. See the [connection guide](./doc/connect.md) for other clients.

```bash
node bin/specialist-subagents.mjs status
claude mcp add -s user specialist-subagents -- node "$PWD/bin/specialist-subagents.mjs" mcp
```

Ask your client to call `role_list`. A list of roles confirms the MCP connection. The first delegation above tests whether a backend can complete a task.

- **Local checks** — `node src/role-contract.mjs` validates role contracts without starting the daemon. `node --test "tests/scenarios/*.scenario.mjs"` runs portable scenarios with fake backends and no model credentials. These checks cover only part of the PRD.
- **Optional CLI demo** — `node bin/specialist-subagents.mjs demo` starts a temporary service and sends real work to a model. It requires a signed-in backend or a configured runtime and API key, and may incur charges. It runs independently of your MCP client.
- Read [Security and Permission Boundaries](#security-and-permission-boundaries) before dispatching roles with write or shell access.

### Onboarding and local runtime configuration

Interactive onboarding offers optional `pi` installation into `../runtimes/pi` or skipping it (default). With a subscription CLI present, skipping is saved in `.data/onboarding.json` and is not asked again; failed installation can also continue with that CLI. Without a subscription CLI, declining or failing installation prevents activation. CLI presence does not check login. Successful `pi` installation alone does not establish key availability: configure `DEEPSEEK_API_KEY` before dispatch.

Non-interactive `start` never reads stdin and permits watchdog startup without a detected backend, printing a warning instead of blocking. Non-interactive `demo` exits if neither a subscription CLI nor `pi` with a key is detected. Daemon startup is not evidence that a model can execute work.

Create gitignored `.runtime.json` in the repository root for a `pi` entry point, optional `hskills` checkout, and caller title:

```json
{
  "runtime": "../runtimes/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
  "skills": "../hskills",
  "caller_title": "operator"
}
```

Optional manual `pi` installation uses the onboarding package version:

```bash
npm --prefix ../runtimes/pi install @earendil-works/pi-coding-agent@1.5.2
```

### `web_researcher` networking and optional `hwiki`

Search uses `node tools/web-search.mjs "query"`, configured with `agentWebSearch` in `.runtime.json`; keys are `TAVILY_API_KEY` / `BRAVE_API_KEY`. Tavily is preferred, with configured Brave fallback on failure. Original-page extraction and site structure use separately installed and authenticated `tvly`: `tvly extract`, `tvly map`, and `tvly crawl`.

When `hwiki` is installed, the role searches local notes first and writes newly sourced findings through `hwiki ai-note`. Otherwise it returns conclusions and source links directly; missing `hwiki` is not unfinished work.

When the daemon finds `hwiki` on its PATH, web research requires a backend that can write notes through that CLI. Routing skips Codex (read-only) and Grok (limited to the domain workspace) in this case, including during fallback. If no allowed backend remains, the service explains why before opening a seat. Without the CLI, Codex can use native web search in its read-only sandbox. An MCP registration alone does not install the CLI.

## Why use specialist-subagents?

| Task | How it works |
| --- | --- |
| Continue work in another client | Shared SQLite ledger and named seats keyed by directory (`cwd`) or subject (`domain`), reusable across MCP clients. |
| Give a specialist a standalone job | [Fresh Mode](#fresh-mode) skips the expert’s past work for one run. Role, tier selection and permissions stay the same. |
| Check which model handled a task | Compare `seat_start.initial_route` with the backend attempts and usage in `task_result`. |
| Manage long sessions | The roster suggests a split at 50% context use. At 80%, the model that finished the task writes a handoff in the original session. |
| Find past results | Finished one-shot seats leave the roster automatically. Look up their reports by run ID. |
| Avoid hitting Codex quotas | Before dispatch, the service checks Codex’s five-hour and weekly usage and lowers its priority as quota runs low. It waits 30 minutes after authentication or subscription failures, or until a known reset time when quota runs out. |
| Set up the service | The service uses the built-in Node.js SQLite and HTTP modules and has no npm runtime dependencies. Install the backend CLIs separately. |
| Improve skills from review feedback | The optional skill loop proposes changes based on difficulties and rework. Review each proposal before enabling it. Roles can use their contracts alone without `hskills` or set `skill_loop: false`. |

## Architecture

<img src="./doc/specialist-flow-en.webp" width="880" alt="MCP clients share persistent specialists through a local daemon, backend routing, and an optional skill loop">

The standard MCP stdio shell forwards to a local HTTP daemon. Persistent identity and records live outside the client process in SQLite; backend changes preserve a seat's records. Claude Code, Codex, Antigravity, OpenCode, and other MCP clients can share the same service.

Use it standalone, or pair it optionally with [HomuraTokido/hskills](https://github.com/HomuraTokido/hskills) for role skill evolution and cross-client rule compilation, and [HomuraTokido/hwiki](https://github.com/HomuraTokido/hwiki) for local knowledge storage, leak-screened search indexing, and hybrid retrieval. Neither companion repository is required for basic dispatch.

## Roles and Backends

### Nine roles in `roles.json`

<table>
  <tr>
    <td align="center"><img src="./assets/roles/leader.png" width="168" alt="leader"><br><b><code>leader</code></b><br><sub>Orchestration</sub></td>
    <td align="center"><img src="./assets/roles/explorer.png" width="168" alt="explorer"><br><b><code>explorer</code></b><br><sub>Read-only investigation</sub></td>
    <td align="center"><img src="./assets/roles/web_researcher.png" width="168" alt="web_researcher"><br><b><code>web_researcher</code></b><br><sub>Web evidence</sub></td>
    <td align="center"><img src="./assets/roles/coder.png" width="168" alt="coder"><br><b><code>coder</code></b><br><sub>Scoped implementation</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="./assets/roles/tester.png" width="168" alt="tester"><br><b><code>tester</code></b><br><sub>Independent verification</sub></td>
    <td align="center"><img src="./assets/roles/librarian.png" width="168" alt="librarian"><br><b><code>librarian</code></b><br><sub>Knowledge curation</sub></td>
    <td align="center"><img src="./assets/roles/refiner.png" width="168" alt="refiner"><br><b><code>refiner</code></b><br><sub>Skill refinement</sub></td>
    <td align="center"><img src="./assets/roles/handyman.png" width="168" alt="handyman"><br><b><code>handyman</code></b><br><sub>One-off tasks</sub></td>
  </tr>
</table>

| Role | Capability (`grant`) | Addressing | Contract |
| --- | --- | --- | --- |
| `explorer` | `read` | Directory (`cwd`) | Read-only investigation of call paths and change boundaries. |
| `web_researcher` | `read`, `web`, `shell` | Subject (`domain`) | Online verification and original-page extraction. |
| [`product`](./dispatch/product.md) | `read` | Directory (`cwd`) or one-shot | On request, turn a user journey into acceptance cases using only user-visible materials. |
| `coder` | `read`, `write`, `shell` | Directory (`cwd`) | Implement the leader's fixed approach. |
| `tester` | `read`, `shell` | Directory (`cwd`) | Independent tests; no source edits. |
| `librarian` | `read`, `write` | Directory (`cwd`) | Curate knowledge notes; automatic local `commit`, optional `sync_remote`. |
| `refiner` | `read`, `write` | Internal dispatch | `skill_refiner: true`; derive role skill candidates from difficulties. |
| `handyman` | `read`, `write`, `shell` | Directory (`cwd`) | General chores outside the specialties. Same-directory calls can resume. `skill_loop: false`. |
| `leader` | `read`, `write`, `shell`, `dispatch` | Directory (`cwd`) | Only `claude / codex / antigravity`; `timeout_minutes: 240`; `skill_loop: false`. |

**When to call Product.** If a user sees “Export complete” but cannot find the file, give `product` the visible steps and messages. It proposes a way to verify that the user can locate the export. You choose which cases to adopt and can ask `tester` to run them. No Product review is required for other tasks.

Adding a role requires `roles/<role>.md`, a matching `roles/<role>.VERSION`, and a `roles.json` entry. Missing contracts or mismatched versions fail startup before binding the port.

**Language note:** `roles/*.md` prompt contracts are intentionally kept unchanged in Chinese as authentic production engineering samples. The Web UI (`?lang=en|zh`), CLI, MCP instructions, `dispatch/*.md`, and `doc/connect.md` default to English. Set `SPECIALIST_SUBAGENTS_LANG=zh` for Chinese mode, or use the header `EN / 中文` toggle. Chinese guides live in `dispatch/zh-CN/` and `doc/connect.zh-CN.md`.

Product uses the initials **PR** on the dashboard unless you supply `assets/roles/product.png`. The eight demo portraits in `assets/roles/<role>.png` were made by the author with `GPT Image 2.5`; the three model personifications in `leader.png` credit [ZipZipPipe](https://space.bilibili.com/4168597). Replace same-name images and refresh the browser; no daemon restart is needed. Portraits and `doc/wall-preview*.webp` screenshots have a separate noncommercial scope outside the root MITNC-1.0 license; see [License](#license), [NOTICE](./NOTICE), and [assets/roles/LICENSE.md](./assets/roles/LICENSE.md).

Code fonts prefer installed Maple Mono CN, or `MapleMono-CN-Regular.ttf` / `MapleMono-CN-Medium.ttf` in `assets/fonts/maple/`, falling back to system monospace. `assets/fonts/maple/*.ttf` is gitignored and absent from a clean clone.

### Execution backends and quota routing

`src/cli-runner.mjs` supports subscription CLIs `codex`, `grok`, `claude`, and Antigravity's `agy`; metered DeepSeek uses `pi` through `src/seat-runner.mjs`. `SPECIALIST_AGY_BIN` overrides `agy`'s path; an explicitly empty or nonexistent override does not fall back.

[presets.json](./presets.json) defines order, `standard` / `max` models, effort, context sizes, compaction, and per-role `best` choices. Current examples: Codex `gpt-6.1-sol`, Antigravity standard `gemini-4-hydrogen-medium`, max `claude-opus-5-5-high`. The wall offers best defaults, a named backend, and lightning (`max`) tier; overrides live in `.data/backend-prefer.json` and `.data/presets.json`. Best defaults prioritize role fit and capability without cost preference; routing still considers health and quota. Web-enabled roles can use Codex native search without opening shell network access. High-threshold Codex compaction (`compact.codex` / `model_context_window`) and pending end-to-end evidence: [doc/impl/compaction.md](./doc/impl/compaction.md).

Before dispatch, `src/presets.mjs` combines `.data/backend-health.sqlite` (read-only legacy `.data/backend-health.json` compatibility when absent) with the latest local Codex rollout 5-hour/weekly quota readings. Authentication/subscription restrictions cool for **30 minutes**; exhausted quota until a known reset (**15-minute fallback** if unknown); startup failures for **5 minutes**. High pressure moves Codex later; explicit user pinning preserves its high-pressure preference unless full or cooling.

Codex usage includes the change in thread totals for this run, including the closing request. An unverifiable change is reported as unknown. The service identifies five-hour and weekly quotas by their reported duration and omits missing windows. Runs with unknown usage still count toward review coverage.

The cost report shows how many runs in each group can be priced. It divides the cost of all priced runs by the number of accepted priced runs. Missing usage or prices leave verdicts intact and contribute to neither side of that calculation. Metered estimates use the recorded amount. API equivalents use the recorded estimate or [list prices](./src/pricing.mjs) for a known model ID. Check your provider's bill for actual charges.

Best defaults start with `presets.json`. Role preferences in `preferences.json` override those defaults. Valid local choices in `.data/presets.json` take precedence for the corresponding roles.

Failure **before work** can fall through to the next backend. Failure **after work** preserves the scene, lists changed files, and stops automatic retry. Exception: a `model_refusal*` safety-filter event allows one fresh session without history to take over, recorded as `takeover`.

For roles with `dispatch`, `cli-runner` mounts this service's MCP and injects `SPECIALIST_CALLER_SEAT` / `SPECIALIST_CALLER_DISPATCH`. The leader sees dispatch/result/verdict tools; ordinary roles cannot delegate further.

## Checkout preferences

An optional `preferences.json` at the repository root supplies process defaults. The three switches default to off when absent. A matching environment variable set to `1` or `0` overrides the file. Restart the affected processes after editing it.

| Field | Behavior |
|---|---|
| `refineByAge` | Enables time-based refinement. Override with `SPECIALIST_SUBAGENTS_REFINE_BY_AGE`. |
| `compactContext` | Reduces the ordinary worker context. Override with `SPECIALIST_SUBAGENTS_COMPACT_CONTEXT`. |
| `windowsUserEnvironmentFallback` | If the default Windows Antigravity CLI uses Gemini and lacks the inherited key, allow it to resolve the key from the current Windows user's environment. Explicit CLI paths and custom endpoints disable this lookup. Override with `SPECIALIST_SUBAGENTS_WINDOWS_USER_ENVIRONMENT_FALLBACK`. Never put a key in this file. |

Set `"language": "zh"` or `"language": "en"` to choose a default for this checkout. `SPECIALIST_SUBAGENTS_LANG` takes precedence.

For example, `{"compactContext": true}` enables only compact context. A malformed file, an unknown key or a non-boolean switch stops loading with an error. The maintenance API `archivePlan(db, { includeLegacy: true })` can additionally identify historical directory seats for roles now addressed by domain. Ordinary archival does not opt in.

### Per-role preferences

Use registered role IDs under `roles` in `preferences.json`. For example, Explorer can keep using its current skill while opting out of automatic refinement.

```json
{
  "roles": {
    "explorer": {
      "preferredBackend": "codex",
      "preferredLevel": "standard",
      "backends": ["codex", "claude", "deepseek"],
      "skillLoop": false,
      "useSkill": true
    }
  }
}
```

- `preferredBackend` and `preferredLevel` set the best default provider and tier (`standard` or `max`). Saved local choices apply per role. Per-run tier overrides and health-based routing still apply.
- `backends` is an ordered, nonempty list of unique providers. It cannot expand the registered role's allowed set. Put `deepseek` last if included because it ends fallback. Settings only offers allowed providers. A previously saved provider that is no longer allowed falls back to an allowed default without discarding the saved tier.
- `skillLoop` controls automatic refinement. Independently, `useSkill` controls whether the standard runner includes the role skill before memory. Omitted fields inherit repository defaults.
- Only these five fields are supported. Preferences cannot replace grants, contracts, commands or arbitrary launch arguments. Restart affected processes after editing preferences. Validate with `node src/role-contract.mjs` before startup.

## Additions-only downstream editions

To inherit every upstream file unchanged, add `PUBLIC_BASE` to the downstream repository. Put the full ID of the imported upstream commit on one line. Standalone projects can omit the file.

- Run `npm run check:shared` to check all paths tracked by the baseline. The same check runs with `npm test` and in CI. Standalone checkouts report that no baseline is configured.
- New files are welcome in any directory. Existing files must keep their paths, contents, types and executable bits. The check examines both the index and the worktree. A local `upstream` checkout also enables a live comparison of upstream state and file bytes.
- The check runs offline. Keep the baseline commit available locally. To update, merge the new upstream revision, resolve any collisions with local additions, point `PUBLIC_BASE` at that upstream revision and stage it with `git add PUBLIC_BASE` before running the check. The pin must be reachable from the imported history and its tree must not contain a downstream marker. Verify the upstream identity when choosing the revision. An offline check cannot authenticate its publisher.

## MCP tools by host and profile

`seat_start` accepts `level: "standard"` or `"max"` for one run. A subsequent dispatch keeps the wall’s global settings. In Settings each model menu always shows the complete catalog, including any saved value currently absent from it. Choose **Custom model…** at the bottom to enter an unlisted model.

After the MCP handshake, Antigravity and non-WSL Codex (Windows native, non-WSL Linux, macOS) omit `task_wait` and refuse cached calls to it. Codex clients running inside Linux WSL keep `task_wait` across `full`, `core`, and Leader when completion notifications are unavailable, while still preferring completion notifications when registration succeeds. Follow `seat_start.next`. Antigravity uses the background CLI wait. Other clients can use `task_wait` when listed.

With `SPECIALIST_SUBAGENTS_CODEX_NOTIFY=1`, the Desktop tools pipe takes priority. On Linux without that pipe, the MCP server can return terminal events to the original loaded thread via the private local Codex App Server socket. This requires a server supporting `turn/start.toolOutput` and the optional Node `ws` module (Debian package `node-ws`). Use a new Desktop thread after updating. A rejected or unconfirmed send never triggers a second attempt.

Two optional policies accept `1` (on) or `0` (off) in the service environment. `SPECIALIST_SUBAGENTS_COMPACT_CONTEXT` reduces ordinary worker context while retaining project rules. `SPECIALIST_SUBAGENTS_REFINE_BY_AGE` also checks low-volume roles every hour. With at least two new difficulties and the oldest at least 14 days old, it can dispatch a refiner and incur model usage. Adjust the thresholds with `SPECIALIST_SUBAGENTS_REFINE_MIN_COUNT` and `SPECIALIST_SUBAGENTS_REFINE_MAX_AGE_DAYS`. Both policies are off by default. Existing five-item batch refinement stays enabled.

Use `node bin/specialist-subagents.mjs rollback <role> --reason "why"` or `skill_rollback` to restore a previous backup. A missing backup blocks restoration. Inspect local edits before using `--force` to override the current file check.

`src/mcp-stdio.mjs` owns no persistent state. At handshake it reads [dispatch/team-leader.md](./dispatch/team-leader.md) as MCP `instructions`; `dispatch_guide` serves the main or role-specific guide on demand. Public tool/CLI names and IDs such as `seat-coder-16` remain stable; a seat denotes a persistent specialist identity.

`seat_start.initial_route` shows the planned backend, model, tier and reasoning effort. Use the same `run` with `task_result` or `task_wait` to check the attempt order and final usage report. Programs that choose their own model return `initial_route: null`.

| Group | Tools | Purpose |
| --- | --- | --- |
| Dispatch and results (4) | `seat_start`, `task_wait`, `task_result`, `task_cancel` | `seat_start` returns seat/run IDs immediately; accepts `cwd`, `domain`, `topic`, named `seat`, and `fork: "context" \| "fresh"`. `task_wait` blocks for the report; `task_result` retrieves it. `task_cancel` ends the process tree, keeping seat and ledger. |
| Roles and seats (7) | `role_list`, `seat_list`, `seat_show`, `seat_rename`, `seat_close`, `seat_merge`, `seat_split` | Live role/backend/quota information; list, inspect, rename, archive, merge with handoff, or split by topic. |
| Verdict and memory (3) | `seat_verdict`, `memory_write`, `memory_read` | `accepted` / `revised` / `rejected`; latter two feed difficulties. Memory: 4000 characters/item, 4096-byte injection budget; `fact` before `lesson` / `note`. |
| Difficulties and evolution (5) | `difficulty_report`, `difficulty_decide`, `candidates`, `candidate_decide`, `skill_rollback` | Inspect/adjudicate evidence; review skill candidate diffs and `enable` / `reject` / `defer` / `supersede`. Hidden and disabled under `--profile core`. |
| Dispatch guide (1) | `dispatch_guide` | Read the leader guide or `dispatch/<role>.md`. |

## Fresh Mode

Choose the role first, then decide whether its history helps. For example, an existing `coder` can do this edit using only the brief and current files. Pass an existing absolute directory to `seat_start`.

```json
{"role":"coder","cwd":"/project","fork":"fresh","task":"Change only the button text in src/Save.tsx from Save to Save draft. Report the changed line."}
```

Use `fork: "fresh"` for self-contained tasks of any size or an independent assessment. The fork keeps the role contract, enabled skill, shared role memory and workspace. It skips the expert’s session, reports, handoffs, expertise and backlog. Files are shared, so avoid overlapping writes. The report stays on record when the fork closes. The original session remains available.

Omit `fork` when previous decisions or research matter. A busy expert automatically forks with history. Set `fork: "context"` to do that even when idle. A first visit to a directory or domain opens a persistent expert with no history. A directory role called without a seat or `cwd` runs once in a temporary directory.

## Core Mechanisms

At 50% context use, the roster suggests splitting the seat. An earlier compaction also triggers this hint. At 80%, the service asks the backend and model that completed the task to write a handoff in the same session. If that session cannot resume, it waits for the next successful task. Each seat writes at most one successful automatic handoff at this threshold. Usage comes from the latest request when available, otherwise from a text estimate. The 60,000-character budget only limits history loading.

When Codex compresses a rollout, the seat can still resume the original thread by ID. Specialist checks the recorded `.jsonl` file and its `.jsonl.zst` sibling, preferring plain text when both exist. Codex manages the files. You do not need to unpack them or edit the ledger.

When a returning expert cannot resume its session, Specialist looks for a registered report, then a report filed under an older task number, then the end of that task's recorded output. It includes a short excerpt with its source and task status alongside any saved notes. This works with older ledgers and leaves the original records untouched. A fresh fork still starts without history.

- **Continuity and forks** (`src/exec.mjs`, `src/closing.mjs`): every run records session resumption, record loading, or fresh creation. Recent records, `SPECIALIST_SEAT_HANDOFF_FILE`, and directory-change summaries accompany tasks. Contract/skill updates appear through `resume-notice.md`. A busy seat or explicit `fork` creates a parallel fork; its records rejoin the parent and it closes. Long tasks travel through `task.md` to avoid command-line limits.
- **Asynchronous process-tree cleanup and orphan adoption** (`src/proc.mjs`): Windows uses asynchronous `taskkill /PID <pid> /T /F`; POSIX terminates process groups without blocking the event loop. Daemon restart adopts still-live recorded processes and completes normal closing.
- **Difficulty exemptions and review gates** (`src/skill-loop.mjs`, `src/expected-traces.mjs`): five difficulties trigger refiner eligibility. `expected_traces` exempts normal outcomes such as tester finding failing code or coder finding no old references. Boundary violations, unexpected errors, and repeated retries feed evidence. Candidate `SKILL.md` reaches the configured skills repository only after human/leader `enable`. Unconfigured `hskills` allows contract-only use; `skill_loop: false` disables per-role refinement.

## Security and Permission Boundaries

### Explicit non-goals and key caveats

- This is local orchestration, not a hosted model service or an OS sandbox. Interactive `start` / `demo` needs an installed, logged-in supported CLI, or `pi` plus `DEEPSEEK_API_KEY`; detection alone does not prove authentication.
- `web_researcher` has shell access; Antigravity paths use `agy --dangerously-skip-permissions`. On Windows these paths have no OS-level write interception, including when `tester` falls back to Antigravity.
- `commit_after_run` roles such as `librarian` stage **all uncommitted changes under their cwd**, including unrelated work.
- Default binding is `127.0.0.1:43130`. Multi-user hosts need `SPECIALIST_SUBAGENTS_TOKEN`; browser origin checks do not authenticate local processes.

### Detailed enforcement and HTTP control-plane rules

`deny_intent: ["write"]` constrains the startup tool allowlist and does not grant `edit` / `write`. A role with `bash` needs sandbox and contract enforcement together: an allowlist cannot constrain every side effect of arbitrary shell commands. The default networking role `web_researcher`, and `tester` on an Antigravity fallback, use shell access and `agy --dangerously-skip-permissions`. Antigravity's Windows sandbox cannot block writes outside `cwd`; these paths rely on the role contract for the no-write boundary, with **no OS-level write interception**.

After a `commit_after_run` role finishes, the service stages and locally commits **all uncommitted changes inside the seat's `cwd`**, not just files from that task. Only staged changes outside `cwd` cause refusal and rollback of this staging operation. Avoid directories containing unfinished manual work for such roles.

Hwiki's own CLI / MCP tools only make local commits, without network synchronization. However, `librarian` defaults to `sync_remote: true`. Explicitly setting `git config --local claude.allowPush true` in the target repository authorizes this service to pull and `git push` before/after librarian work. Hwiki leak screening protects the retrieval index (`document-index`), not file writes or local git commits.

The HTTP control plane validates `Host` against `127.0.0.1`, `localhost`, and `[::1]`. On non-GET/HEAD requests, `Origin`, when present, must exactly match this port's `http://127.0.0.1` or `http://localhost`; `Sec-Fetch-Site` must be `same-origin` / `none` when present. Nonempty JSON bodies require `Content-Type: application/json`; `POST /shutdown` accepts an empty body. Requests larger than 1 MiB return HTTP 413.

`Origin` / `Sec-Fetch-Site` checks stop browser cross-site requests. Without `SPECIALIST_SUBAGENTS_TOKEN`, any local non-browser process omitting these headers can call `/seat/start`, `/presets`, and `/shutdown`, including dispatching shell-capable roles using the current user's CLI login. Set the token on multi-user machines, shared servers, or machines with untrusted local scripts.

With `SPECIALIST_SUBAGENTS_TOKEN` set, every route except `GET /health` requires `Authorization: Bearer <token>`. Set the same value for daemon and CLI / MCP clients, which attach it automatically. Direct wall access and custom HTTP clients must also provide the header. An ordinary browser address bar cannot attach it; use an authenticated local proxy or client.

## CLI Reference

`--help` / `-h` prints full usage. Global `--port <number>` overrides `SPECIALIST_SUBAGENTS_PORT`. `start` supports `--non-interactive` to suppress onboarding prompts and `--reset-onboarding` to clear saved onboarding choices.

```text
node bin/specialist-subagents.mjs <start|status|stop|seats [state]|pool|wait <seat|run> [--timeout s]|refine <role>|mcp|demo>
```

| Command | Behavior |
| --- | --- |
| `start` / `status` / `stop` | Start, inspect, or gracefully stop the local daemon. With a watchdog installed, `stop` allows restart with updated `src/` or `roles.json` within a minute; check active tasks before stopping. |
| `seats [state]` | List seats, optionally filtered by state. |
| `pool` | Shows running tasks and the number of active experts in the last 30 days. An unreachable service reports an unknown pool without blocking. |
| `wait <seat\|run> [--timeout s]` | Wait and print the same result as `task_result`. Default 6 hours, maximum 24; exit codes `0` done, `1` abnormal end, `2` usage error, `3` timeout. |
| `refine <role>` | Request a skill-refinement eligibility check. |
| `mcp` | Thin stdio forwarding shell; `--profile core` hides and disables five skill-refinement tools. Connects to an existing daemon without spawning one. |
| `demo` | Real model dispatch after onboarding checks. |

The pool counts open directory and domain experts that received work in the last 30 days. It excludes hand-off requests, one-shot seats, forks and refiners. Existing integrations can still use the per-role `text` from `GET /pool`. New clients can read `running`, `active_30d` and `summary`.

A finished one-shot seat or a refiner whose review has ended leaves the roster automatically. The service also checks for unused empty seats after 24 hours and retired roles. Running tasks, backlog items, pending hand-offs and pending reviews keep seats open. Inactivity alone does not retire a regular expert. Archived results, reports and verdicts remain accessible by run ID.

When an expert writes a hand-off, the service supplies its expertise, unfinished work, a bounded excerpt of the last successful task report and the corresponding review when available. No access to files outside the project is required. Incomplete hand-offs leave the source seat open. If the next backend cannot load the whole session, a saved hand-off can fill part of the existing history budget. Writing a hand-off skips Git sync, automatic commits and move plans. One-time merge or split documents never replace the receiving seat’s own recovery summary.

## HTTP Routes, Configuration, and Watchdog

### Local HTTP surface

`src/daemon.mjs` binds `127.0.0.1`; authentication/origin rules are detailed [above](#security-and-permission-boundaries). The wall updates incrementally via `/events/wait` long polling.

| Surface | Routes |
| --- | --- |
| Wall and health | `GET /` (HTML monitor wall), `GET /wall` (JSON API), `GET /pool`, `GET /health`, `GET /backend/health`, `GET /assets/<file>`, `POST /shutdown` |
| Seats and dispatch | `GET /roles`, `GET /seats`, `GET /seats/<id>`, `GET /run`, `POST /seat/open`, `POST /seat/bind`, `POST /seat/close`, `POST /seat/record`, `POST /seat/verdict`, `POST /seat/start`, `POST /seat/rename`, `POST /task/cancel`, `POST /seat/merge`, `POST /seat/split` |
| Memory, costs, evolution | `POST /memory/write`, `GET /memory/read`, `GET /costs`, `GET /difficulties`, `POST /difficulties/decide`, `GET /candidates`, `POST /candidates/decide`, `POST /skill-loop/refine`, `GET /reminders` |
| Backends and presets | `GET /backend`, `POST /backend`, `GET /presets`, `POST /presets`, `GET /settings`, `GET /models`, `GET /events`, `GET /events/wait` |

### Environment variables and local files

| Setting | Meaning |
| --- | --- |
| `SPECIALIST_SUBAGENTS_PORT` | Daemon port, default `43130`. |
| `SPECIALIST_SUBAGENTS_LANG` | Overrides the checkout language. Values starting with `zh` enable Chinese. The default is English. Browser `?lang=en\|zh` overrides the daemon default. |
| `SPECIALIST_SUBAGENTS_TOKEN` | Optional Bearer authentication; same value on daemon/clients. |
| `SPECIALIST_AGY_BIN` | Exact `agy` override; without override, home default then PATH. Explicit overrides never fall back. |
| `SPECIALIST_SUBAGENTS_DB` | Ledger path, default `.data/ledger.sqlite3`. |
| `SPECIALIST_SUBAGENTS_MAX_CONCURRENCY` | Default `10`; overflow HTTP 429, no queue. |
| `SPECIALIST_SUBAGENTS_RUNTIME` | `pi` CLI entry, alternative to `.runtime.json` `runtime`. |
| `SPECIALIST_SUBAGENTS_SKILLS` / `SPECIALIST_SUBAGENTS_HSKILLS` | External skills repository: environment first, then `.runtime.json` `skills` / `hskills`. Unset resolves to `null`, without probing personal directories; contracts still work. |
| `.schedules.json` | Gitignored machine-local schedules, checked every minute. |

### Boot watchdog

The OS owns daemon lifetime, preventing client Job Object / cgroup shutdown from ending active seats. Install separately:

- Windows: `pwsh -File tools/install-watchdog.ps1 -Install` registers login entry `specialist-subagents-watchdog.lnk` (use `-Remove` instead of `-Install` to disable it), checks `/health` every minute, and starts an unreachable daemon.
- macOS: `bash tools/install-watchdog.sh` registers a LaunchAgent.
- Linux: `bash tools/install-watchdog-linux.sh --install` registers systemd user service `specialist-subagents-watchdog.service`; `--remove` uninstalls it.

## Tests, Spec Authority, and PRD Acceptance

Spec authority: [doc/PRD.md](./doc/PRD.md) (supersedes `doc/REQUIREMENTS.md`). Only `node tools/prd-check.mjs` determines requirement status; `npm test` runs the portable test suite and does not replace the PRD checker. End-to-end scenarios establish behavior, and component tests locate failures.

Zero-side-effect checks: `node src/role-contract.mjs` checks role contracts without starting the daemon; `node --test "tests/scenarios/*.scenario.mjs"` uses fake backends and temporary test state without model credentials (these do not establish full PRD acceptance).

Eight `LOCAL_ONLY` checks require local evidence: **H-1, H-2** (host config), **H-4, O-2** (host injection/notification), **C-6** (real ledger statistics), **B-2, K-1, K-4** (real knowledge-repository commits/synchronization). A clean clone lacks that evidence and exits **1**, reporting that local-machine evidence is required for these checks. This adds no requirement end state and is separate from portable-test success.

```bash
node src/role-contract.mjs
node --test "tests/scenarios/*.scenario.mjs"
node tools/prd-check.mjs
node --test --test-concurrency=4 "tests/**/*.test.mjs"
```

## License

Code and documentation use [MITNC-1.0](./LICENSE). The author's `GPT Image 2.5` demo portraits (`assets/roles/*.png`) and role portraits visible in `doc/wall-preview*.webp` are outside the scope of the root MITNC-1.0 license and are governed by [assets/roles/LICENSE.md](./assets/roles/LICENSE.md) (see also [NOTICE](./NOTICE)): **noncommercial interface demonstration only**, with character concepts in `leader.png` crediting [ZipZipPipe](https://space.bilibili.com/4168597); replace or remove them for commercial redistribution or repackaging.
