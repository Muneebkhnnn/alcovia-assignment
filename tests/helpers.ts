/** Test harness: boots the real app on a random port, with its own action log file. */
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app";
import { Store } from "../src/store";

export type Role = "teen" | "parent" | "coach";
export interface Reply {
  ok: boolean;
  data?: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  error?: { code: string; message: string };
}

export const DATA_DIR = path.resolve(import.meta.dirname, "..", "data");
export const readJson = (file: string) => JSON.parse(readFileSync(path.join(DATA_DIR, file), "utf-8"));

export async function startService() {
  const logPath = path.join(mkdtempSync(path.join(os.tmpdir(), "alcovia-")), "actions_log.jsonl");
  const store = new Store(DATA_DIR, logPath);
  const server = createApp(store).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const post = async (url: string, body: unknown): Promise<Reply> => (await fetch(base + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<Reply>;

  return {
    store,
    base,
    /** call("list_sessions", "P007", "parent", {student_id: "ST008"}) */
    call: (tool: string, caller_id: string, role: Role, args: Record<string, unknown> = {}) => post(`/tools/${tool}`, { caller_id, role, args }),
    raw: post,
    reset: () => post("/reset", {}),
    /** Parsed lines of actions_log.jsonl exactly as written to disk. */
    log: () =>
      readFileSync(logPath, "utf-8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
export type Service = Awaited<ReturnType<typeof startService>>;
