// Prompts. The system prompt is shared; each task adds its own request,
// with the part of the graph the model needs to see written out as plain
// text (titles, kinds, years, ids, and the labelled connections).

import type { BoardState } from "../canvas/state";
import type { LineageNode } from "../canvas/types";
import type { ProjectView } from "../project/model";

export const SYSTEM = `You help a researcher map conceptual lineages: how ideas, people, works, theories, movements, events and institutions connect, and where a concept comes from. Your answers are drawn as a minimalist flowchart: each node has a short title, one very brief summary sentence, and a few "links" — short labels naming directions the researcher could follow next. Connections carry a one- or two-word label.

Guidelines:
- Be accurate. Use only people, works and ideas you are confident exist, with correct names, titles and dates. Prefer well-documented, citable connections. When a connection is interpretive rather than documented, label it accordingly ("parallels", "echoes") instead of asserting influence.
- Titles: the name as it is usually written (a person's full name; a work's title, with its author in the summary if not obvious).
- Works: when a specific paper, book, chapter or film matters, make it its own node of kind "work" with its exact title, its authors' or editors' family names in "creators", and its year of first publication. Give a DOI only when you know it exactly; DOIs are verified and links to the work are found automatically, so never invent one.
- Visual works: when a work is something seen rather than read — a painting, photograph, sculpture, building, film, poster, print, installation — set "visual" to true (its picture is found automatically) and put its makers' family names in "creators". Texts, and anything that is not a work, have "visual" false.
- Summaries: one sentence, at most about 22 words, saying what the node is and why it matters to this lineage. No filler like "This is…".
- Years: the year of the work or event, a person's active period or birth–death years, or an empty string when unknown or not meaningful. Never guess a precise year.
- Dates: every map can also be shown as a timeline, so give "start" (and "end" where it applies) as plain years for every node whose dates you know — birth and death, first publication, when a concept was put forward, when a movement or institution began and ended. Leave them empty only when you don't know them.
- Connection labels: one or two lowercase words that read naturally as "<source> <label> <target>" — e.g. "draws on", "critiques", "extends", "coined by", "builds on", "responds to", "parallels", "applied in". Vary them; be specific.
- Links: 2–4 short labels (2–5 words) for promising directions from that node that are not already in the graph, such as a related thinker, an earlier source, a debate, a later application.
- Favour depth over breadth: follow the most important threads several steps rather than fanning out wide from one node. Avoid trivial or redundant nodes.`;

const KIND_WORD: Record<string, string> = {
  concept: "concept", person: "person", work: "work", theory: "theory",
  movement: "movement", event: "event", institution: "institution", other: "",
};

function describe(n: LineageNode): string {
  const meta = [KIND_WORD[n.kind ?? ""], n.year].filter(Boolean).join(", ");
  return `${n.title || "(untitled)"}${meta ? ` (${meta})` : ""}`;
}

/** What a timeline-centred build asks for on top of the usual graph. */
function timelineEmphasis(): string {
  return `The researcher will read this first as a timeline, so choose the nodes to trace the subject through time: its earliest sources, the people, works, events and institutions at each turning point, and where it stands now. Spread them across the whole period the subject spans rather than bunching them in one decade. Every node needs dates: give "start" (and "end" where it applies) for each. Prefer nodes that can be dated, and include an undatable one only when it is essential. The connections still matter as much as in any graph: they say how each node leads to the next, and the researcher can switch to the graph view at any time.`;
}

/** The size of a graph, said the same way for a new map and a subgraph. */
function shape(maxNodes: number, maxDepth: number, maxPerLevel: number, from: string): string {
  return `Go up to ${maxDepth} levels out from ${from} and use at most ${maxNodes} nodes in total, with no more than ${maxPerLevel} nodes at any one level (a node's level is the number of connections between it and the first node). Favour depth over breadth: rather than many parallel nodes one step out, follow the two or three most important threads several steps further, each node leading to the next. Fewer, well-chosen nodes are better than padding.`;
}

export function graphPrompt(subject: string, maxNodes: number, maxDepth: number, maxPerLevel: number, view: ProjectView, instruction?: string): string {
  const first = view === "timeline"
    ? `The first node is the subject itself, with the years it spans if it has them (when a field emerged, a movement's years, a person's life). From it, follow the threads that show how the subject developed over time: what it grew out of, the turning points along the way, and, where relevant, what it gave rise to.`
    : `The first node is the subject itself. From it, expand outward across the most likely and most illuminating threads: what the subject owes itself to (sources, influences, the theories it appropriates or answers), and, where relevant, what it gave rise to.`;
  return `Build the lineage of: ${subject}

Interpret the subject as written — a name, a phrase, or a description such as "memory scholar José van Dijck" each points somewhere slightly different; follow that emphasis.

${first} ${shape(maxNodes, maxDepth, maxPerLevel, "the subject")}
${view === "timeline" ? `\n${timelineEmphasis()}\n` : ""}
Every node other than the first must be reachable from the first by following connections from "from" to "to".${instruction ? `\n\nAdditional instructions from the researcher: ${instruction}` : ""}`;
}

