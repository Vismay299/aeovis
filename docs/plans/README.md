# Plans

> <!-- doc-status -->
> **Status: LIVE.** How this folder works. Read the status header on any plan before acting on it.

This folder is empty apart from this README: every older plan was deleted on 20 December 2026. New work is specified in `features/` (see `features/README.md`), not here.

## Status headers — mandatory

Every document under `docs/`, plus `DESIGN.md` and `PRODUCT.md`, carries a
status header directly under its title:

```
> <!-- doc-status -->
> **Status: LIVE.** <why this is the authority>
```

Three values, and they describe the document's **authority**, not how much of it
shipped:

| Value | Means |
|---|---|
| `LIVE` | This document is currently authoritative. Implement from it. |
| `SUPERSEDED-BY <link>` | A named later document is authoritative instead. Kept for its rationale; do not implement from it. |
| `HISTORICAL` | A record of past work. Not an authority for current decisions. |

This exists because four documents claimed design authority at once with no
supersession markers between them, so "what does the design say" had four
answers and no way to choose. `DESIGN.md` is the live one; the others have
since been deleted.

## Closing an item

A checkbox is not evidence. An item is closed when, **in the same commit**:

1. its box is ticked, and
2. the commit body cites the `file:line` where the change actually lives, and
3. the acceptance criterion was exercised — not read, not reasoned about, run.

If the criterion could not be exercised in the environment at hand, the item is
**blocked with the reason**, not closed. A skip is not a success.

## Purpose

- Capture **why** a change is being made
- Document the chosen approach (not all alternatives)
- List critical files, reusable utilities, and verification steps
- Serve as reference for future work and for onboarding

## Folder Structure & Naming

```
docs/plans/
├── README.md
├── YYYY-MM-DD-large-effort.md                     ← large efforts
└── YYYY-MM-DD-small-feature.md                    ← smaller features
```

### Recommended Conventions

- **Date prefix**: `YYYY-MM-DD-` so plans sort chronologically.
- **Slug**: kebab-case, short but descriptive.
- **Large initiatives**: Use subfolders when it makes sense:
  - `docs/plans/mvp/`
  - `docs/plans/features/`
  - `docs/plans/infra/`
- Keep individual plan files self-contained and actionable.

## Current Plans

None. Open work is tracked in `features/` and in
[`docs/audits/2026-10-16/REPAIR-BACKLOG.md`](../audits/2026-10-16/REPAIR-BACKLOG.md).

## How to Create a New Plan

1. Create a new file using the naming convention above.
2. Include these sections (adapt as needed):
   - Context
   - Current State / Relevant Code
   - Recommended Approach
   - Critical Files to Modify
   - Existing Utilities to Reuse
   - Detailed Changes / Steps
   - Verification
3. Reference this README so others know the format.

## Related Documentation

- Feature specs and their build status: `../../features/README.md`
- See also the root `README.md` for getting started.

---

*This structure is designed to grow as more plans (big and small) are created.*
