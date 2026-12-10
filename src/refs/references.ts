// Where to read a referenced work: its DOI page and, when there is one, an
// open-access PDF.
//
// Models make DOIs up, so nothing they suggest is shown as is. A suggested
// DOI is looked up in Crossref and kept only when the record's title (and
// author, when the model named one) matches the node. Without one, Crossref
// is searched by title, author and year with the same check. A DOI that
// passes is then looked up in OpenAlex for an open-access copy: a PDF when
// one is known, otherwise the open-access landing page.
//
// Both services allow direct browser requests and need no account. OpenAlex
// asks for a free API key (Settings → AI); lookups by DOI cost nothing
// without one, and its title search, used only when Crossref found nothing,
// runs only with a key. Requests to each service go one at a time, spaced
// to stay inside the public rate limits (Crossref: 5/s for single records,
// 1/s for searches).
//
// No contact details are sent: Crossref's "polite pool" wants an email
// address, and the public pool is enough for a few lookups per graph.

import type { LineageNode, NodeRef } from "../canvas/types";
import { getFetch } from "../platform/http";

const CROSSREF = "https://api.crossref.org";
const OPENALEX = "https://api.openalex.org";

// ---------- parsing what people paste ----------

const DOI_RE = /\b(10\.\d{4,9}\/[^\s"'<>]+)/i;

/** The DOI in a string ("10.1515/…", "doi:10…", "https://doi.org/10…"). */
export function extractDoi(text: string): string | null {
  const m = DOI_RE.exec(decodeURIComponentSafe(text));
  if (!m) return null;
  return m[1].replace(/[.,;:)\]}>]+$/, "").toLowerCase();
}

function decodeURIComponentSafe(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

export function isPdfUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /\.pdf$/i.test(u.pathname) || /\/pdf(\/|$)/i.test(u.pathname);
  } catch {
    return false;
  }
}

/** A DOI, PDF or web address typed or pasted for a node. `null` when the
 *  text is none of those. */
export function parseRefInput(text: string): NodeRef | null {
  const t = text.trim();
  if (!t) return null;
  const doi = extractDoi(t);
  const isUrl = /^https?:\/\/\S+$/i.test(t);
  if (doi && (!isUrl || /(^|\.)doi\.org$/i.test(safeHost(t)))) return { doi, source: "user" };
  if (!isUrl) return null;
  if (isPdfUrl(t)) return { pdf: t, ...(doi ? { doi } : {}), source: "user" };
  return { url: t, ...(doi ? { doi } : {}), source: "user" };
}

function safeHost(url: string): string {
  try { return new URL(url).hostname; } catch { return ""; }
}

export function hostOf(url: string): string {
  return safeHost(url).replace(/^www\./, "");
}

export function doiUrl(doi: string): string {
  return `https://doi.org/${doi.split("/").map(encodeURIComponent).join("/").replace(/%3A/gi, ":")}`;
}

/** A Google Scholar search for a work nothing could be found for. */
export function scholarUrl(n: Pick<LineageNode, "title" | "creators">): string {
  const q = [n.title, n.creators].filter(Boolean).join(" ");
  return `https://scholar.google.com/scholar?q=${encodeURIComponent(q)}`;
}

// ---------- matching ----------

