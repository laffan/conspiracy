// Portraits for person nodes, from Wikipedia.
//
// 1. Search English Wikipedia for the name and take each hit's lead image
//    (`prop=pageimages`, which returns freely licensed images only) and
//    Wikidata item.
// 2. Ask Wikidata whether each item is a human (P31 = Q5) and when they
//    were born and died (P569 / P570).
// 3. Take the first hit, in search order, whose title carries the node's
//    surname, that is a human, and whose lifetime fits the node's year
//    when the node has one. Nothing convincing → no portrait.
//
// Wikimedia allows unauthenticated browser clients 200 requests a minute
// (mediawiki.org/wiki/Wikimedia_APIs/Rate_limits); a lookup is two
// requests, sent one at a time through a lane. Inside the app the Rust
// side sends a descriptive User-Agent, which those limits ask for.

import type { LineageNode, NodePortrait } from "../canvas/types";
import { IS_TAURI } from "../platform/env";
import { Lane, getJSON } from "./references";

const WIKIPEDIA = "https://en.wikipedia.org/w/api.php";
const WIKIDATA = "https://www.wikidata.org/w/api.php";
const lane = new Lane(300);
const THUMB_PX = 240;

const o = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const a = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function headers(): Record<string, string> {
  return __TARGET__ === "app" && IS_TAURI ? { "User-Agent": "Conspiracy/1.0 (lineage-mapping app)" } : {};
}

/** Lower case, no accents, letters and digits only. */
export function nameTokens(s: string): string[] {
  return s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/\(.*?\)/g, " ").split(/[^a-z0-9]+/).filter(Boolean);
}

const PARTICLES = new Set(["de", "da", "di", "du", "van", "von", "der", "den", "la", "le", "of", "the", "jr", "sr", "ii", "iii"]);

/** Does the article title name the same person? The node's surname (its
 *  last significant word) must be a word of the title, and any other
 *  significant word must be one too, or match a title word's initial. */
export function namesMatch(nodeTitle: string, pageTitle: string): boolean {
  const want = nameTokens(nodeTitle).filter((t) => !PARTICLES.has(t));
  const have = nameTokens(pageTitle);
  if (!want.length || !have.length) return false;
  const surname = want[want.length - 1];
  if (!have.includes(surname)) return false;
  return want.slice(0, -1).every((t) => have.includes(t) || (t.length === 1 && have.some((h) => h[0] === t)));
}

/** Years named in a node's free-form date ("1926–1984", "c. 1920s", "384 BC"). */
export function yearsIn(s: string | undefined): number[] {
  if (!s) return [];
  const bc = /\b(bc|bce)\b/i.test(s);
  return [...s.matchAll(/\d{3,4}/g)].map((m) => (bc ? -Number(m[0]) : Number(m[0])));
}

function wikidataYear(claims: Record<string, unknown>, prop: string): number | null {
  const time = o(o(o(o(a(claims[prop])[0]).mainsnak).datavalue).value).time;
  const m = typeof time === "string" ? /^([+-])0*(\d+)-/.exec(time) : null;
  return m ? (m[1] === "-" ? -Number(m[2]) : Number(m[2])) : null;
}

/** Is a node year plausible for someone with this lifetime? Works and
 *  influence can come late, so the window runs a few years either side. */
export function lifetimeFits(years: number[], born: number | null, died: number | null): boolean {
  if (!years.length || born == null) return true;
  const end = died ?? born + 105;
  return years.some((y) => y >= born - 2 && y <= end + 2);
}

interface Hit { title: string; thumb: string; file?: string; qid: string; index: number }

export async function findPortrait(n: Pick<LineageNode, "title" | "year">, signal?: AbortSignal): Promise<NodePortrait | null> {
  const name = n.title.trim();
  if (!name) return null;
  const q = new URLSearchParams({
    action: "query", format: "json", formatversion: "2", origin: "*",
    generator: "search", gsrsearch: name, gsrlimit: "5", gsrnamespace: "0",
    prop: "pageimages|pageprops", piprop: "thumbnail|name", pithumbsize: String(THUMB_PX),
    ppprop: "wikibase_item", redirects: "1",
  });
  const data = await getJSON(`${WIKIPEDIA}?${q}`, lane, signal, headers());
  const hits: Hit[] = a(o(o(data).query).pages).map((p) => {
    const page = o(p);
    return {
      title: String(page.title ?? ""),
      thumb: String(o(page.thumbnail).source ?? ""),
      file: typeof page.pageimage === "string" ? page.pageimage : undefined,
      qid: String(o(page.pageprops).wikibase_item ?? ""),
      index: typeof page.index === "number" ? page.index : 99,
    };
  }).filter((h) => h.thumb && h.qid && namesMatch(name, h.title))
    .sort((x, y) => x.index - y.index);
  if (!hits.length || signal?.aborted) return null;

  const w = new URLSearchParams({
    action: "wbgetentities", format: "json", origin: "*",
    ids: hits.map((h) => h.qid).join("|"), props: "claims",
  });
  const entities = o(o(await getJSON(`${WIKIDATA}?${w}`, lane, signal, headers())).entities);
  const years = yearsIn(n.year);
  for (const h of hits) {
    const claims = o(o(entities[h.qid]).claims);
    const human = a(claims.P31).some((c) => o(o(o(c).mainsnak).datavalue).value && o(o(o(o(c).mainsnak).datavalue).value).id === "Q5");
    if (!human) continue;
    if (!lifetimeFits(years, wikidataYear(claims, "P569"), wikidataYear(claims, "P570"))) continue;
    return {
      src: h.thumb,
      page: `https://en.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, "_"))}`,
      credit: h.file ? `https://en.wikipedia.org/wiki/File:${encodeURIComponent(h.file)}` : undefined,
    };
  }
  return null;
}
