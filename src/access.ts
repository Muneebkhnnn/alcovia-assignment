/**
 * ALL authorization lives in this file. Tools never decide who may see what; they ask here.
 *
 *   identify()        who is the caller? (role + id must both match a real record)
 *   requireStudent()  may the caller act for this student?
 *   requireSession()  same, via a session id
 *   canSeeFaq()       audience rules for FAQ entries
 *
 * Relationships are derived from the stored records, never from anything in `args`.
 */
import { fail } from "./errors";
import type { Faq, Session, Student } from "./data";
import type { Store } from "./store";

export type Role = "teen" | "parent" | "coach";
export const ROLES: readonly Role[] = ["teen", "parent", "coach"];

export interface Identity {
  role: Role;
  id: string;
  /** Students this caller may act for. */
  studentIds: ReadonlySet<string>;
}

/** Resolve the authenticated caller. Role and id must agree: "P001" as a teen is refused. */
export function identify(store: Store, callerId: string, role: Role): Identity {
  const { students, parents, coaches } = store.data;
  const unknown = () => fail("forbidden", "Caller is not recognised for that role.");

  if (role === "teen") {
    if (!students.has(callerId)) return unknown();
    return { role, id: callerId, studentIds: new Set([callerId]) };
  }
  if (role === "parent") {
    const parent = parents.get(callerId);
    if (!parent) return unknown();
    // A link counts only if BOTH records agree (parents.json and students.json).
    const linked = parent.studentIds.filter((sid) => students.get(sid)?.parentIds.includes(callerId));
    return { role, id: callerId, studentIds: new Set(linked) };
  }
  const coach = coaches.get(callerId);
  if (!coach) return unknown();
  const assigned = coach.studentIds.filter((sid) => students.get(sid)?.coachId === callerId);
  return { role, id: callerId, studentIds: new Set(assigned) };
}

/** Accept "st001 " style input; anything that is not a student id is invalid. */
function normaliseStudentId(raw: string): string {
  const id = raw.trim().toUpperCase();
  if (!/^ST\d{3,}$/.test(id)) fail("invalid_request", `'${raw}' is not a student_id (expected something like 'ST001'). Call list_students to find ids.`);
  return id;
}

export function requireStudent(store: Store, who: Identity, rawId: string): Student {
  const id = normaliseStudentId(rawId);
  const student = store.data.students.get(id);
  if (!student) fail("not_found", `No student with id ${id}.`);
  if (!who.studentIds.has(id)) fail("forbidden", `You do not have access to student ${id}.`);
  return student;
}

export function requireSession(store: Store, who: Identity, rawId: string): Session {
  const id = rawId.trim().toUpperCase();
  const session = store.data.sessions.find((s) => s.id === id);
  if (!session) fail("not_found", `No session with id ${id}.`);
  requireStudent(store, who, session.studentId); // same rule as for the student
  return session;
}

/** student_id was left out: ask which one if the caller has several, otherwise it is just missing. */
export function missingStudentId(store: Store, who: Identity): never {
  if (who.studentIds.size > 1) {
    const options = [...who.studentIds].map((id) => `${id} (${store.data.students.get(id)?.name})`).join(", ");
    fail("needs_clarification", `This caller can act for several students: ${options}. Ask which student they mean, then call again with student_id.`);
  }
  return fail("invalid_request", "student_id is required. Call list_students if you do not know it.");
}

export const canSeeFaq = (who: Identity, faq: Faq): boolean => faq.audience === "all" || (faq.audience === "internal" && who.role === "coach");
