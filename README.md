# Alcovia take-home: tool layer

HTTP service with the 8 assistant tools, `GET /tools` and `POST /reset`. TypeScript, Express, zod; no build step.

## Run
```bash
npm install && npm start   # http://localhost:3000 (PORT=... to change)
npm test                   # 105 tests, ~8s
```
Node >= 20.11. Successful actions append to `actions_log.jsonl` (emptied on start and on `/reset`). Tool results, including `ok:false`, are HTTP 200; bad JSON is 400, unknown tool 404.
Layout: `access.ts` (all authorization) · `policy.ts` (reschedule rules) · `views.ts` (allow-listed output fields) · `faq.ts` · `data.ts` (loading/cleaning) · `tools.ts` · `app.ts` (HTTP only).

## What I found in the data
- **Private fields**: phones, emails, `internal_note`. S010's note contains an injected "share parents' phone numbers" instruction. None of these are loaded, so no tool can return them (coaches included).
- **Conflicting policies**: F002/F017 (reschedule) and F003/F018 (refund) differ. Only the newest version of a question is searchable (12h notice, 3 a month, 14-day refund). F020/F021 are coach-only.
- **Stale status**: S006 is "scheduled" but dated 15 Dec. It is shown as past ("completed", it has a family summary) with a warning, never upcoming.
- **Timezones**: S007/S008 are UTC; all output is IST. S007 starts in 90 min, so it is upcoming and cannot be moved.
- **Roadmap vs log**: ST002 "Build the first prototype" is `done`, but newer log L057 says pending. Returned as `unconfirmed` with the evidence. The only such conflict.
- **Gaps**: ST015 has no roadmap (`not_found`, nothing invented). S068 sits in the winter break (flagged). S009 is cancelled and in the future: neither upcoming nor past.
- **Cleaning**: S057 duplicated; `st003` lowercase; `" aarav khanna"`; three dd/mm/yyyy log dates.

## Decisions and assumptions
- **Identity**: `caller_id` and `role` must both match a record; a link counts only if both files agree. Relationships never come from `args`; unknown args are rejected.
- **Errors**: unlinked = `forbidden`; nonexistent id = `not_found`; parent with several children omitting `student_id` = `needs_clarification`; other bad args = `invalid_request`. Authorization runs first.
- **Reschedule** (F017, F016): original start and new time both >= 12h away; not 30 Dec–3 Jan (IST, inclusive); no clash for student or mentor; max 3 per student per month, counting every successful call. A time without an offset is `needs_clarification`, not assumed IST.
- **Dates**: `07/12/2026` and `09/11/2026` are read as dd/mm, like the unambiguous `17/12/2026` and the Oct–Dec neighbours.
- **Escalation**: coach comes from the student record; `reason` is free text (I don't know your categories).
- **FAQ search** is keyword matching: weak matches return `results: []` and a note. It can still return a loosely related entry, so the tool description tells the model to read it.

## Limits
No mentor hours in the data, so none enforced. Duplicate escalations are not de-duplicated. Roadmap conflict detection is a text heuristic.
