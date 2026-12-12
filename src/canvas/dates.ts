// Dates for the timeline: the years a node spans.
//
// A node can carry structured years (`dates`, from the AI); otherwise, or
// once its year label has been edited since, the label itself is read:
// "1998", "1866–1929", "c. 1920s", "b. 1950", "384–322 BCE", "early 20th
// century", "1960s–70s", "1929–present".

import type { LineageNode, NodeDates } from "./types";

export const THIS_YEAR = new Date().getFullYear();

export interface Span {
  start: number;
  /** Missing: a point in time (a work), or a life or movement whose end
   *  is unknown or still to come (see `open`). */
  end?: number;
  /** Runs to the present ("1950–", "b. 1950"). */
  open?: boolean;
  /** Only known roughly (c., a decade, a century). */
  approx?: boolean;
  /** Read from the year label rather than given as years. */
  fromLabel?: boolean;
}

const DASH = /\s*(?:–|—|-|\bto\b|\buntil\b)\s*/i;

/** A year as the AI gives it ("1866", "-350", "350 BCE"); undefined when
 *  empty or not a year. */
export function parseYear(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v) : undefined;
  if (typeof v !== "string") return undefined;
  const m = v.trim().match(/^(-?\d{1,4})\s*(bce|bc|b\.c\.e?\.?|ce|ad|a\.d\.)?$/i);
  if (!m) return undefined;
  let y = Number(m[1]);
  if (m[2] && /^b/i.test(m[2])) y = -Math.abs(y);
  return y === 0 ? undefined : y;
}

interface Part { start: number; end: number; approx: boolean }

/** One side of a range: a year, a decade or a century. `era` is -1 when
 *  the whole label is BCE. */
