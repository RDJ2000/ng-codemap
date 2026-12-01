# Agent benchmark (demo app, 6 questions)

Real agent runs (Claude Haiku, one run per cell) answering six questions about `examples/taskboard`
(33 files). Rubric: [rubric.md](rubric.md), written before any answer was read. Graded by hand by the
person who built the map, so it is not blind.

Arms: **A** explore the source freely; **B** map only (one Read of the whole map, no source);
**C** map first, then read only the mapped line ranges.

| Question | A explore | B map only (v1) | C map+slices (v1) | B map only (v2) | C map+slices (v2) |
|---|---|---|---|---|---|
| Q1 delete flow (8) | 8 | 7 | 7 | 8 | 7 |
| Q2 rename `dueDate` (8 files) | 8 | 4-8 | 7 | 8 | 8 |
| Q3 who can open /reports (5) | 5 | 2 | 4 | 4.5 | 4 |
| Q4 page reset on filter change (4) | 4 | 3 | 4 | 3.5 | 4 |
| Q5 HTTP endpoints (8) | 8 | 8 | 8 | 8 | 8 |
| Q6 overdue rule (4) | 4 | 1.5 | 4 | 3.5 | 3.5 |
| **Total (37)** | **37 (100%)** | **25.5-29.5 (69-80%)** | **34 (92%)** | **35.5 (96%)** | **34.5 (93%)** |

v2 is the map after four fixes made *in response to the v1 failures on these same questions*:
short function bodies, route `data`, `untracked` writes, and `FIELDS.md` (field usage index).
That is teaching to the test: the v2 gain is real for these questions, but needs held-out
questions to be believed.

Totals over the six questions: tool calls A 41, B v2 8 (about one per run), C v1 96, C v2 67; wall time
A 129s, B v2 128s, C v2 217s. Average reported "subagent tokens" per run: A 65.3k, B v2 74.0k,
C v2 63.9k. Those figures look like final context size plus a large fixed overhead, not billed credits,
so they are not a cost measurement (B carries the whole 10k-token map in context).

Remaining map gaps seen in v2: call arguments (`page.set(1)`: the map shows the write, not the value),
template binding targets (`[class.overdue]`), and relations like "this nav link points to /reports".
