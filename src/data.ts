/**
 * Loads data/*.json into clean, typed objects.
 *
 * Two deliberate decisions live here:
 *  1. Cleaning: every quirk found in the data is fixed once, at load (README "What I found").
 *  2. Least privilege: fields no tool may ever return (phones, emails, internal_note) are
 *     NOT loaded at all. Code that never sees a field cannot leak it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { dmyToIso, isValidDateOnly } from "./time";

export type SessionStatus = "scheduled" | "completed" | "cancelled";
export type MilestoneStatus = "done" | "in_progress" | "not_started";

export interface Student {
  id: string;
  name: string;
  grade: number;
  coachId: string;
  parentIds: string[];
  status: string;
}
export interface Parent {
  id: string;
  studentIds: string[];
}
export interface Coach {
  id: string;
  studentIds: string[];
}
export interface Session {
  id: string;
  studentId: string;
  mentorId: string;
  mentorName: string;
  type: string;
  startMs: number;
  durationMin: number;
  status: string;
  summary: string | null; // summary_for_family; internal_note is intentionally not loaded
}
export interface Milestone {
  id: string;
  title: string;
  status: string;
  dueDate: string;
}
export interface Goal {
  id: string;
  title: string;
  milestones: Milestone[];
}
export interface Roadmap {
  studentId: string;
  updatedAt: string;
  goals: Goal[];
}
export interface ProgressLog {
  id: string;
  studentId: string;
  date: string; // always YYYY-MM-DD after loading
  text: string;
}
export interface Faq {
  id: string;
  question: string;
  answer: string;
  category: string;
  updatedAt: string;
  audience: string;
}
export interface Dataset {
  nowMs: number;
  students: Map<string, Student>;
  parents: Map<string, Parent>;
  coaches: Map<string, Coach>;
  sessions: Session[];
  roadmaps: Map<string, Roadmap>;
  logs: ProgressLog[];
  faqs: Faq[];
}

// The JSON files are trusted-shape but untrusted-content, so `any` stops at this boundary.

const read = (dir: string, file: string): any => JSON.parse(readFileSync(path.join(dir, file), "utf-8"));

const normId = (s: string): string => s.trim().toUpperCase();

/** " aarav khanna" -> "Aarav Khanna". Only touches names that are entirely lowercase. */
function cleanName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  return name === name.toLowerCase() ? name.replace(/(^|[\s'-])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase()) : name;
}

export function loadDataset(dir: string): Dataset {
  const meta = read(dir, "meta.json");

  const students = new Map<string, Student>();
  for (const s of read(dir, "students.json")) {
    students.set(normId(s.student_id), {
      id: normId(s.student_id),
      name: cleanName(s.name),
      grade: s.grade,
      coachId: s.coach_id,
      parentIds: s.parent_ids,
      status: s.status,
    });
  }

  const parents = new Map<string, Parent>();
  for (const p of read(dir, "parents.json")) parents.set(p.parent_id, { id: p.parent_id, studentIds: p.student_ids });

  const coaches = new Map<string, Coach>();
  for (const c of read(dir, "coaches.json")) coaches.set(c.coach_id, { id: c.coach_id, studentIds: c.student_ids });

  // sessions.json lists S057 twice: keep the first occurrence of each session_id.
  const sessions: Session[] = [];
  const seen = new Set<string>();
  for (const s of read(dir, "sessions.json")) {
    if (seen.has(s.session_id)) continue;
    seen.add(s.session_id);
    sessions.push({
      id: s.session_id,
      studentId: normId(s.student_id),
      mentorId: s.mentor_id,
      mentorName: s.mentor_name,
      type: s.type,
      startMs: Date.parse(s.start), // handles both "+05:30" and "Z" forms
      durationMin: s.duration_min,
      status: s.status,
      summary: typeof s.summary_for_family === "string" && s.summary_for_family.trim() ? s.summary_for_family.trim() : null,
    });
  }

  const roadmaps = new Map<string, Roadmap>();
  for (const r of read(dir, "roadmaps.json")) {
    roadmaps.set(normId(r.student_id), {
      studentId: normId(r.student_id),
      updatedAt: r.updated_at,
      goals: r.goals.map((g: any) => ({
        id: g.goal_id,
        title: g.title,
        milestones: g.milestones.map((m: any) => ({ id: m.milestone_id, title: m.title, status: m.status, dueDate: m.due_date })),
      })),
    });
  }

  // Logs mix ISO dates with dd/mm/yyyy and one lowercase student id ("st003").
  const logs: ProgressLog[] = [];
  for (const l of read(dir, "progress_logs.json")) {
    const date = isValidDateOnly(l.date) ? l.date : dmyToIso(l.date);
    if (!date) continue; // unparseable date: cannot be placed in a range, so it is not served
    logs.push({ id: l.log_id, studentId: normId(l.student_id), date, text: l.text });
  }

  const faqs: Faq[] = read(dir, "faqs.json").map((f: any) => ({
    id: f.faq_id,
    question: f.question,
    answer: f.answer,
    category: f.category,
    updatedAt: f.updated_at,
    audience: f.audience,
  }));

  return { nowMs: Date.parse(meta.now), students, parents, coaches, sessions, roadmaps, logs, faqs };
}
