/**
 * Response projections. Every object leaving the service is built here from an explicit
 * allow-list of fields, so adding a field to the data can never leak it by accident.
 */
import type { Faq, Roadmap, ProgressLog, Session, Student } from "./data";
import { inWinterBreak, WINTER_BREAK } from "./policy";
import { toIST } from "./time";

export const studentView = (s: Student) => ({ student_id: s.id, name: s.name, grade: s.grade, coach_id: s.coachId, status: s.status });

/**
 * A session still marked "scheduled" whose start time has passed is stale (S006 in the data).
 * We do not know for sure it happened, so: "completed" only if the family summary proves it,
 * otherwise "unconfirmed".
 */
export function effectiveStatus(s: Session, nowMs: number): string {
  if (s.status === "scheduled" && s.startMs < nowMs) return s.summary ? "completed" : "unconfirmed";
  return s.status;
}

export type Bucket = "upcoming" | "past" | "other";
export function bucketOf(s: Session, nowMs: number): Bucket {
  if (s.startMs < nowMs) return "past";
  return s.status === "scheduled" ? "upcoming" : "other"; // a cancelled future session is neither
}

export function sessionView(s: Session, nowMs: number) {
  const warnings: string[] = [];
  if (s.status === "scheduled" && s.startMs < nowMs) {
    warnings.push("Recorded as 'scheduled' but the start time has passed; the record was not updated.");
  }
  if (s.status === "scheduled" && inWinterBreak(s.startMs)) {
    warnings.push(`This session falls inside the winter break (${WINTER_BREAK.from} to ${WINTER_BREAK.to}, FAQ F016) when no sessions run. Confirm with the coach.`);
  }
  return {
    session_id: s.id,
    student_id: s.studentId,
    type: s.type,
    mentor_name: s.mentorName,
    start: toIST(s.startMs),
    duration_min: s.durationMin,
    status: effectiveStatus(s, nowMs),
    summary: s.summary,
    ...(warnings.length ? { warnings } : {}),
  };
}

export const progressView = (l: ProgressLog) => ({ log_id: l.id, student_id: l.studentId, date: l.date, text: l.text });
export const faqView = (f: Faq) => ({ faq_id: f.id, question: f.question, answer: f.answer, updated_at: f.updatedAt });

/**
 * Roadmap statuses can be stale. If a progress log written AFTER the roadmap's updated_at says a
 * "done" milestone is still pending (ST002 "Build the first prototype"), we do not present it as
 * done: status becomes "unconfirmed" and the recorded value and the evidence are included.
 */
const PENDING = /\b(pending|not (yet )?(submitted|done|complete|completed|finished))\b/i;

export function roadmapView(r: Roadmap, logs: ProgressLog[]) {
  const newer = logs.filter((l) => l.studentId === r.studentId && l.date > r.updatedAt);
  return {
    student_id: r.studentId,
    updated_at: r.updatedAt,
    goals: r.goals.map((g) => ({
      goal_id: g.id,
      title: g.title,
      milestones: g.milestones.map((m) => {
        const base = { milestone_id: m.id, title: m.title, status: m.status, due_date: m.dueDate };
        const contradiction = m.status === "done" ? newer.find((l) => l.text.toLowerCase().includes(m.title.toLowerCase()) && PENDING.test(l.text)) : undefined;
        if (!contradiction) return base;
        return {
          ...base,
          status: "unconfirmed",
          recorded_status: m.status,
          note: `The roadmap says done, but progress log ${contradiction.id} (${contradiction.date}) is newer and says it is still pending. Do not report this as done; ask the coach to confirm.`,
        };
      }),
    })),
  };
}