/** Where a node stands in its graph, written out for a subgraph made
 *  from it (the board is about to switch to the new project). */
export function subgraphContext(st: BoardState, nodeId: string, subject: string): string {
  const node = st.getNode(nodeId);
  if (!node) return "";
  const title = (id: string) => st.getNode(id)?.title || "(untitled)";
  const into = st.incoming(nodeId).filter((e) => st.getNode(e.from)).map((e) => `- ${title(e.from)} —${e.label || "?"}→ ${node.title}`);
  const out = st.outgoing(nodeId).filter((e) => st.getNode(e.to)).map((e) => `- ${node.title} —${e.label || "?"}→ ${title(e.to)}`);
  const chain = ancestry(st, nodeId).map(describe).join(" → ");
  return [
    subject ? `The existing map started from: ${subject}` : "",
    `Path to the node on that map: ${chain}`,
    node.summary ? `Its summary there: ${node.summary}` : "",
    node.creators ? `Creators: ${node.creators}` : "",
    `Its connections there:\n${[...into, ...out].slice(0, 40).join("\n") || "(none)"}`,
  ].filter(Boolean).join("\n");
}

export function subgraphPrompt(node: LineageNode, focus: string, context: string, maxNodes: number, maxDepth: number, maxPerLevel: number, view: ProjectView): string {
  return `Build a new lineage graph from one node of an existing map, in the direction the researcher asks for.

The node: ${describe(node)}
${context}

How the researcher wants this node used in the new graph: "${focus}"

Read that direction carefully: it decides which way the graph runs. For example, for a person, "intellectual influences" means the people, works and ideas they drew on, while "influenced" means those who drew on them; the two graphs should share almost nothing. The node's role on the existing map does not limit the new graph.

The first node is the node itself, with the same title ("${node.title}"). From it, follow the researcher's direction outward. ${shape(maxNodes, maxDepth, maxPerLevel, "the node")}

Every node other than the first must be reachable from the first by following connections from "from" to "to". "from" is the node nearer the first node; each label must read naturally as "<from> <label> <to>" in that direction, e.g. "draws on" or "studied under" towards sources, "influenced" or "taken up by" towards successors. Give the first node a summary and links that fit this direction.${view === "timeline" ? `\n\n${timelineEmphasis()}` : ""}`;
}

/** Root-to-node chain (via first parents) for context. */
export function ancestry(st: BoardState, id: string): LineageNode[] {
  const chain: LineageNode[] = [];
  const seen = new Set<string>();
  let cur: string | undefined = id;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const n = st.getNode(cur);
    if (!n) break;
    chain.unshift(n);
    cur = st.incoming(cur).find((e) => st.getNode(e.from))?.from;
  }
  return chain;
}

/** The whole graph as text, capped for very large boards. */
export function graphContext(st: BoardState, limit = 160): string {
  const nodes = st.nodes().slice(0, limit);
  const ids = new Set(nodes.map((n) => n.id));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const lines = nodes.map((n) => `- [${n.id}] ${describe(n)}`);
  const edges = st.edges
    .filter((e) => ids.has(e.from) && ids.has(e.to))
    .slice(0, limit * 2)
    .map((e) => `- ${byId.get(e.from)!.title || e.from} —${e.label || "?"}→ ${byId.get(e.to)!.title || e.to}`);
  return `Nodes already in the graph (id in brackets):\n${lines.join("\n") || "(none)"}\n\nConnections already in the graph:\n${edges.join("\n") || "(none)"}`;
}

export function expansionPrompt(opts: {
  st: BoardState;
  node: LineageNode;
  subject: string;
  link?: string;
  count: number;
  instruction?: string;
}): string {
  const { st, node, link, count, instruction } = opts;
  const chain = ancestry(st, node.id).map(describe).join(" → ");
  const focus = link
    ? `Follow the direction "${link}" from the node "${node.title}".`
    : `Find further connections from the node "${node.title}".`;
  return `${opts.subject ? `The graph started from: ${opts.subject}\n` : ""}Path to the node: ${chain}

The node: [${node.id}] ${describe(node)}
${node.summary ? `Summary: ${node.summary}\n` : ""}
${focus} Give exactly ${count} connections leading from this node.

A connection may point to a node that is already in the graph (set existingId to its id) when that is the right destination; otherwise describe a new node. Don't create a new node that duplicates one already present, and don't repeat connections that already exist.${instruction ? `\n\nAdditional instructions from the researcher: ${instruction}` : ""}

${graphContext(st)}`;
}

