# TravPlan days and map — slice 2: drop a booking

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use `- [ ]`.

**Goal:** A booking mail, PDF or pasted text dropped on the plan (header or a day) is read by the
existing parsers and lands on the right night or journey on its own, or after one question.

**Architecture:** Three pure modules under `pages/TravPlan/drop/` (read, match, assign) and one
dialog. Reading is lifted out of `ImportPanel.tsx` unchanged so both share it. Assignment is a list
of existing plan operations plus its inverse, run as one step with one undo toast.

**Tech Stack:** React 19, Vitest, existing `PlanOperation`s (contract unchanged).

**Spec:** `docs/superpowers/specs/2026-11-28-travplan-days-and-map-design.md` §4.5, §7.4.

## Global Constraints

- Contract unchanged; no new server operation. (A server `batch` operation would make the step
  atomic: open point for the coordinator, not this slice.)
- DE/EN parity; ui components only (`Button`, `Dialog`, `Input`, `TextArea`, `Field`); no `\d+px`;
  short copy; 800-line limit; act ratchet.
- No third-party transfer beyond today's parser path (the AI switch and its notice stay as they are).
- The server undoes only its latest change, so a multi-op step is undone by the inverse ops.

## Review Focus

1. A booking whose dates collide with a fixed (booked or pinned) later place → conflict, nothing
   written, question shown.
2. A booking with the same reference as one in the plan → "aktualisieren", never a second copy.
3. A drop on a journey that holds a placeholder → `replace_placeholder`, id kept.
4. Parser failure / nothing read → the reason is shown in the dialog, the dialog stays open.
5. A partial write (op 2 of 3 fails) → the inverse of what was written runs, error shown.

---

### Task 1: `drop/readBooking.ts` — reading lifted out of ImportPanel

**Files:** create `drop/readBooking.ts`; modify `ImportPanel.tsx` to call it; test
`drop/__tests__/readBooking.test.ts`.

**Produces:** `readBooking(input: {file: File | null; text: string; domain: "auto" | "ferry";
useAI: boolean; retain: boolean; plan: PlanView}): Promise<{drafts: PlanBooking[]; note: string |
null}>` — `note` is the `ferryNone.*` key suffix when nothing was read. Throws on transport errors.

- [ ] Tests: pasted text posts `/parse-email` with the X-TravPlan headers and returns drafts;
      a .pdf posts `/parse-pdf`; a file over 20 MB throws; ferry text with no crossing gives the
      reason note.
- [ ] Move the body of `ImportPanel.parse` into it; ImportPanel keeps its UI. Existing ImportPanel
      tests stay green.

### Task 2: `drop/matchBooking.ts` — where does it belong

**Produces:**
```ts
type DropTarget = { kind: "night"; stationId: string } | { kind: "stage"; stageId: string };
interface Match { target: DropTarget; score: number }
type MatchVerdict =
  | { kind: "duplicate"; bookingId: string }
  | { kind: "sure"; match: Match }
  | { kind: "ask"; best: Match; others: Match[] }
  | { kind: "none" };
matchBooking(state, schedule, booking, hint?: DropTarget | null): MatchVerdict
```
Rules (weights documented in code): lodging kinds (`hotel`) look at nights except start and home;
transport kinds (flight, ferry, rail, bus, cruise) look at stages. Day equal to arrival / departure
+3, inside the stay or ±1 day +1, otherwise excluded. Place name (booking place/city/title vs
station title and place name, case- and accent-free containment) +2 each end. Mode equal +1.
Hint +1.5. "sure" when best ≥ 5 and ahead of the next by ≥ 2; "ask" when best ≥ 2.5; else "none".
Same non-empty `reference` as an existing non-placeholder booking → duplicate first.

- [ ] Tests: ferry Genua→Palermo on day 1 matches the Genua→Palermo stage "sure"; a hotel in
      Palermo on day 3 matches the Palermo night; two equal candidates → "ask"; the hint breaks a
      tie into "sure"; a date outside the trip → "none"; same reference → "duplicate".

### Task 3: `drop/assignBooking.ts` — the ops and their inverse

**Produces:** `assignBooking(state, schedule, booking, target): {ops: PlanOperation[]; undo:
PlanOperation[]; conflict: string | null}`.
- Stage: booking gets `stageId`; when the stage holds a placeholder → `replace_placeholder` with the
  placeholder's id, else `upsert bookings`. Stage upsert: `bookingId`, `mode` from kind
  (ferry/rail/flight, others keep), `departDay` = booking.day, `departTime` = booking.time,
  `overnight` when arrivalDay > day.
- Night: `upsert bookings`, station upsert with `night: {kind:"booked", bookingId}`, `nights` =
  endDay − day when both are known, `pinnedDay` = day unless the schedule already arrives that day.
  Conflict: a later booked or pinned station whose arrival would be before the new departure →
  `conflict` = that station's title, `ops` empty.
- Undo: the previous station/stage records upserted back, then the booking removed (or the
  placeholder's previous record upserted back).

- [ ] Tests for each branch above, including the conflict and the placeholder.

### Task 4: one step, one undo — `ctx.runStep`

**Files:** `planContext.ts`, `PlanContent.tsx`, `useMutationUndoToast.ts`.

**Produces:** `runStep(ops, undo, label): Promise<boolean>` on `PlanCtx`. Runs ops in order; on a
failure runs the inverse of the ops already written and returns false. The generic "Gespeichert"
toast is held while a step runs; afterwards one `toast.undoable({label})` whose undo runs `undo`.

- [ ] Test (`useMutationUndoToast`): a held mutation id shows no toast.

### Task 5: `drop/BookingDropDialog.tsx` and the targets

- Drop zone (drag and drop + file `Input` + paste `TextArea`), AI checkbox with the existing
  cloud/local notice, "Lesen". A hint on a ferry stage reads as ferry.
- Each draft in turn: sure → `runStep`, toast "{{title}} zugeordnet"; ask → "Gehört das zu
  {{target}}?" [Ja] [Anderer Abschnitt ▾] [Nur ablegen]; none → [Nur ablegen] (opens the booking
  editor as today); duplicate → [Aktualisieren] (`upsert` with the old id); conflict → the reason.
- Header "Buchung ablegen" opens it (no hint). `DayCard`: the night line and each journey line get
  a "Buchung" button (hint), and the card accepts a dropped file (hint = its night).

- [ ] Component test: dropping text with a mocked reader assigns the sure match and shows the
      toast; the ask path shows the question and "Ja" assigns.
- [ ] Browser look at 1366/820 with a real ferry mail on the preview.

### Task 6: finish

- [ ] tsc, eslint, prettier, TravPlan suites, check:size; Codex review of the slice diff; push to
      forgejo; message the coordinator about the `batch` operation; report to the owner.

## Open — waiting on the server

- `batch` operation accepted by the coordinator (2026-11-29): `{type:"batch", operations}`, 1–10
  ops, one mutation, undo restores the pre-batch state; branch `feat/travplan-batch-op`, min server
  2.8.0-rc.54. When it lands, `makeRunStep` sends one batch and undoes through the server's `undo`;
  `runSteps`' client-side inverse stays only as the fallback for older servers.
