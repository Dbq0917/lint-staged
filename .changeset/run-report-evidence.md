---
lint-staged: minor
---

Each run now leaves a JSON report under `.git/lint-staged/run-report-<runId>.json`, recording every spawned command grouped by configuration, glob and command. Each entry includes the command, the files it ran against, its duration and its outcome (`success`, `failed`, `killed`, or `spawn-error`), including runs that block the commit. The report is written only after the full cleanup chain has finished, lives outside the worktree and the backup stash, and write failures never change the run outcome.
