/** UNIT. Exact boundaries that the HTTP fixtures cannot reach because "now" is fixed. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ToolError } from "../src/errors";
import { searchFaqs, tokens, currentVersions } from "../src/faq";
import { assertCanReschedule, inWinterBreak } from "../src/policy";
import { Store } from "../src/store";
import { HOUR_MS, dmyToIso, isValidDateOnly, parseInstant, toIST } from "../src/time";
import { DATA_DIR, readJson } from "./helpers";

const newStore = () => new Store(DATA_DIR, path.join(mkdtempSync(path.join(os.tmpdir(), "alcovia-u-")), "log.jsonl"));
const refused = (fn: () => void) => assert.throws(fn, (e) => e instanceof ToolError && e.code === "invalid_request");

describe("notice boundaries (>= 12 hours, measured from the dataset's now)", () => {
  const store = newStore();
  const s1 = store.data.sessions.find((s) => s.id === "S001")!; // 2026-12-22 18:00 IST
  const original = s1.startMs;
  const farAway = Date.parse("2027-01-20T17:00:00+05:30");

  it("original start exactly 12h away is allowed, one millisecond less is refused", () => {
    store.data.nowMs = original - 12 * HOUR_MS;
    assert.doesNotThrow(() => assertCanReschedule(store, s1, farAway));
    store.data.nowMs = original - 12 * HOUR_MS + 1;
    refused(() => assertCanReschedule(store, s1, farAway));
  });
  it("new start exactly 12h away is allowed, one millisecond less is refused", () => {
    store.data.nowMs = Date.parse("2026-12-21T10:00:00+05:30");
    assert.doesNotThrow(() => assertCanReschedule(store, s1, store.nowMs + 12 * HOUR_MS));
    refused(() => assertCanReschedule(store, s1, store.nowMs + 12 * HOUR_MS - 1));
  });
});

describe("winter break edges (IST calendar dates, inclusive)", () => {
  it("29 Dec 23:59:59 is outside; 30 Dec 00:00 and 3 Jan 23:59:59 are inside; 4 Jan 00:00 is outside", () => {
    const at = (s: string) => Date.parse(s);
    assert.equal(inWinterBreak(at("2026-12-29T23:59:59+05:30")), false);
    assert.equal(inWinterBreak(at("2026-12-30T00:00:00+05:30")), true);
    assert.equal(inWinterBreak(at("2027-01-03T23:59:59+05:30")), true);
    assert.equal(inWinterBreak(at("2027-01-04T00:00:00+05:30")), false);
  });
});

describe("time parsing", () => {
  it("offsets: Z, +05:30, +0530 and -08:00 all resolve to the right instant", () => {
    const expected = Date.parse("2026-12-28T12:00:00Z");
    for (const s of ["2026-12-28T12:00:00Z", "2026-12-28T17:30:00+05:30", "2026-12-28T17:30:00+0530", "2026-12-28T04:00:00-08:00", "2026-12-28 17:30+05:30"]) {
      assert.deepEqual(parseInstant(s), { kind: "ok", ms: expected }, s);
    }
  });
  it("no offset is no_timezone; junk and impossible values are invalid", () => {
    for (const s of ["2026-12-28T17:30", "2026-12-28T17:30:00", "2026-12-28"]) assert.equal(parseInstant(s).kind, "no_timezone", s);
    for (const s of ["", "tomorrow", "2026-02-29T10:00:00Z", "2026-12-28T24:00:00Z", "2026-12-28T10:60:00Z", "2026-12-28T10:00:00+25:00", "12/28/2026"]) assert.equal(parseInstant(s).kind, "invalid", s);
  });
  it("toIST renders +05:30 and crosses the date line correctly", () => {
    assert.equal(toIST(Date.parse("2026-12-20T12:30:00Z")), "2026-12-20T18:00:00+05:30");
    assert.equal(toIST(Date.parse("2026-12-31T19:00:00Z")), "2027-01-01T00:30:00+05:30");
  });
  it("date helpers", () => {
    assert.equal(isValidDateOnly("2028-02-29"), true);
    assert.equal(isValidDateOnly("2026-02-29"), false);
    assert.equal(dmyToIso("17/12/2026"), "2026-12-17");
    assert.equal(dmyToIso("31/02/2026"), null);
    assert.equal(dmyToIso("2026-12-17"), null);
  });
});

describe("FAQ matching", () => {
  const faqs = readJson("faqs.json").map((f: any) => ({ id: f.faq_id, question: f.question, answer: f.answer, category: f.category, updatedAt: f.updated_at, audience: f.audience }));
  it("currentVersions keeps only the newest of F002/F017 and F003/F018", () => {
    const kept = currentVersions(faqs).map((f) => f.id);
    assert.ok(kept.includes("F017") && kept.includes("F018"));
    assert.ok(!kept.includes("F002") && !kept.includes("F003"));
    assert.equal(kept.length, faqs.length - 2);
  });
  it("tokens: stop words dropped, possessives and plurals folded, synonyms mapped", () => {
    assert.deepEqual(tokens("Can we move Thursday's sessions?"), tokens("reschedule session"));
    assert.deepEqual(tokens("the of a"), []);
  });
  it("a query made only of unknown words matches nothing", () => {
    assert.deepEqual(searchFaqs("quantum chromodynamics", faqs), []);
  });
});
