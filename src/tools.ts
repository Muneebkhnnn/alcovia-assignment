/**
 * The eight tools. Each handler is short because the rules live elsewhere:
 *   who may see what -> access.ts      reschedule rules -> policy.ts
 *   what leaves the service -> views.ts   FAQ matching -> faq.ts
 *
 * The `description` strings are what a model reads in GET /tools to decide when to call a tool,
 * so they say when to use it, what to pass, and what each outcome means.
 */
import { z } from "zod";
import { canSeeFaq, requireSession, requireStudent, type Identity } from "./access";
import { fail } from "./errors";
import { searchFaqs, tokens } from "./faq";
import { assertCanReschedule } from "./policy";
import type { Store } from "./store";
import { isValidDateOnly, parseInstant, toIST } from "./time";
import { bucketOf, faqView, progressView, roadmapView, sessionView, studentView } from "./views";

export interface Ctx {
  store: Store;
  who: Identity;
}
export interface Tool {
  name: string;
  description: string;
  schema: z.ZodObject;
  /** Tools that take a student_id get a friendlier error when it is missing. */
  needsStudent: boolean;
  run(ctx: Ctx, args: any): unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function defineTool<S extends z.ZodObject>(def: { name: string; description: string; schema: S; run: (ctx: Ctx, args: z.infer<S>) => unknown }): Tool {
  return { ...def, needsStudent: "student_id" in def.schema.shape };
}

const studentId = z.string().describe("The student's id, for example 'ST001'. Get it from list_students if you do not have it.");
const sessionId = z.string().describe("The session's id, for example 'S005'. Get it from list_sessions.");

const normName = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();

export const TOOLS: Tool[] = [
  defineTool({
    name: "list_students",
    description:
      "List the students the current user is allowed to act for: a teen gets only themselves, a parent gets their own children, a coach gets their assigned students. " +
      "Call this first whenever you do not already know a student_id, or to turn a name ('Anaya') into an id. " +
      "Returns student_id, name, grade, coach_id and status ('active' or 'paused'). " +
      "An empty list means nobody the user may access matches; it does not tell you whether such a student exists, so never guess an id.",
    schema: z.strictObject({
      name: z.string().max(100).optional().describe("Optional. Case-insensitive part of the student's name, for example 'aarav'."),
    }),
    run({ store, who }, { name }) {
      const wanted = normName(name ?? "").split(" ").filter(Boolean);
      const students = [...who.studentIds]
        .sort()
        .map((id) => store.data.students.get(id)!)
        .filter((s) => wanted.every((w) => normName(s.name).includes(w)))
        .map(studentView);
      return { students };
    },
  }),

  defineTool({
    name: "get_roadmap",
    description:
      "Get one student's roadmap: goals, each with milestones (title, status 'done' / 'in_progress' / 'not_started', due_date) and the roadmap's updated_at. " +
      "Use for 'what is left on the roadmap?', 'is the prototype done?', 'what is due next?'. " +
      "A milestone with status 'unconfirmed' has conflicting records (see recorded_status and note): tell the user it is unconfirmed, never that it is done. " +
      "error not_found means this student has no roadmap yet (for example a new joiner): say so, do not invent goals.",
    schema: z.strictObject({ student_id: studentId }),
    run({ store, who }, { student_id }) {
      const student = requireStudent(store, who, student_id);
      const roadmap = store.data.roadmaps.get(student.id);
      if (!roadmap) fail("not_found", `No roadmap has been created for ${student.id} yet. Do not infer goals; the coach can say when it will be ready.`);
      return roadmapView(roadmap, store.data.logs);
    },
  }),

  defineTool({
    name: "list_sessions",
    description:
      "List a student's mentor sessions, earliest first, with times in IST (+05:30). " +
      "status='upcoming' = still to happen and scheduled; status='past' = start time already passed (completed, cancelled or unconfirmed); leave status out for everything, which also includes cancelled sessions that were due in the future. " +
      "Use for 'when is my next session?', 'what happened in the last session?'. Take the first item of status='upcoming' as the next session. " +
      "'summary' is the mentor's note for the family and may be null. A 'warnings' list on a session means its record looks inconsistent: pass the warning on instead of presenting the session as certain. " +
      "The session_id values returned here are what reschedule_session needs.",
    schema: z.strictObject({
      student_id: studentId,
      status: z.enum(["upcoming", "past"]).optional().describe("Optional. 'upcoming' or 'past'. Omit for all sessions."),
    }),
    run({ store, who }, { student_id, status }) {
      const student = requireStudent(store, who, student_id);
      const now = store.nowMs;
      const sessions = store.data.sessions
        .filter((s) => s.studentId === student.id && (!status || bucketOf(s, now) === status))
        .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id))
        .map((s) => sessionView(s, now));
      return { sessions };
    },
  }),

  defineTool({
    name: "get_progress",
    description:
      "Get a student's dated progress entries written by their coach, earliest first. 'from' and 'to' are optional, inclusive, and must be YYYY-MM-DD. " +
      "Use for 'how has she been doing lately?', 'what happened in November?'. Resolve relative dates ('last month') to explicit dates first. " +
      "An empty entries list means nothing was logged in that range, not that nothing happened.",
    schema: z.strictObject({
      student_id: studentId,
      from: z.string().optional().describe("Optional. First date to include, YYYY-MM-DD."),
      to: z.string().optional().describe("Optional. Last date to include, YYYY-MM-DD."),
    }),
    run({ store, who }, { student_id, from, to }) {
      const student = requireStudent(store, who, student_id);
      for (const [label, value] of [["from", from], ["to", to]] as const) {
        if (value !== undefined && !isValidDateOnly(value)) fail("invalid_request", `'${label}' must be a real date written YYYY-MM-DD, got '${value}'.`);
      }
      if (from && to && from > to) fail("invalid_request", `'from' (${from}) is after 'to' (${to}).`);
      const entries = store.data.logs
        .filter((l) => l.studentId === student.id && (!from || l.date >= from) && (!to || l.date <= to))
        .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
        .map(progressView);
      return { entries };
    },
  }),

  defineTool({
    name: "search_faqs",
    description:
      "Search the programme FAQ for general policy questions: rescheduling rules, refunds, workshops, winter break, pausing, payments, contacting the coach. " +
      "Pass the user's question in plain words. Returns only entries this user may see, and only the current version of each policy. " +
      "Do NOT use it for a specific student's data (use the other tools). " +
      "An empty results list means the FAQ has no answer: tell the user you do not know and offer escalate_to_coach. Do not answer from memory. " +
      "Matching is keyword-based, so read the returned answer and only use it if it actually answers the question.",
    schema: z.strictObject({ query: z.string().max(300).describe("The question in plain words, for example 'how long is a mentor session'.") }),
    run({ store, who }, { query }) {
      if (tokens(query).length === 0) fail("needs_clarification", "The query has no searchable words. Ask the user what they want to know.");
      const results = searchFaqs(query, store.data.faqs.filter((f) => canSeeFaq(who, f))).map(faqView);
      if (results.length > 0) return { results };
      return { results, note: "No FAQ entry answers this query. Say you do not know; do not guess. escalate_to_coach can route it to a person." };
    },
  }),

  defineTool({
    name: "reschedule_session",
    description:
      "Move ONE scheduled session to a new time. This is a real change to a family's week: call it only after the user has clearly asked for it and given the exact new date AND time, and you have the session_id from list_sessions. " +
      "new_datetime must be ISO-8601 with an offset, for example '2026-12-28T17:30:00+05:30'. " +
      "Rules enforced here: the session must be scheduled and in the future; it must start at least 12 hours from now; the new time must also be at least 12 hours away, outside the winter break (30 Dec to 3 Jan) and free for both the student and the mentor; a student may reschedule at most 3 sessions per month. " +
      "A refusal comes back as invalid_request with the reason in message: relay it, do not retry with other times unless the user asks, and offer escalate_to_coach if the family still needs the change. " +
      "needs_clarification means new_datetime had no time or timezone: ask the user. " +
      "Only tell the user the session moved if ok is true.",
    schema: z.strictObject({
      session_id: sessionId,
      new_datetime: z.string().max(40).describe("New start, ISO-8601 with offset, for example '2026-12-28T17:30:00+05:30'."),
    }),
    run({ store, who }, { session_id, new_datetime }) {
      const session = requireSession(store, who, session_id); // authorise before saying anything else
      const parsed = parseInstant(new_datetime);
      if (parsed.kind === "invalid") fail("invalid_request", `'${new_datetime}' is not a valid ISO-8601 date-time. Example: 2026-12-28T17:30:00+05:30.`);
      if (parsed.kind === "no_timezone") fail("needs_clarification", `'${new_datetime}' is missing a time or a timezone offset. Ask the user for the exact time and use an offset such as +05:30 for IST.`);

      assertCanReschedule(store, session, parsed.ms);

      const previous = session.startMs;
      session.startMs = parsed.ms;
      store.record({
        action: "reschedule_session",
        caller_id: who.id,
        role: who.role,
        student_id: session.studentId,
        details: { session_id: session.id, from: toIST(previous), to: toIST(parsed.ms) },
      });
      return { session: sessionView(session, store.nowMs) };
    },
  }),

  defineTool({
    name: "escalate_to_coach",
    description:
      "Create a task for the student's assigned coach. The coach is looked up from the student, you cannot choose it. Nothing is sent in real time; the task is queued. " +
      "Use when a request needs a human or is outside your tools: change of mentor, complaints about a person, wellbeing or safety worries, pausing, payment or refund requests, or a reschedule that was refused but the family still needs. " +
      "reason: a short snake_case category such as 'mentor_change', 'reschedule_help', 'wellbeing', 'payment', 'other'. " +
      "summary: a self-contained description (what was asked, and any dates or constraints) so the coach needs no chat history. Include only what the user told you. " +
      "Call once per issue; calling again creates another task. Only say the coach was notified if ok is true.",
    schema: z.strictObject({
      student_id: studentId,
      reason: z.string().trim().min(1, "must not be empty").max(60).describe("Short category, snake_case, for example 'mentor_change'."),
      summary: z.string().trim().min(1, "must not be empty").max(2000).describe("Self-contained description of what the coach needs to know and do."),
    }),
    run({ store, who }, { student_id, reason, summary }) {
      const student = requireStudent(store, who, student_id);
      const task = { task_id: store.nextTaskId(), student_id: student.id, coach_id: student.coachId, reason };
      store.record({ action: "escalate_to_coach", caller_id: who.id, role: who.role, student_id: student.id, details: { ...task, summary } });
      return { task };
    },
  }),

  defineTool({
    name: "log_feedback",
    description:
      "Record feedback or a complaint about the programme for a student's file (for example 'the workshop was too fast'). It is stored and notifies nobody. " +
      "Use when the user is giving an opinion. If they need something done (change a mentor, fix a problem), use escalate_to_coach instead, or as well. " +
      "text: the user's own words, lightly cleaned up. Only say it was recorded if ok is true.",
    schema: z.strictObject({
      student_id: studentId,
      text: z.string().trim().min(1, "must not be empty").max(2000).describe("The feedback, in the user's own words."),
    }),
    run({ store, who }, { student_id, text }) {
      const student = requireStudent(store, who, student_id);
      const feedback = { feedback_id: store.nextFeedbackId(), student_id: student.id };
      store.record({ action: "log_feedback", caller_id: who.id, role: who.role, student_id: student.id, details: { ...feedback, text } });
      return { feedback };
    },
  }),
];
