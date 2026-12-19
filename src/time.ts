/**
 * Time helpers. Everything the service reports is in IST (+05:30), the programme's
 * timezone (meta.json). "Now" always comes from the dataset, never the system clock.
 */
const IST_OFFSET_MS = 330 * 60_000;
export const HOUR_MS = 3_600_000;
export const MINUTE_MS = 60_000;

/** Epoch ms -> "2026-12-22T18:00:00+05:30". */
export function toIST(ms: number): string {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 19) + "+05:30";
}
/** Calendar date in IST, "YYYY-MM-DD". */
export const istDate = (ms: number): string => toIST(ms).slice(0, 10);
/** Calendar month in IST, "YYYY-MM". */
export const istMonth = (ms: number): string => toIST(ms).slice(0, 7);

/** True only for a real calendar date written exactly as YYYY-MM-DD. */
export function isValidDateOnly(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
}

/** "17/12/2026" (dd/mm/yyyy, the Indian convention) -> "2026-12-17"; null if not that shape. */
export function dmyToIso(s: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  return isValidDateOnly(iso) ? iso : null;
}

export type ParsedInstant =
  | { kind: "ok"; ms: number }
  | { kind: "no_timezone" } // looks like a date/time but we cannot tell which timezone
  | { kind: "invalid" };

/**
 * Parse an ISO-8601 instant. Requires an explicit offset ("Z" or "+05:30"):
 * a bare "2026-12-28T17:30:00" is ambiguous and is reported rather than guessed.
 */
export function parseInstant(input: string): ParsedInstant {
  const s = input.trim();
  if (isValidDateOnly(s)) return { kind: "no_timezone" };
  const m = /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,3})?)?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/i.exec(s);
  if (!m || !isValidDateOnly(m[1]!)) return { kind: "invalid" };
  const zone = m[5];
  if (!zone) return { kind: "no_timezone" };
  const offset = zone.toUpperCase() === "Z" ? "Z" : zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone;
  const ms = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4] ?? "00"}${offset}`);
  return Number.isNaN(ms) ? { kind: "invalid" } : { kind: "ok", ms };
}
