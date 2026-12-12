// Which project is open, and keeping it saved.
//
// Autosave is debounced on content changes ("shapes" / "edges" /
// "layers") and, separately and more lazily, on camera moves, so a pan
// never costs a full write. Saves never run while a pen stroke is in
// flight (the board tells us through `isBusy`), mirroring Hush's
// quiet-moment gate in a much smaller form.

import { BoardState, CONTENT_KEYS } from "../canvas/state";
import { generateId } from "../canvas/utils";
import { projectStore } from "../platform/storage";
import { newProject, parseProject, type ProjectFile, type ProjectMeta, type ProjectView, type SubgraphParent } from "./model";

const LAST_KEY = "conspiracy.lastProject";
/** The view last chosen for building: new projects start in it. */
const VIEW_KEY = "conspiracy.lastView";
const CONTENT_DELAY = 700;
const CAMERA_DELAY = 2500;

type Listener = () => void;

export class ProjectController {
  current: ProjectFile | null = null;
  list: ProjectMeta[] = [];
  /** Set by the board: true while ink is being drawn. */
  isBusy: () => boolean = () => false;

  private dirty = false;
  private cameraDirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private saving: Promise<void> | null = null;
  private listeners = new Set<Listener>();

  constructor(readonly state: BoardState) {
    state.onChange((keys) => {
      if (!this.current) return;
      if (keys.some((k) => CONTENT_KEYS.has(k))) {
        this.dirty = true;
        this.schedule(CONTENT_DELAY);
      } else if (keys.includes("camera")) {
        this.cameraDirty = true;
        this.schedule(CAMERA_DELAY);
      }
    });
    window.addEventListener("beforeunload", () => { void this.flush(); });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void this.flush();
    });
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(): void { for (const fn of this.listeners) fn(); }

  async refreshList(): Promise<void> {
    this.list = await projectStore.list();
    this.emit();
  }

  /** Open the last project, or the newest, or a fresh one. */
  async boot(): Promise<void> {
    await this.refreshList();
    const last = localStorage.getItem(LAST_KEY);
    const pick = this.list.find((m) => m.id === last) ?? this.list[0];
    if (pick && await this.open(pick.id)) return;
    await this.create();
  }

  async open(id: string): Promise<boolean> {
    await this.flush();
    const file = await projectStore.load(id);
    if (!file) return false;
    this.current = file;
    this.state.load({ shapes: file.shapes, edges: file.edges, layers: file.layers, camera: file.camera });
    this.dirty = false;
    this.cameraDirty = false;
    localStorage.setItem(LAST_KEY, id);
    this.emit();
    return true;
  }

  async create(title = "Untitled"): Promise<ProjectFile> {
    await this.flush();
    const file: ProjectFile = { ...newProject(generateId("p"), title), view: lastView() };
    await projectStore.save(file);
    await this.refreshList();
    await this.open(file.id);
    return file;
  }

  /** A new project made from a node of the open one, listed under it. */
  async createSubgraph(opts: { title: string; prompt: string; parent: SubgraphParent; focus: string; view: ProjectView }): Promise<ProjectFile> {
    await this.flush();
    const file: ProjectFile = {
      ...newProject(generateId("p"), opts.title.trim().slice(0, 120) || "Untitled"),
      prompt: opts.prompt,
      parent: opts.parent,
      focus: opts.focus,
      view: opts.view,
    };
    await projectStore.save(file);
    await this.refreshList();
    await this.open(file.id);
    return file;
  }

  /** Subgraphs of a project, oldest first. */
  children(id: string): ProjectMeta[] {
    return this.list.filter((m) => m.parentId === id).sort((a, b) => a.createdAt - b.createdAt);
  }

  /** A project as saved (the open one as it stands), without opening it. */
  async peek(id: string): Promise<ProjectFile | null> {
    if (this.current?.id === id) return this.snapshot();
    return projectStore.load(id);
  }

  meta(id: string | undefined): ProjectMeta | undefined {
    return id ? this.list.find((m) => m.id === id) : undefined;
  }

  async rename(id: string, title: string): Promise<void> {
    title = title.trim() || "Untitled";
    if (this.current?.id === id) {
      this.current = { ...this.current, title };
      this.dirty = true;
      await this.flush();
    } else {
      const file = await projectStore.load(id);
      if (file) await projectStore.save({ ...file, title, updatedAt: Date.now() });
    }
    await this.refreshList();
  }

  /** The open project's view. */
  get view(): ProjectView {
    return this.current?.view ?? "graph";
  }

  /** Change the open project's view (kept with it), and make it the view
   *  new projects start in. */
  setView(view: ProjectView): void {
    try { localStorage.setItem(VIEW_KEY, view); } catch { /* blocked */ }
    if (!this.current || this.view === view) return;
    this.current = { ...this.current, view };
    this.dirty = true;
    this.schedule(CONTENT_DELAY);
    this.emit();
  }

  /** The base prompt for the open project (and its title, if untitled). */
  setPrompt(prompt: string): void {
    if (!this.current) return;
    const title = this.current.title === "Untitled" && prompt.trim() ? prompt.trim().slice(0, 80) : this.current.title;
    this.current = { ...this.current, prompt, title };
    this.dirty = true;
    this.schedule(CONTENT_DELAY);
    this.emit();
  }

  async duplicate(id: string): Promise<void> {
    await this.flush();
    const file = await projectStore.load(id);
    if (!file) return;
    const copy: ProjectFile = { ...file, id: generateId("p"), title: `${file.title} copy`, createdAt: Date.now(), updatedAt: Date.now() };
    await projectStore.save(copy);
    await this.refreshList();
  }

  async remove(id: string): Promise<void> {
    if (this.current?.id === id) {
      this.current = null;
      this.dirty = false;
    }
    await projectStore.remove(id);
    await this.refreshList();
    if (!this.current) {
      if (this.list[0]) await this.open(this.list[0].id);
      else await this.create();
    }
  }

  /** The open project as it stands on the board right now. */
  snapshot(): ProjectFile | null {
    if (!this.current) return null;
    return {
      ...this.current,
      shapes: this.state.shapes,
      edges: this.state.edges,
      layers: this.state.layers,
      camera: { ...this.state.camera },
    };
  }

  async importFile(text: string): Promise<void> {
    const parsed = parseProject(JSON.parse(text));
    const file: ProjectFile = { ...parsed, id: generateId("p"), updatedAt: Date.now() };
    await projectStore.save(file);
    await this.refreshList();
    await this.open(file.id);
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, ms);
  }

  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.saving) await this.saving;
    if (!this.current || (!this.dirty && !this.cameraDirty)) return;
    if (this.isBusy()) { this.schedule(400); return; }
    const contentChanged = this.dirty;
    const snap = this.snapshot()!;
    if (contentChanged) snap.updatedAt = Date.now();
    this.current = snap;
    this.dirty = false;
    this.cameraDirty = false;
    this.saving = projectStore.save(snap)
      .then(async () => {
        if (contentChanged) {
          this.list = await projectStore.list();
          this.emit();
        }
      })
      .catch((e) => {
        console.error("save failed", e);
        this.dirty = true;
      })
      .finally(() => { this.saving = null; });
    await this.saving;
  }
}

function lastView(): ProjectView {
  try { return localStorage.getItem(VIEW_KEY) === "timeline" ? "timeline" : "graph"; } catch { return "graph"; }
}
