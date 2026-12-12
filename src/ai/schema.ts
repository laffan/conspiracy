// JSON schemas for the model's answers, and sanitizers for what comes back.
//
// Both providers are asked for structured output against these schemas
// (Anthropic `output_config.format`, OpenAI `text.format` in strict mode),
// so every property is required and no extra ones are allowed. Neither
// provider is trusted to honour counts or ranges, so the sanitizers clamp
// lengths, drop dangling references and enforce the node / depth limits.

import { NODE_KINDS, type NodeKind } from "../canvas/types";
import { extractDoi } from "../refs/references";
import { parseYear } from "../canvas/dates";

const str = (description: string) => ({ type: "string", description });

const NODE_PROPS = {
  title: str("Short name of the person, work, concept, theory, movement, event or institution (at most ~6 words)."),
  summary: str("One very brief sentence (at most ~22 words) on what it is and why it matters in this lineage."),
  kind: { type: "string", enum: NODE_KINDS, description: "What sort of thing this is." },
  year: str("A date label such as \"1998\", \"1920s\" or \"c. 350 BCE\"; empty string when not meaningful or not known."),
  creators: str("For a work (paper, book, chapter, film…): its authors' or editors' family names, comma-separated, e.g. \"van Dijck\". Empty string for anything that is not a work."),
  visual: {
    type: "boolean",
    description: "True for a work that is something seen rather than read: a painting, photograph, sculpture, building, film, poster, print, installation. False for texts (books, papers, essays) and for anything that is not a work.",
  },
  doi: str("For a work: its DOI, e.g. \"10.1515/9780804779517\", only if you know it exactly. DOIs are checked against Crossref; an empty string is always better than a guess."),
  start: str("For the timeline, a plain year number (negative for BCE, e.g. \"-350\"): a person's birth year, a work's first publication, the year a concept or theory was put forward, the year a movement, institution or event began. Empty string when not known; never guess."),
  end: str("A plain year number: a person's death year, or the year a movement, institution or event ended. Empty string for works, concepts and theories, for living people, and when not known."),
  links: {
    type: "array",
    description: "2–4 short labels (2–5 words) naming directions this lineage could be followed further from this node, not already shown in the graph.",
    items: { type: "string" },
  },
} as const;

const NODE_KEYS = ["title", "summary", "kind", "year", "creators", "visual", "doi", "start", "end", "links"];

export const GRAPH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["nodes", "edges"],
  properties: {
    nodes: {
      type: "array",
      description: "The lineage's nodes. The first node is the subject of the prompt.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", ...NODE_KEYS],
        properties: { key: str("A short unique id for this node, e.g. \"n1\"."), ...NODE_PROPS },
      },
    },
    edges: {
      type: "array",
      description: "Connections leading outward from the subject. Every node except the first must be reachable from the first.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["from", "to", "label"],
        properties: {
          from: str("Key of the node nearer the subject."),
          to: str("Key of the node further out."),
          label: str("One or two lowercase words that read naturally as \"<from> <label> <to>\", e.g. \"draws on\", \"critiques\", \"coined by\"."),
        },
      },
    },
  },
} as const;

export const EXPANSION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["connections"],
  properties: {
    connections: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["existingId", "label", ...NODE_KEYS],
        properties: {
          existingId: str("Id of a node already in the graph when the connection leads to it; otherwise an empty string and the remaining fields describe a new node."),
          label: str("One or two lowercase words for the connection, reading \"<source> <label> <target>\"."),
          ...NODE_PROPS,
        },
      },
    },
  },
} as const;

const { title: _title, ...FILL_NODE_PROPS } = NODE_PROPS;

export const FILL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "kind", "year", "creators", "visual", "doi", "start", "end", "links", "edgeLabels"],
  properties: {
    ...FILL_NODE_PROPS,
    edgeLabels: {
      type: "array",
      description: "Labels for the unlabelled connections listed in the request.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "label"],
        properties: { id: str("The connection id."), label: str("One or two lowercase words.") },
      },
    },
  },
} as const;

export const DATES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["dates"],
  properties: {
    dates: {
      type: "array",
      description: "One entry for each node listed in the request.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "start", "end"],
        properties: {
          id: str("The node id, as given in brackets."),
          start: NODE_PROPS.start,
          end: NODE_PROPS.end,
        },
      },
    },
  },
} as const;

export function sanitizeDates(v: unknown, valid: Set<string>): { id: string; start?: number; end?: number }[] {
  const seen = new Set<string>();
  const out: { id: string; start?: number; end?: number }[] = [];
  for (const x of arr(obj(v).dates)) {
    const o = obj(x);
    const id = clean(o.id, 64);
    if (!valid.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, start: parseYear(o.start), end: parseYear(o.end) });
  }
  return out;
}

export const LABEL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["label"],
  properties: { label: str("One or two lowercase words for the connection, reading \"<source> <label> <target>\".") },
} as const;

// ---------- sanitizers ----------

