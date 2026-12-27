// What the AI does to the board:
//
//   buildInitialGraph  prompt → a lineage of up to N nodes / D levels,
//                      laid out left to right from the subject
//   expandLink         a node's link → `expandCount` new connections
//                      leaving from that link's dot
//   expandNode         the same from the node as a whole
//   fillNode           a titled node → summary, kind, year, links, and
//                      labels for its unlabelled connections
//   labelConnection    a hand-drawn connection → a one- or two-word label
//
// Works the model names are then handed to the RefController, which looks
// up their DOI and an open-access PDF (src/refs).
//
// Every request shows a busy state on the nodes / links it concerns, can
// run alongside others, and is cancellable. Results are written into the
// board as one undoable step; anything the user typed meanwhile wins.

import type { ProjectView } from "../project/model";
import type { Board } from "../canvas/board";
import type { Edge, LineageNode, NodeLink, Point } from "../canvas/types";
import { DEFAULT_NODE_WIDTH } from "../canvas/types";
import { generateId, getShapeBounds, unionBounds } from "../canvas/utils";
import { settings } from "../settings/settings";
import { completeJSON, hasKey, providerLabel, streamText, toAIError } from "./providers";
import {
  DATES_SCHEMA, EXPANSION_SCHEMA, FILL_SCHEMA, GRAPH_SCHEMA, LABEL_SCHEMA,
  cleanLabel, sanitizeDates, sanitizeExpansion, sanitizeFill, sanitizeGraph, type ConnectionDraft, type NodeDraft,
} from "./schema";
import { SYSTEM, chatSystem, datesPrompt, expansionPrompt, fillPrompt, graphPrompt, labelPrompt, subgraphPrompt } from "./prompts";
import { askText } from "../ui/popover";
import { formatSpan, formatYear, makeDates, nodeSpan } from "../canvas/dates";
import type { RefController } from "../refs/controller";

export interface ToastAction { label: string; run: () => void }

export interface AIHost {
  toast(message: string, action?: ToastAction): void;
  openSettings(tab?: "appearance" | "ai"): void;
  /** The current project's base prompt. */
  subject(): string;
  setSubject(subject: string): void;
  /** How the open project is seen; a new graph is built centred on it. */
  view(): ProjectView;
  onBusyChange(busy: boolean): void;
}

const MAX_TOKENS = { graph: 32000, expand: 16000, fill: 8000, label: 4000, chat: 8000 };

export class AIController {
  private jobs = new Map<number, AbortController>();
  private seq = 0;

  constructor(private board: Board, private host: AIHost, private refs?: RefController) {}

  get busy(): boolean {
    return this.jobs.size > 0;
  }

  cancelAll(): void {
    for (const c of this.jobs.values()) c.abort();
  }

  private ready(explicit = true): boolean {
    const ai = settings.value.ai;
    if (hasKey(ai)) return true;
    if (explicit) {
      this.host.toast(`Add your ${providerLabel(ai.provider)} API key to use the AI.`, {
        label: "Open settings", run: () => this.host.openSettings("ai"),
      });
    }
    return false;
  }

  private async run<T>(fn: (signal: AbortSignal) => Promise<T>, quiet = false): Promise<T | null> {
    const id = ++this.seq;
    const ac = new AbortController();
    this.jobs.set(id, ac);
    this.host.onBusyChange(true);
    try {
      return await fn(ac.signal);
    } catch (e) {
      const err = toAIError(e);
      console.warn("AI request failed:", e);
      if (err.kind !== "aborted" && !quiet) {
        this.host.toast(err.message, err.kind === "auth"
          ? { label: "Open settings", run: () => this.host.openSettings("ai") }
          : undefined);
      }
      return null;
    } finally {
      this.jobs.delete(id);
      this.host.onBusyChange(this.busy);
    }
  }

