# Using handyman (caller guide)

The service contract is `roles/handyman.md`. Shared rules: `dispatch_guide` without `role`.

## When to dispatch

- Eliminate specialist roles first: explorer for repository facts, web_researcher for external research, product for user-facing acceptance cases, coder for approved implementation, tester for independent verification, librarian for Hwiki. Use handyman only when none applies.
- For general chores such as sorting files from a manifest, use `fork: "fresh"` if the job stands alone. A `cwd` normally reuses that directory's handyman. For a self-contained code change, use `coder` with `fork: "fresh"`.

## Required brief (do not dispatch with gaps)

- `cwd`: absolute working directory. Omit it for a one-shot run in a temporary service directory. Fresh Mode keeps access to the same workspace.
- The result and a one-sentence completion criterion.
- Allowed read/write paths and prohibited paths. Handyman deletes nothing: specify the destination directory for anything to move.

## After delivery

- Delivery states actions, changed paths, and unfinished work; it is not acceptance. The lead inspects important results or asks tester.
- For an independent website check, dispatch `tester` and include the URL and observable success criterion.
