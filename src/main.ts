// Boot: settings → board → projects → AI → chrome.

import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/lora/latin-400.css";
import "@fontsource/lora/latin-600.css";
import "@fontsource/eb-garamond/latin-400.css";
import "@fontsource/eb-garamond/latin-600.css";
import "./styles/base.css";
import "./styles/canvas.css";
import "./styles/chrome.css";

import { BoardState, type SubgraphLink } from "./canvas/state";
import { Board } from "./canvas/board";
import { NODE_KINDS, type LineageNode } from "./canvas/types";
import { installKeyboard } from "./canvas/keyboard";
import { installClipboard } from "./canvas/clipboard";
import { Minimap } from "./canvas/minimap";
import { OutlinePanel } from "./canvas/outline";
import { SelectionToolbar } from "./canvas/selection-toolbar";
import { ProjectController } from "./project/controller";
import { settings, applyAppearance } from "./settings/settings";
import { AIController } from "./ai/actions";
import { hasKey } from "./ai/providers";
import { Sidebar } from "./ui/sidebar";
import { PromptBar } from "./ui/promptbar";
import { Toolbar } from "./ui/toolbar";
import { SettingsModal } from "./ui/settings-modal";
import { clearToasts, toast } from "./ui/toast";
import { chooseFrom } from "./ui/popover";
import { askSubgraph } from "./ui/subgraph-modal";
import { staticCard } from "./canvas/node-layer";
import type { TimelineGraph } from "./canvas/timeline";
import type { ProjectView } from "./project/model";
import { ViewSwitch } from "./ui/view-switch";
import { subgraphContext } from "./ai/prompts";
import { h } from "./ui/dom";
import { I } from "./ui/icons";
import { initPencilBridge } from "./platform/pencil";
import { installTooltips } from "./ui/tooltip";
import { RefController } from "./refs/controller";
import { parseRefInput } from "./refs/references";
import { KIND_LABELS } from "./canvas/kinds";
import { installHistoryKeys } from "./platform/history-keys";
import { IS_TAURI, IS_WEB, isIOS, isPrimaryMod } from "./platform/env";