  /** Show elapsed seconds on a node while a request runs. */
  private ticker(nodeId: string, label: string): () => void {
    const st = this.board.state;
    const t0 = performance.now();
    st.setNodeBusy(nodeId, `${label}…`);
    const timer = window.setInterval(() => {
      if (!st.getNode(nodeId)) return;
      st.setNodeBusy(nodeId, `${label}… ${Math.round((performance.now() - t0) / 1000)}s`);
    }, 1000);
    return () => {
      clearInterval(timer);
      st.setNodeBusy(nodeId, null);
    };
  }

  // ---------- initial graph ----------

  /** Build a graph from the subject, centred on the open project's view:
   *  a timeline-centred build asks for nodes spread through time, every one
   *  dated; a graph-centred one for the clearest threads (dated too, where
   *  the years are known). Both are connected graphs. */
  async buildInitialGraph(subject: string, instruction?: string): Promise<void> {
    subject = subject.trim();
    if (!subject || !this.ready()) return;
    this.host.setSubject(subject);
    const view = this.host.view();
    await this.buildGraph({ title: subject }, (ai) => graphPrompt(subject, ai.maxNodes, ai.maxDepth, ai.maxPerLevel, view, instruction), false,
      view === "timeline" ? "Building the timeline" : "Building the lineage");
  }

  /** Build the graph of a new subgraph project (already open) from a node
   *  of its parent: the node comes along as the root, with its kind, date,
   *  sources and photo; the AI follows `focus` from it. */
  async buildSubgraph(source: LineageNode, focus: string, context: string): Promise<void> {
    if (!this.ready()) return;
    const root: Partial<LineageNode> = {
      title: source.title, kind: source.kind, year: source.year, dates: source.dates, summary: source.summary,
      creators: source.creators, ref: source.ref, portrait: source.portrait, image: source.image,
      origin: source.origin, edited: source.edited,
    };
    const view = this.host.view();
    await this.buildGraph(root, (ai) => subgraphPrompt(source, focus, context, ai.maxNodes, ai.maxDepth, ai.maxPerLevel, view), true,
      view === "timeline" ? "Building the timeline" : "Building the lineage");
  }

  /** Can the AI run? Says what is missing (the API key) if not. */
  canRun(): boolean {
    return this.ready();
  }

  private async buildGraph(rootPatch: Partial<LineageNode>, prompt: (ai: typeof settings.value.ai) => string, keepTitle: boolean, busyLabel: string): Promise<void> {
    const b = this.board;
    const st = b.state;
    const ai = { ...settings.value.ai };

    // The subject appears at once as the root, busy, where the graph will
    // grow from: below anything already on the board, or on the left of
    // the view of an empty one.
    const existing = b.contentBounds();
    const view = b.viewportWorld();
    const at: Point = existing
      ? { x: existing.minX, y: existing.maxY + 180 }
      : { x: view.minX + (view.maxX - view.minX) * 0.08, y: (view.minY + view.maxY) / 2 - 40 };
    const root = b.addNode(at, { ...rootPatch, root: true }, false);
    if (existing) b.focusShape(root.id, false);
    const stop = this.ticker(root.id, busyLabel);
    let result: unknown;
    try {
      result = await this.run((signal) => completeJSON(ai, {
        name: "lineage_graph",
        system: SYSTEM,
        user: prompt(ai),
        schema: GRAPH_SCHEMA as unknown as Record<string, unknown>,
        maxTokens: MAX_TOKENS.graph,
        signal,
      }));
    } finally {
      stop();
    }
    if (!result || !st.getNode(root.id)) return;
    const g = sanitizeGraph(result, Math.max(1, ai.maxNodes), Math.max(1, ai.maxDepth), Math.max(1, ai.maxPerLevel));
    if (g.nodes.length === 0) {
      this.host.toast("The model returned no nodes. Try rephrasing the prompt.");
      return;
    }
    const ids = new Map<string, string>([[g.nodes[0].key, root.id]]);
    const [first, ...rest] = g.nodes;
    // What the root already has (a subgraph's node) is kept; the summary
    // and links are written for this graph.
    st.patchShape<LineageNode>(root.id, (n) => ({
      ...n,
      title: keepTitle ? n.title : first.title || n.title,
      summary: first.summary || n.summary,
      kind: n.kind && n.kind !== "other" ? n.kind : first.kind,
      year: n.year || first.year || undefined,
      dates: n.dates ?? makeDates(first.start, first.end, n.year || first.year || undefined),
      creators: n.creators || first.creators || undefined,
      visual: n.visual ?? (first.visual || undefined),
      links: toLinks(first.links),
      // What it says here is the AI's.
      origin: "ai",
      edited: undefined,
    }));
    const suggested = new Map<string, string>();
    if (first.doi && !st.getNode(root.id)!.ref) suggested.set(root.id, first.doi);
    const created = rest.map((d) => {
      const n = toNode(d, at);
      ids.set(d.key, n.id);
      if (d.doi) suggested.set(n.id, d.doi);
      return n;
    });
    st.addShapes(created);
    st.addEdges(g.edges.map((e) => ({ id: generateId("e"), from: ids.get(e.from)!, to: ids.get(e.to)!, label: e.label })));
    const all = new Set([root.id, ...created.map((n) => n.id)]);
    st.setSelection([]);
    b.arranger.run();
    st.recordHistory();
    const bounds = unionBounds([...all].map((id) => getShapeBounds(st.get(id)!)));
    if (bounds) b.fitBounds(bounds, { maxZoom: 1 });
    this.refs?.find([...all], suggested);
  }

