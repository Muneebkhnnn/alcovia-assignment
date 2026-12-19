/** CONTRACT. The wire format, GET /tools, and the sample calls from the brief. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { readJson, startService, type Service } from "./helpers";

let svc: Service;
before(async () => {
  svc = await startService();
});
after(() => svc.close());

describe("sample_calls.json", () => {
  it("every sample request gets exactly the expected response (task/feedback ids may differ)", async () => {
    await svc.reset();
    const mask = (v: unknown) => JSON.parse(JSON.stringify(v).replace(/"T-\d+"/g, '"T"').replace(/"FB-\d+"/g, '"FB"'));
    for (const sample of readJson("sample_calls.json")) {
      const got = await svc.raw(`/tools/${sample.tool}`, sample.request);
      if (sample.tool === "search_faqs") {
        assert.equal(got.ok, true);
        assert.equal(got.data.results[0].faq_id, sample.response.data.results[0].faq_id, "right entry first");
        assert.deepEqual(got.data.results[0], sample.response.data.results[0]);
      } else {
        assert.deepEqual(mask(got), mask(sample.response), sample.tool);
      }
    }
  });
});

describe("envelope", () => {
  it("unknown tool: 404 with the standard error body", async () => {
    const res = await fetch(`${svc.base}/tools/drop_database`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as any).error.code, "not_found");
  });
  it("tool names are looked up safely (no prototype keys)", async () => {
    for (const name of ["__proto__", "constructor", "toString"]) {
      const res = await fetch(`${svc.base}/tools/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      assert.equal(res.status, 404);
    }
  });
  it("malformed JSON and non-object bodies are invalid_request, never a crash", async () => {
    const bad = await fetch(`${svc.base}/tools/list_students`, { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as any).error.code, "invalid_request");
    for (const body of [[], "text", 42, null]) assert.equal((await svc.raw("/tools/list_students", body)).error?.code, "invalid_request");
  });
  it("args must be an object; args may be omitted for tools that need none; null args count as absent", async () => {
    assert.equal((await svc.raw("/tools/list_students", { caller_id: "P001", role: "parent", args: [] })).error?.code, "invalid_request");
    assert.equal((await svc.raw("/tools/list_students", { caller_id: "P001", role: "parent", args: "x" })).error?.code, "invalid_request");
    assert.ok((await svc.raw("/tools/list_students", { caller_id: "P001", role: "parent" })).ok);
    assert.ok((await svc.call("list_students", "P001", "parent", { name: null as any })).ok);
  });
  it("unknown argument names are rejected rather than silently ignored", async () => {
    const r = await svc.call("get_roadmap", "ST001", "teen", { student_id: "ST001", status: "done" });
    assert.equal(r.error?.code, "invalid_request");
  });
  it("every response is {ok:true,data} or {ok:false,error:{code,message}} with a documented code", async () => {
    const codes = new Set(["forbidden", "not_found", "invalid_request", "needs_clarification"]);
    for (const r of [
      await svc.call("list_students", "P001", "parent"),
      await svc.call("get_roadmap", "P001", "parent", { student_id: "ST002" }),
      await svc.call("get_roadmap", "P001", "parent", { student_id: "ST999" }),
      await svc.call("get_roadmap", "P004", "parent", {}),
      await svc.call("list_sessions", "P001", "parent", { student_id: "nope" }),
    ]) {
      if (r.ok) assert.ok(r.data && r.error === undefined);
      else assert.ok(codes.has(r.error!.code) && typeof r.error!.message === "string" && r.error!.message.length > 0);
    }
  });
});

describe("GET /tools", () => {
  let body: any;
  before(async () => {
    body = await (await fetch(`${svc.base}/tools`)).json();
  });
  it("lists exactly the eight tools", () => {
    assert.deepEqual(body.tools.map((t: any) => t.name).sort(), ["escalate_to_coach", "get_progress", "get_roadmap", "list_sessions", "list_students", "log_feedback", "reschedule_session", "search_faqs"]);
  });
  it("each tool has a substantive description and an object JSON schema whose required fields match what is enforced", () => {
    const required: Record<string, string[]> = {
      list_students: [], get_roadmap: ["student_id"], list_sessions: ["student_id"], get_progress: ["student_id"], search_faqs: ["query"],
      reschedule_session: ["new_datetime", "session_id"], escalate_to_coach: ["reason", "student_id", "summary"], log_feedback: ["student_id", "text"],
    };
    for (const t of body.tools) {
      assert.ok(t.description.length > 150, `${t.name} description too thin`);
      assert.equal(t.input_schema.type, "object");
      assert.equal(t.input_schema.additionalProperties, false);
      assert.deepEqual([...(t.input_schema.required ?? [])].sort(), required[t.name], t.name);
      for (const [arg, spec] of Object.entries<any>(t.input_schema.properties)) assert.ok(spec.description, `${t.name}.${arg} has no description`);
    }
  });
  it("descriptions tell the model WHEN to call, and what the failure modes mean", () => {
    const d = Object.fromEntries(body.tools.map((t: any) => [t.name, t.description]));
    assert.match(d.list_students, /call this first/i);
    assert.match(d.reschedule_session, /only (tell|after)/i);
    assert.match(d.reschedule_session, /12 hours/);
    assert.match(d.escalate_to_coach, /only say the coach was notified if ok is true/i);
    assert.match(d.search_faqs, /empty results/i);
    assert.match(d.get_roadmap, /unconfirmed/);
  });
  it("documents all four error codes and the response convention", () => {
    assert.deepEqual(Object.keys(body.error_codes).sort(), ["forbidden", "invalid_request", "needs_clarification", "not_found"]);
    assert.ok(body.conventions.some((c: string) => /ok/.test(c)));
  });
  it("does not offer the model any way to choose caller identity or coach", () => {
    for (const t of body.tools) {
      for (const forbidden of ["caller_id", "role", "coach_id", "parent_id"]) assert.ok(!(forbidden in t.input_schema.properties), `${t.name} exposes ${forbidden}`);
    }
  });
});
