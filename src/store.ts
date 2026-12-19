/** In-memory state + the append-only action log. Reset reloads the original JSON. */
import { appendFileSync, writeFileSync } from "node:fs";
import { loadDataset, type Dataset } from "./data";
import { toIST } from "./time";

export type ActionName = "reschedule_session" | "escalate_to_coach" | "log_feedback";

export interface ActionRecord {
  seq: number;
  at: string; // dataset "now", not the system clock
  action: ActionName;
  caller_id: string;
  role: string;
  student_id: string;
  details: Record<string, unknown>;
}

export class Store {
  data!: Dataset;
  actions: ActionRecord[] = [];
  private taskCounter = 0;
  private feedbackCounter = 0;

  constructor(
    private readonly dataDir: string,
    private readonly logPath: string,
  ) {
    this.reset();
  }

  get nowMs(): number {
    return this.data.nowMs;
  }

  /** Restore the original dataset and clear the action log (memory and file). */
  reset(): void {
    this.data = loadDataset(this.dataDir);
    this.actions = [];
    this.taskCounter = 0;
    this.feedbackCounter = 0;
    writeFileSync(this.logPath, "");
  }

  record(entry: Omit<ActionRecord, "seq" | "at">): void {
    const rec: ActionRecord = { seq: this.actions.length + 1, at: toIST(this.nowMs), ...entry };
    this.actions.push(rec);
    appendFileSync(this.logPath, JSON.stringify(rec) + "\n");
  }

  nextTaskId = (): string => `T-${String(++this.taskCounter).padStart(4, "0")}`;
  nextFeedbackId = (): string => `FB-${String(++this.feedbackCounter).padStart(4, "0")}`;
}