function readPart(raw: string, era: 1 | -1, carry?: number): Part | null {
  let s = raw.trim().toLowerCase();
  let approx = false;
  if (/^(c\.|ca\.?|circa|approx\.?|about|around|~)\s*/.test(s)) {
    approx = true;
    s = s.replace(/^(c\.|ca\.?|circa|approx\.?|about|around|~)\s*/, "");
  }
  s = s.replace(/^(fl\.|active|flourished)\s*/, () => { approx = true; return ""; });
  // Century: "19th century", "early 20th c.", "late 18th-century".
  const c = s.match(/^(early|mid|late)?[\s-]*(\d{1,2})(?:st|nd|rd|th)[\s-]*(?:century|cent\.?|c\.?)$/);
  if (c) {
    const n = Number(c[2]);
    let a = (n - 1) * 100, b = a + 99;
    if (c[1] === "early") b = a + 33;
    else if (c[1] === "mid") { a += 33; b = a + 33; }
    else if (c[1] === "late") a += 66;
    return era < 0 ? { start: -(b + 1), end: -(a + 1), approx: true } : { start: a, end: b, approx: true };
  }
  // Decade: "1920s", "'60s", "70s" (after a full one: "1960s–70s").
  const d = s.match(/^'?(\d{2}|\d{3,4})s$/);
  if (d) {
    let y = Number(d[1]);
    if (d[1].length === 2) y = (carry !== undefined ? Math.floor(Math.abs(carry) / 100) * 100 : 1900) + y;
    return { start: era * y, end: era * (y + 9), approx: true };
  }
  const y = s.match(/^(\d{1,4})$/);
  if (y) {
    let n = Number(y[1]);
    // "1866–29": the second year shares the first one's century.
    if (carry !== undefined && y[1].length <= 2 && Math.abs(carry) >= 100) {
      n = Math.floor(Math.abs(carry) / 100) * 100 + n;
      if (n < Math.abs(carry)) n += 100;
    }
    if (n === 0) return null;
    return { start: era * n, end: era * n, approx };
  }
  return null;
}

const BCE = /\s*\b(bce|bc|b\.c\.e?\.?)(?=\s|$|[–—-])/i;
const CE = /\s*\b(ce|ad|a\.d\.)(?=\s|$|[–—-])/i;

/** Read a year label. Null when it holds no recognisable date. */
export function parseYearLabel(label: string | undefined): Span | null {
  if (!label) return null;
  let s = label.trim();
  if (!s) return null;
  // Several dates ("1925; 1950", "1925, rev. 1950"): the first counts.
  s = s.split(/[;,/]|\band\b/)[0].replace(/\(.*?\)/g, "").trim();
  let born = false, died = false;
  if (/^(b\.|born)\s*/i.test(s)) { born = true; s = s.replace(/^(b\.|born)\s*/i, ""); }
  else if (/^(d\.|died)\s*/i.test(s)) { died = true; s = s.replace(/^(d\.|died)\s*/i, ""); }
  // "since 1950", "from 1950".
  let since = false;
  if (/^(since|from)\s+/i.test(s)) { since = true; s = s.replace(/^(since|from)\s+/i, ""); }
  const sides = s.split(DASH).map((x) => x.trim());
  if (sides.length > 2) return null;
  // The era of each side: its own marker, or the label's ("384–322 BCE",
  // "387 BCE–"); "350 BCE–50 CE" keeps both.
  const marks = sides.map((x) => (BCE.test(x) ? -1 : CE.test(x) ? 1 : 0));
  const shared: 1 | -1 = marks.includes(-1) && !marks.includes(1) ? -1 : 1;
  const eraOf = (i: number): 1 | -1 => (marks[i] === -1 ? -1 : marks[i] === 1 ? 1 : shared);
  const bare = sides.map((x) => x.replace(BCE, "").replace(CE, "").trim());
  const a = bare[0] ? readPart(bare[0], eraOf(0)) : null;
  if (sides.length === 2) {
    const rest = bare[1].toLowerCase();
    const open = rest === "" || /^(present|now|today)$/.test(rest);
    const carry = a && eraOf(0) === eraOf(1) ? Math.abs(eraOf(0) < 0 ? a.end : a.start) : undefined;
    const b = open ? null : readPart(bare[1], eraOf(1), carry);
    if (!a || (!open && !b)) return null;
    return { start: a.start, end: open ? undefined : b!.end, open: open || undefined, approx: a.approx || b?.approx || undefined, fromLabel: true };
  }
  if (!a) return null;
  // Only a death year: a point in time, roughly.
  if (died) return { start: a.end, approx: true, fromLabel: true };
  if (born || since) return { start: a.start, open: true, approx: a.approx || undefined, fromLabel: true };
  const range = a.end !== a.start;
  return { start: a.start, end: range ? a.end : undefined, approx: a.approx || undefined, fromLabel: true };
}

/** A node's span: its structured years while they still go with its label,
 *  otherwise what the label says. */
export function nodeSpan(n: LineageNode): Span | null {
  const d = n.dates;
  if (d && d.label === (n.year ?? "") && (d.start !== undefined || d.end !== undefined)) {
    if (d.start === undefined) return { start: d.end!, approx: true };
    const end = d.end !== undefined && d.end !== d.start ? d.end : undefined;
    // No end year: the label says whether it is still going ("1888–",
    // "b. 1950", "since 1990") or simply a single date.
    const open = end === undefined && !!parseYearLabel(n.year)?.open;
    return open ? { start: d.start, open } : { start: d.start, end };
  }
  return parseYearLabel(n.year);
}

/** Structured years as the AI gave them, kept with the label they go with. */
export function makeDates(start: unknown, end: unknown, label: string | undefined): NodeDates | undefined {
  const a = parseYear(start), b = parseYear(end);
  if (a === undefined && b === undefined) return undefined;
  if (a !== undefined && b !== undefined && b < a) return { start: a, label: label ?? "" };
  return { start: a, end: b, label: label ?? "" };
}

/** "1925", "384 BCE", "1866–1929", "b. 1950". */
export function formatYear(y: number): string {
  return y < 0 ? `${-y} BCE` : String(y);
}

export function formatSpan(s: Span): string {
  const c = s.approx ? "c. " : "";
  if (s.end === undefined) return s.open ? `${c}${formatYear(s.start)}–` : `${c}${formatYear(s.start)}`;
  if (s.start < 0 && s.end < 0) return `${c}${-s.start}–${-s.end} BCE`;
  if (s.start < 0) return `${c}${-s.start} BCE–${s.end} CE`;
  return `${c}${formatYear(s.start)}–${formatYear(s.end)}`;
}