  // ---------- expansion ----------

  async expandLink(nodeId: string, linkId: string, instruct: boolean, at: Point): Promise<void> {
    const st = this.board.state;
    const node = st.getNode(nodeId);
    const link = node?.links.find((l) => l.id === linkId);
    if (!node || !link || st.busyLinks.has(linkId)) return;
    if (!link.label.trim()) {
      // An unlabelled row that already carries a connection reads as its
      // target: clicking it goes there. An empty new row asks for a label.
      const target = st.edges.find((e) => e.fromLink === linkId)?.to;
      if (target) this.board.focusShape(target);
      else this.board.editor.start(nodeId, `link:${linkId}`);
      return;
    }
    if (!this.ready()) return;
    let instruction: string | undefined;
    if (instruct) {
      const v = await askText(at, {
        title: `Follow “${link.label}”`,
        placeholder: "Instructions — e.g. “only primary sources”, “stay in 20th-century French theory”",
      });
      if (v == null) return;
      instruction = v;
    }
    await this.expand(nodeId, link, instruction);
  }

  async expandNode(nodeId: string, instruct: boolean, at: Point): Promise<void> {
    const node = this.board.state.getNode(nodeId);
    if (!node) return;
    if (!node.title.trim()) {
      this.board.editor.start(nodeId, "title");
      return;
    }
    if (!this.ready()) return;
    let instruction: string | undefined;
    if (instruct) {
      const v = await askText(at, {
        title: `Connections from “${node.title}”`,
        placeholder: "Instructions — e.g. “who did this influence?”, “critics only”",
      });
      if (v == null) return;
      instruction = v;
    }
    await this.expand(nodeId, null, instruction);
  }

  private async expand(nodeId: string, link: NodeLink | null, instruction?: string): Promise<void> {
    const st = this.board.state;
    const ai = { ...settings.value.ai };
    const count = Math.max(1, Math.min(8, ai.expandCount));
    if (link) st.setLinkBusy(link.id, true);
    const stop = this.ticker(nodeId, link ? `Following “${truncate(link.label, 28)}”` : "Finding connections");
    let result: unknown;
    try {
      result = await this.run((signal) => completeJSON(ai, {
        name: "lineage_connections",
        system: SYSTEM,
        user: expansionPrompt({
          st, node: st.getNode(nodeId)!, subject: this.host.subject(), link: link?.label, count, instruction,
        }),
        schema: EXPANSION_SCHEMA as unknown as Record<string, unknown>,
        maxTokens: MAX_TOKENS.expand,
        signal,
      }));
    } finally {
      stop();
      if (link) st.setLinkBusy(link.id, false);
    }
    if (!result || !st.getNode(nodeId)) return;
    const valid = new Set(st.nodes().map((n) => n.id).filter((id) => id !== nodeId));
    const drafts = sanitizeExpansion(result, count, valid);
    const linkStill = link && st.getNode(nodeId)!.links.some((l) => l.id === link.id) ? link.id : undefined;
    this.applyConnections(nodeId, linkStill, drafts);
  }

