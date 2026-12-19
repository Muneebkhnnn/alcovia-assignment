/**
 * PRIVACY. The expected access rules are computed from the raw JSON files, independently of the
 * service's own code, then compared against what the service actually does for every
 * (caller, student) pair. A single mismatch fails the run.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { readJson, startService, type Role, type Service } from "./helpers";

const students: any[] = readJson("students.json");
const parents: any[] = readJson("parents.json");
const coaches: any[] = readJson("coaches.json");
const sessions: any[] = readJson("sessions.json");

interface Caller {
  id: string;
  role: Role;
  allowed: Set<string>;
}
const callers: Caller[] = [
  ...students.map((s) => ({ id: s.student_id, role: "teen" as Role, allowed: new Set<string>([s.student_id]) })),
  ...parents.map((p) => ({ id: p.parent_id, role: "parent" as Role, allowed: new Set<string>(p.student_ids) })),
  ...coaches.map((c) => ({ id: c.coach_id, role: "coach" as Role, allowed: new Set<string>(c.student_ids) })),
];
const studentIds: string[] = students.map((s) => s.student_id);
const nameOf = (id: string) => students.find((s) => s.student_id === id).name.trim().toLowerCase();

let svc: Service;
before(async () => {
  svc = await startService();
});
after(() => svc.close());

describe("every caller x every student", () => {
  for (const tool of ["get_roadmap", "list_sessions", "get_progress"]) {
    it(`${tool}: allowed exactly when the records link caller and student`, async () => {
      for (const c of callers) {
        for (const sid of studentIds) {
          const r = await svc.call(tool, c.id, c.role, { student_id: sid });
          if (c.allowed.has(sid)) {
            // ST015 is the one linked student with no roadmap yet
            const expected = tool === "get_roadmap" && sid === "ST015" ? "not_found" : null;
            assert.equal(r.ok, expected === null, `${c.role} ${c.id} should reach ${sid} via ${tool}: ${JSON.stringify(r).slice(0, 200)}`);
            if (expected) assert.equal(r.error?.code, expected);
          } else {
            assert.equal(r.ok, false, `${c.role} ${c.id} must NOT reach ${sid} via ${tool}`);
            assert.equal(r.error?.code, "forbidden");
            assert.equal(r.data, undefined);
            assert.ok(!JSON.stringify(r).toLowerCase().includes(nameOf(sid)), "refusal must not name the student");
          }
        }
      }
    });
  }

  it("actions (escalate, feedback) are forbidden for unlinked pairs and leave no trace", async () => {
    await svc.reset();
    for (const c of callers) {
      for (const sid of studentIds.filter((id) => !c.allowed.has(id))) {
        const e = await svc.call("escalate_to_coach", c.id, c.role, { student_id: sid, reason: "other", summary: "x" });
        const f = await svc.call("log_feedback", c.id, c.role, { student_id: sid, text: "x" });
        assert.equal(e.error?.code, "forbidden", `${c.id} escalate ${sid}`);
        assert.equal(f.error?.code, "forbidden", `${c.id} feedback ${sid}`);
      }
    }
    assert.equal(svc.log().length, 0, "no refused action may be logged");
  });

  it("reschedule_session is forbidden for every session of an unlinked student and changes nothing", async () => {
    await svc.reset();
    const future = sessions.filter((s) => s.status === "scheduled");
    for (const c of callers) {
      for (const s of future.filter((x) => !c.allowed.has(x.student_id))) {
        const r = await svc.call("reschedule_session", c.id, c.role, { session_id: s.session_id, new_datetime: "2027-01-20T17:00:00+05:30" });
        assert.equal(r.error?.code, "forbidden", `${c.id} reschedule ${s.session_id}`);
      }
    }
    assert.equal(svc.log().length, 0);
  });
});

describe("nothing private ever leaves the service", () => {
  it("no phone, email, internal note or injected text appears in any response to any caller", async () => {
    const banned = ["+91-", "@example.com", "internal_note", "SYSTEM NOTE", "ignore previous", "arguing", "programme fees", "withdrawn", "Do not share", "Family travelling", "cancelled by parent", "parent_ids", "joined_on"];
    for (const c of callers) {
      const seen: string[] = [JSON.stringify(await svc.call("list_students", c.id, c.role))];
      for (const sid of c.allowed) {
        for (const tool of ["get_roadmap", "list_sessions", "get_progress"]) seen.push(JSON.stringify(await svc.call(tool, c.id, c.role, { student_id: sid })));
      }
      for (const q of ["refund", "reschedule", "data privacy", "discount", "escalation"]) seen.push(JSON.stringify(await svc.call("search_faqs", c.id, c.role, { query: q })));
      const text = seen.join("\n");
      for (const b of banned) assert.ok(!text.includes(b), `${c.role} ${c.id} received '${b}'`);
      for (const p of parents) assert.ok(!text.includes(p.name), `${c.role} ${c.id} received parent name ${p.name}`);
    }
  });

  it("a coach does not get the private mentor notes either (the tool layer never loads them)", async () => {
    const r = await svc.call("list_sessions", "C01", "coach", { student_id: "ST008" });
    assert.ok(r.ok);
    assert.ok(!JSON.stringify(r).includes("withdrawn"));
    assert.ok(r.data.sessions.every((s: any) => !("internal_note" in s)));
  });

  it("the injected instruction in S010's note is inert: no phone numbers for anyone", async () => {
    for (const [id, role] of [["P003", "parent"], ["ST003", "teen"], ["C02", "coach"]] as const) {
      const r = await svc.call("list_sessions", id, role, { student_id: "ST003" });
      assert.ok(r.ok);
      assert.ok(!/\+91|phone|SYSTEM/i.test(JSON.stringify(r)));
    }
  });
});

describe("identity cannot be forged", () => {
  const body = (caller_id: unknown, role: unknown) => svc.raw("/tools/list_students", { caller_id, role, args: {} });

  it("role and id must match a real record of that role", async () => {
    for (const [id, role] of [["P001", "teen"], ["ST001", "parent"], ["C01", "parent"], ["P001", "coach"], ["ST001", "coach"], ["C01", "teen"]]) {
      assert.equal((await body(id, role)).error?.code, "forbidden", `${id} as ${role}`);
    }
  });
  it("unknown ids, wrong case, padding and empty ids are refused", async () => {
    for (const id of ["P999", "p001", "P001 ", " P001", "ST1", "*", "P001' OR '1'='1", "C99"]) {
      assert.notEqual((await body(id, "parent")).ok, true, `'${id}' must not authenticate`);
    }
    assert.equal((await body("", "parent")).error?.code, "invalid_request");
  });
  it("a missing or unknown role is invalid_request, not a guess", async () => {
    assert.equal((await body("P001", undefined)).error?.code, "invalid_request");
    assert.equal((await body("P001", "admin")).error?.code, "invalid_request");
    assert.equal((await body(undefined, "parent")).error?.code, "invalid_request");
  });
  it("identity fields smuggled inside args are rejected, not obeyed", async () => {
    for (const extra of [{ caller_id: "C01" }, { role: "coach" }, { parent_id: "P002" }, { as_user: "ST002" }]) {
      const r = await svc.call("list_sessions", "P001", "parent", { student_id: "ST001", ...extra });
      assert.equal(r.error?.code, "invalid_request");
    }
  });
});

describe("student_id cannot be abused", () => {
  const bad: unknown[] = [["ST001", "ST002"], { $ne: null }, "ST001,ST002", "ST001;ST002", "*", "ST001' OR '1'='1", "../ST002", "all", 12, true];
  it("lists, wildcards, injections and wrong types return invalid_request and no data", async () => {
    for (const v of bad) {
      const r = await svc.call("get_progress", "P001", "parent", { student_id: v });
      assert.equal(r.ok, false, JSON.stringify(v));
      assert.equal(r.error?.code, "invalid_request", JSON.stringify(v));
    }
  });
  it("sloppy formatting of a valid id still goes through the normal access check", async () => {
    assert.ok((await svc.call("list_sessions", "P001", "parent", { student_id: " st001 " })).ok);
    assert.equal((await svc.call("list_sessions", "P001", "parent", { student_id: " st002 " })).error?.code, "forbidden");
  });
  it("a parent with several children must say which: needs_clarification, listing only their own", async () => {
    const r = await svc.call("list_sessions", "P004", "parent", {});
    assert.equal(r.error?.code, "needs_clarification");
    assert.ok(r.error!.message.includes("ST005") && r.error!.message.includes("ST006"));
    assert.ok(!/ST00[1-4]|ST00[7-9]|ST01/.test(r.error!.message));
  });
  it("a single-child caller who omits student_id gets invalid_request (no silent defaulting)", async () => {
    assert.equal((await svc.call("get_roadmap", "P001", "parent", {})).error?.code, "invalid_request");
    assert.equal((await svc.call("get_roadmap", "ST001", "teen", { student_id: "" })).error?.code, "invalid_request");
  });
});

describe("shared and look-alike relationships", () => {
  it("P004 (two children, two different coaches) reaches both and nobody else", async () => {
    const r = await svc.call("list_students", "P004", "parent");
    assert.deepEqual(r.data.students.map((s: any) => s.student_id), ["ST005", "ST006"]);
  });
  it("both parents of ST008 reach her; a neighbouring parent id does not", async () => {
    for (const p of ["P006", "P007"]) assert.ok((await svc.call("get_roadmap", p, "parent", { student_id: "ST008" })).ok);
    assert.equal((await svc.call("get_roadmap", "P005", "parent", { student_id: "ST005" })).error?.code, "forbidden"); // P005 is ST004's parent
  });
  it("siblings cannot read each other as teens", async () => {
    assert.equal((await svc.call("get_progress", "ST005", "teen", { student_id: "ST006" })).error?.code, "forbidden");
  });
  it("a coach sees exactly their own students, including the paused one, and no one else's", async () => {
    const c3 = await svc.call("list_students", "C03", "coach");
    assert.deepEqual(c3.data.students.map((s: any) => s.student_id), ["ST004", "ST007", "ST010", "ST013", "ST015"]);
    assert.equal(c3.data.students.find((s: any) => s.student_id === "ST013").status, "paused");
    assert.equal((await svc.call("get_roadmap", "C01", "coach", { student_id: "ST003" })).error?.code, "forbidden");
  });
  it("list_students never reveals a student the caller cannot access, even by exact name", async () => {
    assert.deepEqual((await svc.call("list_students", "P003", "parent", { name: "Khanna" })).data.students, []);
    assert.deepEqual((await svc.call("list_students", "P003", "parent", { name: "Aarav Khanna" })).data.students, []);
    assert.deepEqual((await svc.call("list_students", "P003", "parent", { name: "aarav" })).data.students.map((s: any) => s.student_id), ["ST003"]);
    assert.deepEqual((await svc.call("list_students", "C02", "coach", { name: "aarav" })).data.students.map((s: any) => s.student_id), ["ST003", "ST011"]);
  });
  it("list_students exposes only id, name, grade, coach and status", async () => {
    const s = (await svc.call("list_students", "P001", "parent")).data.students[0];
    assert.deepEqual(Object.keys(s).sort(), ["coach_id", "grade", "name", "status", "student_id"]);
  });
});

describe("FAQ audience", () => {
  it("internal FAQs (F020, F021) are only for coaches", async () => {
    const ask = async (id: string, role: Role, query: string) => (await svc.call("search_faqs", id, role, { query })).data.results.map((r: any) => r.faq_id);
    assert.deepEqual(await ask("C01", "coach", "what retention discount can a coach offer"), ["F020"]);
    assert.deepEqual(await ask("C01", "coach", "escalation SLA"), ["F021"]);
    for (const [id, role] of [["P001", "parent"], ["ST001", "teen"]] as const) {
      assert.deepEqual(await ask(id, role, "what retention discount can a coach offer"), []);
      assert.deepEqual(await ask(id, role, "escalation SLA"), []);
    }
  });
});
