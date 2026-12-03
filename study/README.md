# Study plan format

Write a JSON document matching `plan.schema.json` into the configured `in-arrivo` directory. Use `schema: "hub.study-plan/1"`, a stable plan `id`, and increment the integer `version` for a revision. Keep subject, thread, phase, day, block and step ids stable when the corresponding item remains the same.

IDs start with an ASCII letter or digit and contain at most 64 ASCII letters, digits, dots, underscores or hyphens. For example, `C01.f.1` is valid.

Declare subjects, their threads, optional phases and method reminders. Each day has a subject, title, thread ids, recall day ids, kind, blocks and a check. Give each step a small actionable text and estimated minutes whenever possible; a step may also have a file path relative to a configured material folder, with an optional page number. A day may list `materials`: files to keep open for the whole day, each `{ path, page?, label? }` with `path` relative to a configured material folder (never absolute), an optional positive `page`, and an optional short `label` (without it Hub shows the file name without `.pdf`). A day's optional minutes estimate is a fallback only when none of its steps has minutes; Hub divides it equally among the steps. Do not mix estimated and unestimated steps in a day: once any step has minutes, the day estimate is ignored and unestimated steps remain missing. Minutes include active reading, exercises, correction and planned review; they are not a date or deadline.

Writing rules for the plan author:

- A block is a concrete goal of about 25 to 30 minutes of work, estimated on its steps. Split long activities at sensible stopping points, never mid-exercise.
- `days` are authoring order and subject grouping, not a schedule. Hub computes study days from availability; do not size authoring days to fit a budget.
- A step is one action the owner does and can tick. Do not write a step for a thing to look at or keep open.
- Files to keep open for the day go in the day's `materials`, never in a block of their own (no block titled "Materiali"). A step that points at one place in a file keeps its own `file` and `page`; Hub lists each step file in "Da aprire" too, once.
- Warnings and cross-references (an exercise that coincides with another, errata) go in the day's `check` or in a step's text, and only when they change what to do. Never write one as a step of its own.
- Give `minutes` per step whenever the source allows it.

If the plan declares phases, every day must name its `phase` by id. If it declares no phases, omit `phase` from every day. Phase mixes are suggestions keyed by subject id; the owner controls the active mix. Do not add `g` or dates to days: Hub computes G numbers from the current order. The deadline is the owner's setting in Hub, not plan content; never write a deadline or target date in the plan JSON.

For a long plan, write a folder in `in-arrivo` containing `plan.json` with the header (all plan fields except `days`) and `days-*.json` files, each containing an array of days. Hub reads the chunks in filename order. A single JSON file with the full plan remains valid.

Before revising an active plan, read `stato/<planId>.json` when it exists. Preserve ids for retained work and do not invent completion times. Split each block flagged `da dividere` into new blocks with new ids, moving its steps without renaming their ids; this keeps their progress. The state lists open step ids, completion and actual completion time per day, completed focus minutes per day, notes, thread autonomy, subject states and progress whose ids were removed. Completed step ids can be inferred from the plan and open steps.

The JSON Schema describes the document's structure. Hub additionally checks uniqueness and cross-references, including subjects, threads, recall days and phases; validation errors identify the location and reason.