function norm(s: string): string {
  return s
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The title without a trailing "(1998)" or "(van Dijck)" the model may add. */
function bareTitle(title: string): string {
  return title.replace(/\s*\([^)]*\)\s*$/g, "").replace(/^[“"']|[”"']$/g, "").trim();
}

function mainTitle(t: string): string {
  return norm(t.split(/[:?!]|\s[-–—]\s/)[0]);
}

export function titlesMatch(nodeTitle: string, recordTitle: string): boolean {
  const a = norm(bareTitle(nodeTitle)), b = norm(recordTitle);
  if (!a || !b) return false;
  if (a === b) return true;
  const am = mainTitle(bareTitle(nodeTitle)), bm = mainTitle(recordTitle);
  // Same main title, one side with a subtitle.
  if (am.length >= 8 && (am === bm || a === bm || am === b)) return true;
  const ta = new Set(a.split(" ")), tb = new Set(b.split(" "));
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  return inter / (ta.size + tb.size - inter) >= 0.85;
}

function familyNames(creators: string | undefined): string[] {
  if (!creators) return [];
  return creators
    .split(/[,;&]|\band\b|\bet al\b/i)
    .map((s) => norm(s).split(" ").filter((w) => w.length > 1).pop() ?? "")
    .filter((s) => s.length > 1);
}

function creatorsMatch(wanted: string[], record: string[]): boolean {
  const have = new Set(record.flatMap((r) => norm(r).split(" ")));
  return wanted.some((w) => have.has(w));
}

function yearOf(s: string | undefined): number | null {
  const m = /(\d{4})/.exec(s ?? "");
  return m ? Number(m[1]) : null;
}

interface Candidate {
  doi: string;
  title: string;
  year: number | null;
  creators: string[];
  type: string;
}

/** Best candidate for a node, or null when none is convincing.
 *  - The title must match, and an author named for the node must be among
 *    the record's (so a review titled like the book it reviews is not
 *    taken for it).
 *  - The year must be close: within two years with an author match, one
 *    without. A much later record by the same author is accepted only for
 *    a work from before 1980, as a reprint or translation, and never when
 *    it is a repost (posted content) of the work. */
function choose(node: Pick<LineageNode, "title" | "year" | "creators">, cands: Candidate[]): Candidate | null {
  const wanted = familyNames(node.creators);
  const year = yearOf(node.year);
  const ok = cands.filter((c) => titlesMatch(node.title, c.title) && !/^review/i.test(c.title));
  const scored = ok.map((c) => {
    const who = wanted.length ? creatorsMatch(wanted, c.creators) : null;
    const yd = year != null && c.year != null ? Math.abs(year - c.year) : null;
    return { c, who, yd };
  }).filter(({ c, who, yd }) => {
    if (who === false) return false;
    if (yd === null || yd <= (who ? 2 : 1)) return true;
    return who === true && year! < 1980 && c.year! > year! && !/posted-content|peer-review|dataset/.test(c.type);
  });
  scored.sort((x, y) => (x.yd ?? 50) - (y.yd ?? 50));
  return scored[0]?.c ?? null;
}

// ---------- requests ----------

/** One request at a time per service, at least `gap` ms apart. */
export class Lane {
  private tail: Promise<unknown> = Promise.resolve();
  private last = 0;
  constructor(private gap: number) {}
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(async () => {
      const wait = this.last + this.gap - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try { return await fn(); } finally { this.last = Date.now(); }
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
}

const lanes = {
  crossrefSingle: new Lane(250),
  crossrefQuery: new Lane(1100),
  openalex: new Lane(150),
};

/** A lookup that could not be completed (network, rate limit), as opposed
 *  to one that found nothing. */
export class LookupFailed extends Error {}

/** GET JSON. `null` for a 404; retries rate limits and server errors a few
 *  times (honouring Retry-After), then throws LookupFailed. */
export async function getJSON(url: string, lane: Lane, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<unknown | null> {
  for (let attempt = 0; ; attempt++) {
    const res = await lane.run(async () => {
      if (signal?.aborted) return null;
      const f = await getFetch();
      try {
        return await f(url, { signal, headers: { Accept: "application/json", ...headers } });
      } catch {
        return null;
      }
    });
    if (signal?.aborted) return null;
    if (res?.ok) {
      try { return await res.json(); } catch { throw new LookupFailed(`bad JSON from ${url}`); }
    }
    if (res?.status === 404) return null;
    const retriable = !res || res.status === 429 || res.status >= 500;
    if (!retriable || attempt >= 3) throw new LookupFailed(`${res?.status ?? "network error"} from ${url}`);
    const after = Number(res?.headers.get("retry-after"));
    const wait = Number.isFinite(after) && after > 0 ? Math.min(after, 30) * 1000 : 1500 * 2 ** attempt;
    await new Promise((r) => setTimeout(r, wait));
  }
}

const o = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const a = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function crossrefCandidate(item: unknown): Candidate | null {
  const m = o(item);
  const doi = typeof m.DOI === "string" ? m.DOI.toLowerCase() : "";
  const title = [a(m.title)[0], a(m.subtitle)[0]].filter((x) => typeof x === "string" && x).join(": ");
  if (!doi || !title) return null;
  const dateParts = (k: string) => a(o(m[k])["date-parts"])[0];
  const parts = a(dateParts("issued") ?? dateParts("published-print") ?? dateParts("created"));
  const year = typeof parts[0] === "number" ? parts[0] : null;
  const creators = [...a(m.author), ...a(m.editor)]
    .map((p) => String(o(p).family ?? o(p).name ?? ""))
    .filter(Boolean);
  return { doi, title, year, creators, type: String(m.type ?? "") };
}

async function crossrefByDoi(doi: string, signal?: AbortSignal): Promise<Candidate | null> {
  const path = doi.split("/").map(encodeURIComponent).join("/");
  const data = await getJSON(`${CROSSREF}/works/${path}`, lanes.crossrefSingle, signal);
  return data ? crossrefCandidate(o(data).message) : null;
}

async function crossrefSearch(node: LineageNode, signal?: AbortSignal): Promise<Candidate[]> {
  const q = [bareTitle(node.title), node.creators, yearOf(node.year)].filter(Boolean).join(" ");
  const url = `${CROSSREF}/works?rows=6&select=DOI,title,subtitle,issued,published-print,created,author,editor,type`
    + `&query.bibliographic=${encodeURIComponent(q)}`;
  const data = await getJSON(url, lanes.crossrefQuery, signal);
  return a(o(o(data).message).items).map(crossrefCandidate).filter((c): c is Candidate => !!c);
}

interface OpenAccess { pdf?: string; url?: string }

function openAccessOf(work: unknown, doi?: string): OpenAccess {
  const w = o(work);
  const best = o(w.best_oa_location);
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  // The best location often has no PDF when another open copy does.
  const locations = [best, ...a(w.locations).map(o).filter((l) => l.is_oa)];
  const pdf = locations.map((l) => str(l.pdf_url)).find(Boolean);
  if (pdf) return { pdf };
  const landing = locations.map((l) => str(l.landing_page_url)).find(Boolean) ?? str(o(w.open_access).oa_url);
  if (!landing || !o(w.open_access).is_oa) return {};
  if (isPdfUrl(landing)) return { pdf: landing };
  // The DOI page is shown anyway; a repository page (PubMed Central…) is worth a link.
  const sameAsDoi = doi && extractDoi(landing) === doi && /(^|\.)doi\.org$/i.test(safeHost(landing));
  if (!sameAsDoi) return { url: landing };
  const other = locations.map((l) => str(l.landing_page_url)).find((u) => u && !/(^|\.)doi\.org$/i.test(safeHost(u)));
  return other ? { url: other } : {};
}

function keyParam(key: string): string {
  return key ? `&api_key=${encodeURIComponent(key)}` : "";
}

async function openalexByDoi(doi: string, key: string, signal?: AbortSignal): Promise<OpenAccess> {
  const data = await getJSON(
    `${OPENALEX}/works/doi:${encodeURIComponent(doi)}?select=best_oa_location,open_access,locations${keyParam(key)}`,
    lanes.openalex, signal,
  );
  return data ? openAccessOf(data, doi) : {};
}

/** Title search in OpenAlex (costs credits, so only with a key): for works
 *  Crossref has no record of, such as many older books. */
async function openalexSearch(node: LineageNode, key: string, signal?: AbortSignal): Promise<(Candidate & OpenAccess) | null> {
  if (!key) return null;
  const url = `${OPENALEX}/works?per_page=5&select=doi,title,publication_year,authorships,best_oa_location,open_access,locations`
    + `&search=${encodeURIComponent(bareTitle(node.title))}${keyParam(key)}`;
  const data = await getJSON(url, lanes.openalex, signal);
  const works = a(o(data).results);
  const cands = works.map((w) => {
    const x = o(w);
    const doi = typeof x.doi === "string" ? (extractDoi(x.doi) ?? "") : "";
    return {
      doi,
      title: String(x.title ?? ""),
      year: typeof x.publication_year === "number" ? x.publication_year : null,
      creators: a(x.authorships).map((p) => String(o(o(p).author).display_name ?? "")),
      type: "",
      ...openAccessOf(w, doi || undefined),
    };
  });
  return (choose(node, cands) as (Candidate & OpenAccess) | null) ?? null;
}

// ---------- the lookup ----------

export interface LookupOptions {
  /** DOI the model suggested, if any (unverified). */
  suggestedDoi?: string;
  openalexKey: string;
  signal?: AbortSignal;
}

/** Find a verified DOI and an open-access copy for a work. Returns `null`
 *  when nothing convincing turned up (the node then offers a search);
 *  throws LookupFailed when a service could not be reached. An open-access
 *  lookup that fails after a DOI was confirmed still returns the DOI. */
export async function lookupReference(node: LineageNode, opts: LookupOptions): Promise<NodeRef | null> {
  let found: Candidate | null = null;
  const suggested = opts.suggestedDoi ? extractDoi(opts.suggestedDoi) : null;
  if (suggested) {
    const rec = await crossrefByDoi(suggested, opts.signal);
    if (rec && choose(node, [rec])) found = rec;
  }
  if (!found) found = choose(node, await crossrefSearch(node, opts.signal));
  if (opts.signal?.aborted) return null;
  if (found) {
    const oa = await openalexByDoi(found.doi, opts.openalexKey, opts.signal).catch(() => ({}));
    return { doi: found.doi, ...oa, source: "lookup" };
  }
  const oa = await openalexSearch(node, opts.openalexKey, opts.signal);
  if (oa && (oa.doi || oa.pdf || oa.url)) {
    return {
      ...(oa.doi ? { doi: oa.doi } : {}),
      ...(oa.pdf ? { pdf: oa.pdf } : oa.url ? { url: oa.url } : {}),
      source: "lookup",
    };
  }
  return null;
}