async function boot(): Promise<void> {
  await settings.load();
  let theme = settings.theme();
  applyAppearance(settings.value, theme);
  document.documentElement.classList.toggle("is-web", IS_WEB);
  document.documentElement.classList.toggle("is-tauri", IS_TAURI);
  document.documentElement.classList.toggle("is-ios", isIOS());

  const app = document.getElementById("app")!;
  const state = new BoardState();
  const modal = new SettingsModal();
  // Assigned below; the board's hooks only run after boot.
  let ai!: AIController;
  let refs!: RefController;

  const board = new Board(app, state, theme, {
    expandLink: (id, link, instruct, at) => { void ai.expandLink(id, link, instruct, at); },
    expandNode: (id, instruct, at) => { void ai.expandNode(id, instruct, at); },
    fillNode: (id) => { void ai.fillNode(id); },
    connected: (id) => { void ai.labelConnection(id, false); },
    suggestLabel: (id) => { void ai.labelConnection(id, true); },
    chooseKind: (id, at) => { void chooseKind(id, at); },
    titled: (id) => findPicturesAndSources(id),
    editRef: (id, at) => { void refs.edit(id, at); },
    removePortrait: (id) => refs.removePortrait(id),
    askNode: (id, q) => { void ai.ask(id, q); },
    clearChat: (id) => ai.clearChat(id),
    pasteRef: (id, text) => {
      const ref = parseRefInput(text);
      if (!ref) return false;
      refs.setRef(id, ref);
      return true;
    },
    createSubgraph: (id) => { void createSubgraph(id); },
    openProject: (id) => { void projects.open(id); },
    findDates: (ids) => ai.findDates(ids),
    toast: (m) => toast(m),
  });
  refs = new RefController(board, (m) => toast(m));

  async function chooseKind(id: string, at: { x: number; y: number }): Promise<void> {
    const node = state.getNode(id);
    if (!node) return;
    const v = await chooseFrom(at, "Kind", NODE_KINDS.map((k) => ({
      value: k, label: k === "other" ? "None" : KIND_LABELS[k], current: (node.kind ?? "other") === k,
    })));
    const now = state.getNode(id);
    if (!now) return;
    // A new card's kind can come before its title: the title is next.
    const next = () => { if (!now.title.trim()) board.editor.start(id, "title"); };
    if (!v) { next(); return; }
    const kind = v === "other" ? undefined : (v as LineageNode["kind"]);
    if (kind !== now.kind) state.editNode(id, { kind });
    state.recordHistory();
    findPicturesAndSources(id);
    next();
  }

  /** Once a person or a work has both its kind and its title. */
  function findPicturesAndSources(id: string): void {
    const n = state.getNode(id);
    if (n?.title.trim() && (n.kind === "work" || n.kind === "person")) refs.find([id]);
  }

  const projects = new ProjectController(state);
  projects.isBusy = () => board.ink?.hasActiveStroke() ?? false;

  /** A new project built from a node, listed under this one: ask how the
   *  node should be used, open the new project and build it. */
  async function createSubgraph(nodeId: string): Promise<void> {
    const node = state.getNode(nodeId);
    const cur = projects.current;
    if (!node || !cur) return;
    if (!node.title.trim()) {
      toast("Give the node a title first.");
      board.editor.start(nodeId, "title");
      return;
    }
    if (!ai.canRun()) return;
    const focus = await askSubgraph(node, staticCard(state, node), cur.title);
    if (focus == null || projects.current?.id !== cur.id) return;
    const source = state.getNode(nodeId) ?? node;
    // Read while the parent is still on the board.
    const context = subgraphContext(state, nodeId, cur.prompt);
    const title = `${source.title}: ${focus}`;
    await projects.createSubgraph({ title, prompt: title, parent: { projectId: cur.id, nodeId }, focus, view: projects.view });
    void ai.buildSubgraph(source, focus, context);
  }

  /** Back from a subgraph to the node it was made from. */
  async function openParent(): Promise<void> {
    const parent = projects.current?.parent;
    if (!parent || !projects.meta(parent.projectId)) return;
    if (!(await projects.open(parent.projectId))) return;
    if (!state.getNode(parent.nodeId)) return;
    state.setSelection([parent.nodeId]);
    requestAnimationFrame(() => board.focusShape(parent.nodeId));
  }

  // The timeline can show the graphs related to the open one: the graph
  // it descends from and every subgraph under that, in tree order.
  board.timeline.source = {
    currentId: () => projects.current?.id ?? null,
    family: () => {
      const cur = projects.current;
      if (!cur) return [];
      let top = cur.id;
      const climbed = new Set([top]);
      for (;;) {
        const up = projects.meta(top)?.parentId;
        if (!up || climbed.has(up) || !projects.meta(up)) break;
        climbed.add(up);
        top = up;
      }
      const out: TimelineGraph[] = [];
      const walk = (id: string, depth: number) => {
        const m = projects.meta(id);
        if (!m || out.some((g) => g.id === id)) return;
        out.push({ id, title: id === cur.id ? cur.title : m.title, depth, parentId: m.parentId, parentNodeId: m.parentNodeId });
        for (const c of projects.children(id)) walk(c.id, depth + 1);
      };
      walk(top, 0);
      if (!out.some((g) => g.id === cur.id)) {
        out.unshift({ id: cur.id, title: cur.title, depth: 0, parentId: cur.parent?.projectId, parentNodeId: cur.parent?.nodeId });
      }
      return out;
    },
    load: async (id) => {
      const f = await projects.peek(id);
      return f ? { shapes: f.shapes, edges: f.edges } : null;
    },
    open: (id, nodeId) => {
      void (async () => {
        if (!(await projects.open(id)) || !state.getNode(nodeId)) return;
        state.setSelection([nodeId]);
        requestAnimationFrame(() => board.focusShape(nodeId));
      })();
    },
  };

  // ---------- chrome ----------

  const promptBar = new PromptBar(document.body, {
    build: (prompt, instruction) => { void ai.buildInitialGraph(prompt, instruction); },
    cancel: () => ai.cancelAll(),
    promptChanged: (prompt) => projects.setPrompt(prompt),
    pickView: (v) => pickView(v),
    visibilityChanged: (visible) => document.body.classList.toggle("promptbar-open", visible),
  });

  ai = new AIController(board, {
    toast: (m, action) => toast(m, action),
    openSettings: (tab) => modal.open(tab),
    subject: () => projects.current?.prompt ?? "",
    setSubject: (s) => projects.setPrompt(s),
    view: () => projects.view,
    onBusyChange: (busy) => {
      promptBar.setBusy(busy);
      board.timeline.setBusy(busy);
    },
  }, refs);

  // ---------- views ----------
  // Graph and Timeline are the two views of a project, as equals: the
  // switch sits top centre (inside the prompt bar while it is out, where it
  // also says what a build is centred on), each project reopens in the
  // view it was left in, and new projects start in the last one used.

  const showView = (v: ProjectView) => {
    if (v === "timeline") board.timeline.open(); else board.timeline.close();
  };
  function pickView(v: ProjectView): void {
    projects.setView(v);
    showView(v);
  }
  const topViews = new ViewSwitch("View", {
    graph: "Graph: the nodes and their connections on the canvas (⇧Y switches)",
    timeline: "Timeline: the same nodes along a line of years (⇧Y switches)",
  }, pickView, "cn-topviews cn-ui");
  document.body.append(topViews.el);

  const title = h("button", { class: "cn-project-name", type: "button", title: "Projects" });
  const sidebarBtn = h("button", { class: "cn-icon-btn", type: "button", title: "Projects", "aria-label": "Projects" });
  sidebarBtn.innerHTML = I.sidebar;
  const crumb = h("button", { class: "cn-crumb", type: "button", hidden: true });
  crumb.addEventListener("click", () => { void openParent(); });
  const topLeft = h("div", { class: "cn-topleft cn-ui" }, sidebarBtn, crumb, h("span", { class: "cn-crumb-sep", "aria-hidden": "true" }, "›"), title);
  document.body.append(topLeft);
  const sidebar = new Sidebar(document.body, projects, {
    openSettings: () => modal.open(),
    toast: (m) => toast(m),
  }, (open) => topLeft.classList.toggle("is-sidebar-open", open));
  sidebarBtn.addEventListener("click", () => sidebar.toggle());
  title.addEventListener("click", () => sidebar.toggle());

  const outline = new OutlinePanel(document.body, board, () => settings.update({ showOutline: false }));
  const minimap = new Minimap(document.body, board);
  new SelectionToolbar(board.root, board);
  new Toolbar(document.body, board);

  const outlineBtn = h("button", { class: "cn-icon-btn", type: "button", title: "Outline (⌘⇧O)", "aria-label": "Outline" });
  outlineBtn.innerHTML = I.outline;
  outlineBtn.addEventListener("click", () => settings.update({ showOutline: !settings.value.showOutline }));
  const mapBtn = h("button", { class: "cn-icon-btn cn-map-btn", type: "button", title: "Minimap (⌘⇧M)", "aria-label": "Minimap" });
  mapBtn.innerHTML = I.map;
  mapBtn.addEventListener("click", () => settings.update({ showMinimap: !settings.value.showMinimap }));
  const buildBtn = h("button", { class: "cn-icon-btn", type: "button", title: "Build a graph (/)", "aria-label": "Build a graph" });
  buildBtn.innerHTML = I.sparkle;
  buildBtn.addEventListener("click", () => promptBar.summon());
  // However the view changes (the switch, ⇧Y, going from the timeline to a
  // node in the graph, the lineage view), the controls and the project
  // follow.
  board.root.addEventListener("cn-timeline", () => {
    const v: ProjectView = board.timeline.isOpen ? "timeline" : "graph";
    if (projects.current) projects.setView(v);
    topViews.set(v);
    promptBar.setView(v);
    document.body.classList.toggle("view-timeline", v === "timeline");
  });
  const topRight = h("div", { class: "cn-topright cn-ui" }, buildBtn, outlineBtn, mapBtn);
  document.body.append(topRight);

  const hint = h("div", { class: "cn-empty-hint" },
    h("p", { class: "cn-empty-title" }, "Double-click to start writing, or name a subject above and build its graph."),
    h("p", null, "N for a node · A for an area · P to draw"),
  );
  board.overlay.append(hint);
  board.onRender((keys) => {
    if (keys.has("shapes")) hint.classList.toggle("is-hidden", state.shapes.length > 0);
    // The prompt entry steps aside once the board has been started, by a
    // build or by hand. A subject on its own is a build under way, or one
    // that failed: the entry stays to try it again.
    if (keys.has("shapes") || keys.has("edges")) {
      const started = state.shapes.some((s) => s.type !== "node" || !s.root) || state.edges.length > 0;
      promptBar.setStarted(started);
      buildBtn.classList.toggle("is-hidden", !started);
    }
  });

  let keyed = hasKey(settings.value.ai);
  const applySettings = () => {
    const s = settings.value;
    // Adding a key retires the "add your key" toasts.
    if (hasKey(s.ai) !== keyed) {
      keyed = hasKey(s.ai);
      if (keyed) clearToasts();
    }
    theme = settings.theme();
    applyAppearance(s, theme);
    board.setTheme(theme);
    minimap.setVisible(s.showMinimap);
    outline.setVisible(s.showOutline);
    outlineBtn.classList.toggle("is-active", s.showOutline);
    mapBtn.classList.toggle("is-active", s.showMinimap);
    document.body.classList.toggle("outline-open", s.showOutline);
  };
  settings.onChange(applySettings);
  applySettings();

  let openedId: string | null = null;
  projects.onChange(() => {
    const cur = projects.current;
    title.textContent = cur?.title || "Untitled";
    // A subgraph names the project it came from, and that project's nodes
    // link to the graphs made from them.
    const parent = projects.meta(cur?.parent?.projectId);
    crumb.hidden = !parent;
    crumb.textContent = parent?.title || "";
    crumb.title = parent ? `Made from “${parent.title}” · click to go back to its node` : "";
    const subs = new Map<string, SubgraphLink[]>();
    if (cur) {
      for (const m of projects.children(cur.id)) {
        if (!m.parentNodeId) continue;
        const list = subs.get(m.parentNodeId) ?? subs.set(m.parentNodeId, []).get(m.parentNodeId)!;
        list.push({ projectId: m.id, title: m.focus || m.title });
      }
    }
    state.setSubgraphs(subs);
    board.timeline.graphsChanged();
    document.title = cur ? `${cur.title} — Conspiracy` : "Conspiracy";
    promptBar.setPrompt(cur?.prompt ?? "");
    if (cur && cur.id !== openedId) {
      openedId = cur.id;
      board.editor.cancel();
      refs.cancelAll();
      // Each project opens in the view it was left in.
      showView(cur.view ?? "graph");
      // A project saved without a camera (new or imported) opens fitted.
      if (!cur.camera) requestAnimationFrame(() => board.fitAll());
    }
  });

  // ---------- input ----------

  installKeyboard(board, (e) => {
    const mod = isPrimaryMod(e);
    if (mod && e.key === ",") { modal.open(); return true; }
    if (mod && e.key === "\\") { sidebar.toggle(); return true; }
    if (mod && e.shiftKey && (e.key === "o" || e.key === "O")) { settings.update({ showOutline: !settings.value.showOutline }); return true; }
    if (mod && e.shiftKey && (e.key === "m" || e.key === "M")) { settings.update({ showMinimap: !settings.value.showMinimap }); return true; }
    if (mod && (e.key === "s" || e.key === "S")) { void projects.flush(); return true; }
    if (!mod && e.key === "/") { promptBar.summon(); return true; }
    return false;
  });
  installClipboard(board);
  initPencilBridge(board);
  if (__TARGET__ === "app") installHistoryKeys();
  installTooltips();

  await projects.boot();
  // Exposed for debugging and the browser tests.
  (window as unknown as { conspiracy: unknown }).conspiracy = { state, board, projects, ai, settings };
}

boot().catch((e) => {
  console.error(e);
  document.body.append(h("pre", { class: "cn-fatal" }, `Conspiracy failed to start:\n${(e as Error)?.stack ?? e}`));
});