  private applyConnections(nodeId: string, linkId: string | undefined, drafts: ConnectionDraft[]): void {
    const b = this.board;
    const st = b.state;
    const src = st.getNode(nodeId)!;
    const created: LineageNode[] = [];
    const edges: Edge[] = [];
    const suggested = new Map<string, string>();
    for (const d of drafts) {
      if (d.existingId) {
        edges.push({ id: generateId("e"), from: nodeId, to: d.existingId, fromLink: linkId, label: d.label });
        continue;
      }
      const n = toNode(d, src.position);
      if (d.doi) suggested.set(n.id, d.doi);
      created.push(n);
      edges.push({ id: generateId("e"), from: nodeId, to: n.id, fromLink: linkId, label: d.label });
    }
    if (created.length === 0 && edges.length === 0) {
      this.host.toast("No new connections came back.");
      return;
    }
    // The new nodes appear where the layout puts them; the rest of the map
    // makes room.
    if (created.length) st.addShapes(created);
    st.addEdges(edges);
    if (linkId) {
      st.patchShape<LineageNode>(nodeId, (n) => ({
        ...n, links: n.links.map((l) => (l.id === linkId ? { ...l, expanded: true } : l)),
      }));
    }
    const pos = b.arranger.run();
    st.recordHistory();
    this.reveal([nodeId, ...created.map((n) => n.id)], pos);
    this.refs?.find(created.map((n) => n.id), suggested);
  }

  /** Pan (without zooming in) so `ids` are on screen, if they are not.
   *  `places` are where they are heading, if they are moving. */
  private reveal(ids: string[], places?: Map<string, Point>): void {
    const st = this.board.state;
    const bounds = unionBounds(ids.map((id) => st.get(id)).filter(Boolean).map((s) => {
      const b = getShapeBounds(s!);
      const p = places?.get(s!.id);
      return p ? { minX: p.x, minY: p.y, maxX: p.x + b.maxX - b.minX, maxY: p.y + b.maxY - b.minY } : b;
    }));
    if (!bounds) return;
    const v = this.board.viewportWorld();
    const inside = bounds.minX >= v.minX && bounds.maxX <= v.maxX && bounds.minY >= v.minY && bounds.maxY <= v.maxY;
    if (!inside) this.board.fitBounds(bounds, { maxZoom: st.camera.zoom, margin: 60 });
  }

  // ---------- fill ----------

  // ---------- follow-up chat ----------

