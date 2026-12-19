/**
 * FAQ search.
 *
 * Rules (each one matters because the data has traps):
 *  - Only entries the caller may see (audience), decided by access.canSeeFaq.
 *  - The data holds OLD and NEW versions of the same question (F002/F017, F003/F018). Only the
 *    newest version of each question is searchable, so a stale policy can never be returned.
 *  - A weak match returns nothing. Better "no answer" than the nearest guess.
 *
 * Matching is deliberately simple and explainable: stemmed keywords, rarer words count more,
 * and a result must cover most of what the query asked about.
 */
import type { Faq } from "./data";

const STOP = new Set(
  ("a an the is are was were am do does did i me my we our us you your it its this that these those to of for in on at by with from and or but if so as be been " +
    "can could would should will shall may might please tell want know need how what when where which who whom why there any some about get got have has had than then also just " +
    "much many back week policy monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october november december today tomorrow next last").split(" "),
);

// Everyday words that mean the same thing as the words the FAQ uses.
const SYNONYMS: Record<string, string> = {
  move: "reschedule", shift: "reschedule", postpone: "reschedule", rebook: "reschedule", delay: "reschedule",
  pay: "payment", paying: "payment", paid: "payment", reimburse: "refund", money: "refund",
  holiday: "break", holidays: "break", vacation: "break", private: "privacy",
};

function stem(word: string): string {
  let w = word;
  if (w.endsWith("ies") && w.length > 4) w = w.slice(0, -3) + "y";
  else if (w.endsWith("sses")) w = w.slice(0, -2);
  else if (w.endsWith("ing") && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith("ed") && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith("es") && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith("s") && w.length > 3 && !w.endsWith("ss")) w = w.slice(0, -1);
  return w.replace(/e$/, ""); // reschedule / rescheduled / rescheduling -> "reschedul"
}

export function tokens(text: string): string[] {
  const words = (text.toLowerCase().match(/[a-z0-9']+/g) ?? []).map((w) => w.replace(/'s$/, "")); // "thursday's" -> "thursday"
  return words.filter((w) => !STOP.has(w) && w.length > 1).map((w) => stem(SYNONYMS[w] ?? w));
}

/** Keep only the most recently updated entry for each distinct question. */
export function currentVersions(faqs: Faq[]): Faq[] {
  const latest = new Map<string, Faq>();
  for (const f of faqs) {
    const key = f.question.trim().toLowerCase();
    const kept = latest.get(key);
    if (!kept || f.updatedAt > kept.updatedAt) latest.set(key, f);
  }
  return [...latest.values()];
}

const UNKNOWN_WORD_WEIGHT = 2; // a query word found in no FAQ counts against coverage
const MIN_COVERAGE = 0.75; // share of the query's weight that must be matched
const RELATIVE_CUTOFF = 0.4; // drop runners-up scoring under 40% of the best match
const MAX_RESULTS = 3;

/** Returns [] when nothing answers the query well enough. `visible` is already audience-filtered. */
export function searchFaqs(query: string, visible: Faq[]): Faq[] {
  const corpus = currentVersions(visible);
  const docs = corpus.map((f) => ({ faq: f, q: new Set(tokens(f.question)), rest: new Set([...tokens(f.answer), ...tokens(f.category)]) }));
  const queryTokens = [...new Set(tokens(query))];
  if (queryTokens.length === 0 || docs.length === 0) return [];

  const docFreq = (t: string) => docs.filter((d) => d.q.has(t) || d.rest.has(t)).length;
  const weight = (t: string) => {
    const df = docFreq(t);
    return df === 0 ? UNKNOWN_WORD_WEIGHT : Math.log(1 + docs.length / df);
  };
  const total = queryTokens.reduce((sum, t) => sum + weight(t), 0);

  const ranked = docs
    .map((d) => {
      let matched = 0;
      let score = 0;
      for (const t of queryTokens) {
        const inQuestion = d.q.has(t);
        if (inQuestion || d.rest.has(t)) {
          matched += weight(t);
          score += weight(t) * (inQuestion ? 3 : 1);
        }
      }
      return { faq: d.faq, score, coverage: matched / total };
    })
    .filter((r) => r.coverage >= MIN_COVERAGE)
    .sort((a, b) => b.score - a.score || b.faq.updatedAt.localeCompare(a.faq.updatedAt));

  const best = ranked[0]?.score ?? 0;
  return ranked
    .filter((r) => r.score >= best * RELATIVE_CUTOFF)
    .slice(0, MAX_RESULTS)
    .map((r) => r.faq);
}
