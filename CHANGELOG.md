# Changelog

**English · [简体中文](./CHANGELOG.zh-CN.md)** · [README](./README.md)

## [0.3.0](https://github.com/HomuraTokido/specialist-subagents/releases/tag/v0.3.0) — 2026-12-27

### Added

- Downstream editions can pin `PUBLIC_BASE` and run `npm run check:shared` to verify that every upstream path is preserved.
- Configure preferred providers and tiers, provider limits, automatic refinement and skill inclusion per role in `preferences.json`. Settings and dispatch honor the same provider limits.
- Ask the new read-only [Product](./dispatch/product.md) role (1.1.0) to turn user-visible steps into acceptance cases. You choose which cases to adopt.
- Web Researcher 1.4.3 checks original footage, offer terms and measurement conditions.
- Optional `preferences.json` controls worker context, refinement and Windows user environment recovery.
- Choose the tier for a single run or select a model from the full catalog, with a separate custom entry.
- Use native Codex search for web roles, optional time-based refinement, compact context and manual rollback.
- Use host-specific completion notifications or background waits on Codex and Antigravity. When notifications are enabled, Codex Desktop over SSH can wake the originating Linux thread through the local app server if the thread is still loaded.
- On Windows use `-Install` to create a headless login shortcut or `-Remove` to disable it.

### Changed

- Code and documentation previously under MIT now use [MIT + NO CLAUDE (MITNC-1.0)](./LICENSE). See [NOTICE](./NOTICE) for separate asset terms.
- New and resumed Codex workers use the same built-in note about the scope of interactive-session instructions.
- The roster reuses split hints for unchanged session files. A new context limit or file update refreshes the hint.
- `web_researcher` now lists the shell access already used for web tools. The tool allowlist is unchanged.

### Fixed

- Codex can resume the original thread from a valid compressed `.jsonl.zst` rollout when the plain `.jsonl` file is gone. Split hints and automatic handoffs also recognize compressed sessions.
- If the original session cannot be resumed, a new session can use a limited excerpt from a saved report or the run ledger. The excerpt identifies the source and run ID. Fresh forks skip this history.
- Missing usage from the final backend keeps a run out of priced totals.
- Windows recovery hints recognize the login shortcut and show `-Install`. Web research checks whether Hwiki write-back is needed before choosing a backend.
- Recovery reconciles incomplete runs and persisted cancellations, checks worker start times and resumes the actual hand-off model. Wait hints use the dispatched run ID.
- Codex fallback usage retains its own price. Disabled skills are withdrawn on resume, and Codex effort restrictions also apply when saving settings.
- Grok discovery now agrees across setup, model lists and dispatch. HTTP requests above 1 MiB return 413.
- Test runs require an explicit `--real` for live scenarios. The downstream check verifies the index and imported history, including the baseline marker.
- On Linux, run `bash tools/install-watchdog-linux.sh --install` to install the watchdog. Paths containing spaces work, and a failed unit check preserves the prior file.
- Cost reports show pricing coverage and exclude unpriced runs from the cost per accepted run. Resolved Claude 5.5 and Gemini model IDs include supported reasoning variants.
- The roster now suggests splitting an Antigravity seat after a completed `CHECKPOINT`, even when context usage drops below 50%.

### Upgrading from 0.2.0

Keep your data directory and any local `preferences.json`. Update the checkout, restart the daemon between tasks and reconnect each MCP client. The new preferences file is optional. Downstream editions should follow their own update instructions.

## [0.2.0](https://github.com/HomuraTokido/specialist-subagents/releases/tag/v0.2.0) — 2026-12-16

### Added

- `seat_start.initial_route` shows the planned backend, model, tier and reasoning effort. Use the same run ID with `task_result` or `task_wait` to see which backends were tried and check the final usage report.
- `pool` and `GET /pool` show running tasks and experts active in the last 30 days. The API keeps the existing `text` field and adds `running`, `active_30d` and `summary`.

### Changed

- At 50% context use, the roster suggests splitting the seat. Earlier compaction also triggers the hint. At 80%, the backend and model that finished the task write a handoff in the same session. If the session cannot resume, the service checks again after the next successful task.
- The 60,000-character limit now applies only to loading history. Reaching it no longer starts a handoff.
- Finished one-shot seats and refiners with completed reviews leave the roster automatically. The service also checks for empty seats unused for 24 hours and retired roles. Unfinished work or pending reviews keep seats open. You can still retrieve archived reports and verdicts by run ID.

### Fixed

- Codex usage counts only the tokens added by each run, including its closing request. Reports distinguish weekly and five-hour quotas by duration and list unverifiable usage separately from cost totals.
- A seat writes at most one successful automatic handoff at the 80% threshold. Writing it skips Git sync, automatic commits and file moves.
- Read-only workers get the report excerpt and review they need for a handoff when available. Recovery uses the seat’s own summary and keeps one-time merge or split notes within the existing history budget.
- The MCP server now reports the version from `package.json` during initialization.

### Upgrading from 0.1.0

Let active tasks finish before restarting the daemon. Restart the MCP server in each client to load the new version. If you use one-shot seats, keep the run ID returned by `seat_start` to look up the result after archival.

## [0.1.0](https://github.com/HomuraTokido/specialist-subagents/releases/tag/v0.1.0) — 2026-12-12

The first public release introduced persistent seats shared across MCP clients, multi-backend dispatch, a local role dashboard and an optional workflow for turning reviewed feedback into skills.