  /** A question typed under a node's summary. The question is kept on the
   *  node at once; the answer streams in under it. */
  async ask(nodeId: string, question: string): Promise<void> {
    const st = this.board.state;
    const q = question.trim();
    const node = st.getNode(nodeId);
    if (!node || !q || st.chatStreams.has(nodeId) || !this.ready()) return;
    st.patchShape<LineageNode>(nodeId, (n) => ({ ...n, chat: [...(n.chat ?? []), { role: "user", text: q }] }));
    st.recordHistory();
    st.setChatStream(nodeId, "");
    let pending: string | null = null;
    let frame = 0;
    const answer = await this.run((signal) => {
      const now = st.getNode(nodeId)!;
      return streamText(settings.value.ai, {
        system: chatSystem(st, now, this.host.subject()),
        messages: (now.chat ?? []).map((m) => ({ role: m.role, text: m.text })),
        maxTokens: MAX_TOKENS.chat,
        signal,
        onText: (soFar) => {
          // One repaint per frame however fast the words come.
          pending = soFar;
          if (!frame) frame = requestAnimationFrame(() => {
            frame = 0;
            if (pending != null && st.chatStreams.has(nodeId)) st.setChatStream(nodeId, pending);
          });
        },
      });
    });
    if (frame) cancelAnimationFrame(frame);
    st.setChatStream(nodeId, null);
    const now = st.getNode(nodeId);
    if (!now) return;
    if (answer == null) {
      // Failed or stopped: the question goes back into the box to retry.
      const chat = now.chat ?? [];
      const last = chat[chat.length - 1];
      if (last?.role === "user" && last.text === q) {
        st.patchShape<LineageNode>(nodeId, (n) => ({ ...n, chat: chat.slice(0, -1).length ? chat.slice(0, -1) : undefined }));
        st.recordHistory();
        this.board.nodes.restoreChatDraft(nodeId, q);
      }
      return;
    }
    st.patchShape<LineageNode>(nodeId, (n) => ({ ...n, chat: [...(n.chat ?? []), { role: "assistant", text: answer.trim() }] }));
    st.recordHistory();
  }

  clearChat(nodeId: string): void {
    const st = this.board.state;
    if (st.chatStreams.has(nodeId)) return;
    st.patchShape<LineageNode>(nodeId, (n) => ({ ...n, chat: undefined }));
    st.recordHistory();
  }

  async fillNode(nodeId: string): Promise<void> {
    const b = this.board;
    const st = b.state;
    const node = st.getNode(nodeId);
    if (!node || st.busyNodes.has(nodeId)) return;
    if (!node.title.trim()) {
      this.host.toast("Give the node a title first.");
      b.editor.start(nodeId, "title");
      return;
    }
    if (!this.ready()) return;
    const ai = { ...settings.value.ai };
    const stop = this.ticker(nodeId, "Filling in");
    let result: unknown;
    try {
      result = await this.run((signal) => completeJSON(ai, {
        name: "lineage_node",
        system: SYSTEM,
        user: fillPrompt(st, node, this.host.subject()),
        schema: FILL_SCHEMA as unknown as Record<string, unknown>,
        maxTokens: MAX_TOKENS.fill,
        signal,
      }));
    } finally {
      stop();
    }
    if (!result || !st.getNode(nodeId)) return;
    const d = sanitizeFill(result);
    st.patchShape<LineageNode>(nodeId, (n) => ({
      ...n,
      summary: n.summary.trim() ? n.summary : d.summary,
      kind: n.kind && n.kind !== "other" ? n.kind : d.kind,
      year: n.year || d.year || undefined,
      // Years from the AI only go with its own year label.
      dates: n.year || (n.dates && n.dates.label === "") ? n.dates : makeDates(d.start, d.end, d.year || undefined),
      creators: n.creators || d.creators || undefined,
      visual: n.visual ?? (d.visual || undefined),
      // Rows that only carry connections (no label) stay, ahead of the new links.
      links: n.links.some((l) => l.label.trim()) ? n.links : [...n.links, ...toLinks(d.links)],
    }));
    for (const { id, label } of d.edgeLabels) {
      const e = st.edges.find((x) => x.id === id);
      if (e && !e.label && (e.from === nodeId || e.to === nodeId)) st.patchEdge(id, { label });
    }
    st.recordHistory();
    this.refs?.find([nodeId], d.doi ? new Map([[nodeId, d.doi]]) : new Map());
  }

  // ---------- dates (timeline) ----------

