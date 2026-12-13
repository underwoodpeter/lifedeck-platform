# CLAUDE.md

@AGENTS.md

`AGENTS.md` (imported above, so Claude Code loads it automatically at the start of every session) is the canonical development guide for this repository: architecture, commands, testing, DCP, and safety guardrails. Edit `AGENTS.md`, not this file, when project guidance changes.

## Claude-specific notes

- **Memory.** Claude Code uses its own per-project auto-memory (its `MEMORY.md` index is loaded at session start) in place of the `development/memory/` directory described in `AGENTS.md`. Keep using it; don't create or commit a `development/memory/` copy.
- **DCP** is a single authorization for the full workflow in `AGENTS.md` → *DCP*. Documentation-only changes are committed (`git commit -s`) and pushed without an AWS deployment.
- **SP** is a single authorization for the sync in `AGENTS.md` → *SP (Sync Public)*.