export function fillPrompt(st: BoardState, node: LineageNode, subject: string): string {
  const incoming = st.incoming(node.id).map((e) => ({ e, other: st.get(e.from) }));
  const outgoing = st.outgoing(node.id).map((e) => ({ e, other: st.get(e.to) }));
  const title = (s: unknown) => (s && typeof s === "object" && "title" in s ? (s as LineageNode).title : "") || "(untitled)";
  const unlabelled = [
    ...incoming.filter((x) => !x.e.label).map((x) => `- [${x.e.id}] ${title(x.other)} → ${node.title}`),
    ...outgoing.filter((x) => !x.e.label).map((x) => `- [${x.e.id}] ${node.title} → ${title(x.other)}`),
  ];
  const neighbours = [
    ...incoming.filter((x) => x.e.label).map((x) => `- ${title(x.other)} —${x.e.label}→ (this node)`),
    ...outgoing.filter((x) => x.e.label).map((x) => `- (this node) —${x.e.label}→ ${title(x.other)}`),
  ];
  return `${subject ? `The graph started from: ${subject}\n` : ""}Fill in a node the researcher has titled: "${node.title}"
${node.summary ? `Their summary so far: ${node.summary}\n` : ""}${node.links.length ? `Links they listed: ${node.links.map((l) => l.label).join("; ")}\n` : ""}
Its labelled connections:
${neighbours.join("\n") || "(none)"}

Unlabelled connections to label (give each a one- or two-word label):
${unlabelled.join("\n") || "(none)"}

Write the node's summary, kind, year, creators and DOI (for a work) and links in the context of this graph.

${graphContext(st, 80)}`;
}

export function labelPrompt(st: BoardState, fromId: string, toId: string): string {
  const a = st.get(fromId), b = st.get(toId);
  const text = (s: typeof a) => {
    if (!s) return "(missing)";
    if (s.type === "node") return `${describe(s)}${s.summary ? ` — ${s.summary}` : ""}`;
    if (s.type === "note") return `a note: "${s.text.slice(0, 200)}"`;
    return s.type;
  };
  return `Label the connection from:\n  ${text(a)}\nto:\n  ${text(b)}\n\nGive one or two lowercase words that read naturally as "<source> <label> <target>".`;
}

/** System prompt for a node's follow-up chat: how to answer, and the node
 *  with its surroundings on the map. */
export function chatSystem(st: BoardState, node: LineageNode, subject: string): string {
  const chain = ancestry(st, node.id).map(describe).join(" → ");
  const title = (id: string) => st.getNode(id)?.title || "(untitled)";
  const into = st.incoming(node.id).filter((e) => st.getNode(e.from))
    .map((e) => `- ${title(e.from)} —${e.label || "?"}→ (this node)`);
  const out = st.outgoing(node.id).filter((e) => st.getNode(e.to))
    .map((e) => `- (this node) —${e.label || "?"}→ ${title(e.to)}`);
  const others = st.nodes().filter((n) => n.id !== node.id).slice(0, 120).map(describe);
  const ref = node.ref?.doi ? `DOI: ${node.ref.doi}\n` : "";
  return `You answer a researcher's follow-up questions about one node of their map of a conceptual lineage (how ideas, people, works, theories, movements, events and institutions connect).

How to answer:
- Plain prose, no Markdown headings or bold. Use a short list only when the question asks for several items.
- Concise: usually two to five sentences, at most about 180 words unless the researcher asks for more.
- Be accurate. Say when something is uncertain, contested or interpretive. Never invent sources, quotations, page numbers, dates or DOIs; name a work only when you are confident it exists, with its author and year.
- Answer about this node in the context of the map, and mention a connection to another node on the map when it helps.

${subject ? `The map started from: ${subject}\n` : ""}Path to the node: ${chain}
The node: ${describe(node)}
${node.summary ? `Summary: ${node.summary}\n` : ""}${node.creators ? `Creators: ${node.creators}\n` : ""}${ref}
Connections into it:
${into.join("\n") || "(none)"}

Connections out of it:
${out.join("\n") || "(none)"}

Other nodes on the map: ${others.join("; ") || "(none)"}`;
}

/** Years for nodes on the timeline. */
export function datesPrompt(nodes: LineageNode[], subject: string): string {
  const lines = nodes.map((n) => `- [${n.id}] ${describe(n)}${n.creators ? `, by ${n.creators}` : ""}${n.summary ? ` — ${n.summary}` : ""}`);
  return `${subject ? `The map is about: ${subject}\n` : ""}Give the years of each of these nodes, for a timeline:
- a person: birth and death years (no end year if they are alive);
- a work: the year of first publication (or completion), no end year;
- a concept or theory: the year it was first put forward, no end year;
- a movement, institution or event: the years it began and ended (no end year if it continues).

Use years as plain numbers, negative for BCE. Leave a year empty rather than guess; a decade or period you are sure of may be given by its first year. Where a node already has a date label, keep to it unless it is plainly wrong.

${lines.join("\n")}`;
}
