# Scraper Project Relocation Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to execute inline. User explicitly authorized starting this migration; no additional design approval is required.

**Goal:** Move the complete project from `D:\001-vibecoding\scraper` to `D:\project\scraper`, preserving Codex history, project identity, instructions, and memory.

**Architecture:** Prepare and test an offline Python migration tool. After the user exits Codex/ChatGPT, the tool backs up affected metadata, renames the project on the same volume, updates path metadata in a SQLite transaction and atomic text-file writes, and verifies file hashes. Any handled failure restores originals.

**Tech Stack:** Python 3.12 standard library, SQLite, PowerShell launcher.

**Spec:** User migration request in this chat, 2026-10-15; paths and five metadata categories are authoritative.

## Global Constraints

- Move all files, including hidden, ignored, untracked files, `.git`, dependencies, and page snapshots.
- Target must not exist. Never merge or overwrite an existing target.
- Use verified absolute source and target paths; same-volume directory rename, no recursive deletion.
- Preserve conversation IDs, titles, ordering, timestamps, human messages and unrelated projects.
- Rewrite `threads.cwd`, path entries in `threads.sandbox_policy`, `project_roots.path`, session/turn cwd and permission roots, generated environment context, global project roots, matching configuration entries, and matching memory paths.
- Extended Windows paths (`\\?\D:\...`), JSON escaping, case and slash variants must work; sibling directories such as `scraper-other` must not change.
- Never edit live application state. All ChatGPT/Codex applications and CLI processes must exit first.
- Preserve original text bytes for unchanged JSONL records. Back up affected files and SQLite using the SQLite backup API; no sensitive values in logs.
- Do not change the extension's behavior, finish prior pending comment fixes, commit user changes, or upload data.

## Review Focus

- A running desktop/CLI process must block apply without any rename or state modification.
- Metadata rollback must restore the original database, text files, and project path after an injected failure.
- User history mentioning the old path must remain unchanged; generated cwd/permission context must follow the project.
- Unrelated project roots, similarly named sibling paths, identifiers, and configuration settings must be preserved.
- Pre-existing target, symbolic/reparse points, or malformed metadata must fail during preflight.

## Task 1: Migration engine and tests

**Files:** `tools/codex-migration/migrate.py`, `tools/codex-migration/test_migrate.py`.

- [x] Write failing tests for path variants, session metadata versus messages, full-tree moves, SQLite/global/config changes, live-process guard, occupied target, and rollback.
- [x] Run `C:\Python312\python.exe -m unittest discover -s tools/codex-migration -v`; confirm tests fail because migration behavior is absent.
- [x] Implement the engine against temporary directories and real fixture SQLite databases.
- [x] Run the complete migration test suite; expect zero failures. 17 tests pass, including review-driven boundary, escaped JSON and reparse cases.

## Task 2: Real preflight and offline entry point

**Files:** private migration bundle under `~/.codex/migration-tools/`, `docs/PROJECT_HANDOFF.md`.

- [x] Preserve the project's current state and pending work in a portable handoff document.
- [x] Dry-run against the actual metadata, without modifying the live databases or source directory.
- [x] Install the tested bundle and launcher outside the source tree through approved filesystem access. `~/.codex/migration-tools/scraper-20261015/`.
- [x] Verify installed bundle hashes and dry-run results, and verify the real source remains in place.
- [x] Explain the necessary final user action: fully exit applications, run the launcher, reopen Codex after the success report.

## Task 3: Offline apply and verification

- [ ] Offline runner checks processes, destination absence, source identity, metadata validity, and SQLite integrity.
- [ ] Back up original metadata and file hash inventory before modifying anything.
- [ ] Rename the source to the target; compare every file hash and directory entry.
- [ ] Commit metadata updates; verify all operational path fields, session IDs, counts and other data remain valid.
- [ ] Save completion report and backup location; on failure restore original metadata and directory location.

Task 3 can only execute after the application hosting this chat exits. Until its completion report exists, report migration as **prepared**, not complete.
