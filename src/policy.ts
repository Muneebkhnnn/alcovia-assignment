/**
 * Business rules for rescheduling, in one place. Values come from the CURRENT FAQ entries
 * (the data also holds superseded versions of the same policy, see README):
 *   F017 (2026-09-01): >= 12 hours' notice, max 3 reschedules per student per month
 *   F016 (2026-11-15): no sessions 30 Dec - 3 Jan
 */
import { fail } from "./errors";
import type { Session } from "./data";
import type { Store } from "./store";
import { HOUR_MS, MINUTE_MS, istDate, istMonth, toIST } from "./time";

export const MIN_NOTICE_HOURS = 12;
export const MAX_RESCHEDULES_PER_MONTH = 3;
export const WINTER_BREAK = { from: "2026-12-30", to: "2027-01-03" }; // inclusive, IST dates

export const inWinterBreak = (ms: number): boolean => {
  const d = istDate(ms);
  return d >= WINTER_BREAK.from && d <= WINTER_BREAK.to;
};

const overlaps = (aStart: number, aDurMin: number, bStart: number, bDurMin: number): boolean =>
  aStart < bStart + bDurMin * MINUTE_MS && bStart < aStart + aDurMin * MINUTE_MS;

const hoursUntil = (ms: number, now: number): string => (Math.abs(ms - now) / HOUR_MS).toFixed(1);

/** Throws invalid_request with a model-readable reason unless `session` may move to `newStartMs`. */
export function assertCanReschedule(store: Store, session: Session, newStartMs: number): void {
  const now = store.nowMs;
  const refuse = (why: string): never => fail("invalid_request", `Cannot reschedule ${session.id}: ${why}`);

  if (session.status === "cancelled") refuse("the session is cancelled.");
  if (session.status === "completed") refuse("the session has already taken place.");
  if (session.status !== "scheduled") refuse(`its status is '${session.status}', only scheduled sessions can move.`);
  if (session.startMs <= now) refuse("its start time has already passed.");
  if (newStartMs === session.startMs) refuse("it is already at that time.");

  const noticeMs = session.startMs - now;
  if (noticeMs < MIN_NOTICE_HOURS * HOUR_MS) {
    refuse(`it starts in ${hoursUntil(session.startMs, now)} hours and rescheduling needs at least ${MIN_NOTICE_HOURS} hours' notice. The family can ask their coach (escalate_to_coach).`);
  }
  if (newStartMs <= now) refuse("the new time is in the past.");
  if (newStartMs - now < MIN_NOTICE_HOURS * HOUR_MS) {
    refuse(`the new time is only ${hoursUntil(newStartMs, now)} hours away; it must be at least ${MIN_NOTICE_HOURS} hours from now.`);
  }
  if (inWinterBreak(newStartMs)) {
    refuse(`there are no sessions during the winter break (${WINTER_BREAK.from} to ${WINTER_BREAK.to}). Pick a date outside it.`);
  }

  const others = store.data.sessions.filter((s) => s.id !== session.id && s.status === "scheduled");
  const clash = (s: Session) => overlaps(newStartMs, session.durationMin, s.startMs, s.durationMin);
  const ownClash = others.find((s) => s.studentId === session.studentId && clash(s));
  if (ownClash) refuse(`the student already has session ${ownClash.id} at ${toIST(ownClash.startMs)}, which overlaps the new time.`);
  if (others.some((s) => s.mentorId === session.mentorId && clash(s))) refuse("the mentor is already booked at that time. Try another time.");

  const month = istMonth(now);
  const used = store.actions.filter((a) => a.action === "reschedule_session" && a.student_id === session.studentId && a.at.startsWith(month)).length;
  if (used >= MAX_RESCHEDULES_PER_MONTH) {
    refuse(`this student has already rescheduled ${used} sessions this month (limit ${MAX_RESCHEDULES_PER_MONTH}). The family can ask their coach (escalate_to_coach).`);
  }
}