export interface NodeDraft {
  title: string;
  summary: string;
  kind: NodeKind;
  year: string;
  creators: string;
  /** A work that is something seen (a painting, a film…): it gets a picture. */
  visual: boolean;
  /** Unverified until the reference lookup confirms it. */
  doi: string;
  /** Years for the timeline (negative for BCE). */
  start?: number;
  end?: number;
  links: string[];
}

export interface GraphDraft {
  nodes: (NodeDraft & { key: string })[];
  edges: { from: string; to: string; label: string }[];
}

export interface ConnectionDraft extends NodeDraft {
  existingId: string;
  label: string;
}

export interface FillDraft extends Omit<NodeDraft, "title"> {
  edgeLabels: { id: string; label: string }[];
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function clean(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  const s = v.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

export function cleanLabel(v: unknown): string {
  return clean(v, 32).replace(/[.;:]+$/, "").toLowerCase();
}

function node(v: unknown): NodeDraft {
  const o = obj(v);
  const kind = NODE_KINDS.includes(o.kind as NodeKind) ? (o.kind as NodeKind) : "other";
  const links = arr(o.links).map((l) => clean(l, 60)).filter(Boolean);
  return {
    title: clean(o.title, 90),
    summary: clean(o.summary, 280),
    kind,
    year: clean(o.year, 32),
    creators: clean(o.creators, 120),
    visual: o.visual === true && kind === "work",
    doi: typeof o.doi === "string" ? (extractDoi(o.doi) ?? "") : "",
    start: parseYear(o.start),
    end: parseYear(o.end),
    links: [...new Set(links)].slice(0, 5),
  };
}

/** Keep at most `maxNodes` nodes no more than `maxDepth` levels from the
 *  first and at most `maxPerLevel` at any level, all reachable from it, in
 *  breadth-first order. A node cut for its level takes the nodes only it
 *  leads to with it. */
export function sanitizeGraph(v: unknown, maxNodes: number, maxDepth: number, maxPerLevel = Infinity): GraphDraft {
  const o = obj(v);
  const raw = arr(o.nodes).map((n, i) => {
    const key = clean(obj(n).key, 40) || `n${i + 1}`;
    return { key, ...node(n) };
  }).filter((n) => n.title);
  const seen = new Set<string>();
  const nodes = raw.filter((n) => (seen.has(n.key) ? false : (seen.add(n.key), true)));
  if (nodes.length === 0) return { nodes: [], edges: [] };
  const keys = new Set(nodes.map((n) => n.key));
  const edges = arr(o.edges).map((e) => {
    const x = obj(e);
    return { from: clean(x.from, 40), to: clean(x.to, 40), label: cleanLabel(x.label) };
  }).filter((e) => keys.has(e.from) && keys.has(e.to) && e.from !== e.to);

  const rootKey = nodes[0].key;
  const depth = new Map<string, number>([[rootKey, 0]]);
  const order = [rootKey];
  const perLevel = new Map<number, number>();
  for (let i = 0; i < order.length && order.length < maxNodes; i++) {
    const k = order[i];
    const d = depth.get(k)!;
    if (d >= maxDepth) continue;
    for (const e of edges) {
      if (e.from !== k || depth.has(e.to)) continue;
      const count = perLevel.get(d + 1) ?? 0;
      if (count >= maxPerLevel) break;
      perLevel.set(d + 1, count + 1);
      depth.set(e.to, d + 1);
      order.push(e.to);
      if (order.length >= maxNodes) break;
    }
  }
  const kept = new Set(order);
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const dedupe = new Set<string>();
  return {
    nodes: order.map((k) => byKey.get(k)!),
    edges: edges.filter((e) => {
      if (!kept.has(e.from) || !kept.has(e.to)) return false;
      const id = `${e.from}>${e.to}`;
      if (dedupe.has(id)) return false;
      dedupe.add(id);
      return true;
    }),
  };
}

export function sanitizeExpansion(v: unknown, max: number, validIds: Set<string>): ConnectionDraft[] {
  const out: ConnectionDraft[] = [];
  const used = new Set<string>();
  for (const c of arr(obj(v).connections)) {
    const o = obj(c);
    const existingId = typeof o.existingId === "string" && validIds.has(o.existingId.trim()) ? o.existingId.trim() : "";
    const d = { ...node(c), existingId, label: cleanLabel(o.label) };
    if (!existingId && !d.title) continue;
    const k = existingId || d.title.toLowerCase();
    if (used.has(k)) continue;
    used.add(k);
    out.push(d);
    if (out.length >= max) break;
  }
  return out;
}

export function sanitizeFill(v: unknown): FillDraft {
  const o = obj(v);
  const { title: _t, ...rest } = node({ ...o, title: "-" });
  return {
    ...rest,
    edgeLabels: arr(o.edgeLabels).map((x) => ({ id: clean(obj(x).id, 64), label: cleanLabel(obj(x).label) })).filter((x) => x.id && x.label),
  };
}