  /** Ask for the years of these nodes. A node whose years are not known
   *  is marked as looked up (so it is not asked about again until its
   *  label changes); one with no year label gets one. */
  async findDates(nodeIds: string[]): Promise<void> {
    const st = this.board.state;
    const nodes = nodeIds.map((id) => st.getNode(id)).filter((n): n is LineageNode => !!n).slice(0, 150);
    if (!nodes.length || !this.ready()) return;
    const ai = { ...settings.value.ai };
    const result = await this.run((signal) => completeJSON(ai, {
      name: "node_dates",
      system: SYSTEM,
      user: datesPrompt(nodes, this.host.subject()),
      schema: DATES_SCHEMA as unknown as Record<string, unknown>,
      maxTokens: MAX_TOKENS.fill,
      signal,
    }));
    if (!result) return;
    const answers = new Map(sanitizeDates(result, new Set(nodes.map((n) => n.id))).map((d) => [d.id, d]));
    let changed = 0, dated = 0;
    st.patchShapes((s) => {
      if (s.type !== "node" || !answers.has(s.id)) return s;
      const a = answers.get(s.id)!;
      changed++;
      // A label typed meanwhile wins: the years are kept with the label they were asked for.
      const asked = nodes.find((n) => n.id === s.id)!;
      if ((s.year ?? "") !== (asked.year ?? "")) return s;
      const d = makeDates(a.start, a.end, s.year);
      if (!d) return { ...s, dates: { label: s.year ?? "" } };
      dated++;
      if (s.year) return { ...s, dates: d };
      const span = nodeSpan({ ...s, dates: { ...d, label: "" } });
      const living = s.kind === "person" && d.start !== undefined && d.end === undefined;
      const label = !span ? "" : living ? `b. ${formatYear(d.start!)}` : formatSpan(span);
      return { ...s, year: label || undefined, dates: { ...d, label } };
    });
    if (changed) st.recordHistory();
    const missing = nodes.length - dated;
    this.host.toast(dated
      ? `Dated ${dated} node${dated === 1 ? "" : "s"}${missing ? `; no years known for ${missing}` : ""}.`
      : "No years came back for these nodes.");
  }

  // ---------- connection labels ----------

  /** Label a connection. Automatic (after drawing one by hand) only when
   *  it is unlabelled, both ends have text and a key is set; explicit
   *  requests replace an existing label. */
  async labelConnection(edgeId: string, explicit: boolean): Promise<void> {
    const st = this.board.state;
    const e = st.edges.find((x) => x.id === edgeId);
    if (!e || (!explicit && e.label)) return;
    if (!this.ready(explicit)) return;
    const hasText = (id: string) => {
      const s = st.get(id);
      return !!s && ((s.type === "node" && !!s.title.trim()) || (s.type === "note" && !!s.text.trim()));
    };
    if (!hasText(e.from) || !hasText(e.to)) {
      if (explicit) this.host.toast("Both ends need a title before a label can be suggested.");
      return;
    }
    const ai = { ...settings.value.ai };
    const result = await this.run((signal) => completeJSON(ai, {
      name: "connection_label",
      system: SYSTEM,
      user: labelPrompt(st, e.from, e.to),
      schema: LABEL_SCHEMA as unknown as Record<string, unknown>,
      maxTokens: MAX_TOKENS.label,
      signal,
    }), !explicit);
    const label = cleanLabel((result as { label?: unknown } | null)?.label);
    const now = st.edges.find((x) => x.id === edgeId);
    if (!label || !now || (!explicit && now.label)) return;
    st.patchEdge(edgeId, { label });
    st.recordHistory();
  }
}

function toLinks(labels: string[]): NodeLink[] {
  return labels.map((label) => ({ id: generateId("l"), label }));
}

function toNode(d: NodeDraft, at: Point): LineageNode {
  return {
    id: generateId("n"), type: "node",
    position: { x: at.x, y: at.y }, width: DEFAULT_NODE_WIDTH,
    title: d.title, summary: d.summary, kind: d.kind, year: d.year || undefined,
    dates: makeDates(d.start, d.end, d.year || undefined),
    creators: d.creators || undefined,
    visual: d.visual || undefined,
    links: toLinks(d.links),
    origin: "ai",
  };
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
