import type { Camera, Edge, Layer, Shape } from "../canvas/types";

/** One project = one board. Saved as a single JSON document. */
export interface ProjectFile {
  format: "conspiracy";
  version: 1;
  id: string;
  title: string;
  /** The base prompt the initial graph was (or will be) built from. */
  prompt: string;
  createdAt: number;
  updatedAt: number;
  shapes: Shape[];
  edges: Edge[];
  layers: Layer[];
  camera?: Camera;
  /** A subgraph: the project and node it was made from. */
  parent?: SubgraphParent;
  /** For a subgraph: how the researcher asked for the node to be used. */
  focus?: string;
  /** How the project is seen: as a graph on the canvas or as a timeline.
   *  Chosen when it is built and kept as the view it was last left in. */
  view?: ProjectView;
}

export type ProjectView = "graph" | "timeline";

export interface SubgraphParent {
  projectId: string;
  nodeId: string;
}

export interface ProjectMeta {
  id: string;
  title: string;
  prompt: string;
  createdAt: number;
  updatedAt: number;
  nodeCount: number;
  parentId?: string;
  parentNodeId?: string;
  focus?: string;
  view?: ProjectView;
}

export function metaOf(p: ProjectFile): ProjectMeta {
  return {
    id: p.id, title: p.title, prompt: p.prompt,
    createdAt: p.createdAt, updatedAt: p.updatedAt,
    nodeCount: p.shapes.filter((s) => s.type === "node").length,
    parentId: p.parent?.projectId,
    parentNodeId: p.parent?.nodeId,
    focus: p.focus,
    view: p.view,
  };
}

export function newProject(id: string, title = "Untitled"): ProjectFile {
  const now = Date.now();
  return {
    format: "conspiracy", version: 1, id, title, prompt: "",
    createdAt: now, updatedAt: now, shapes: [], edges: [], layers: [],
  };
}

/** Accept a parsed JSON value as a project, or explain why not. */
export function parseProject(value: unknown): ProjectFile {
  const v = value as Partial<ProjectFile> | null;
  if (!v || typeof v !== "object" || v.format !== "conspiracy") {
    throw new Error("Not a Conspiracy project file.");
  }
  if (!Array.isArray(v.shapes) || !Array.isArray(v.edges)) throw new Error("Project file is missing shapes or edges.");
  const now = Date.now();
  return {
    format: "conspiracy", version: 1,
    id: String(v.id || ""),
    title: String(v.title || "Untitled"),
    prompt: String(v.prompt || ""),
    createdAt: Number(v.createdAt) || now,
    updatedAt: Number(v.updatedAt) || now,
    shapes: v.shapes as Shape[],
    edges: v.edges as Edge[],
    layers: Array.isArray(v.layers) ? (v.layers as Layer[]) : [],
    camera: v.camera,
    parent: v.parent && typeof v.parent === "object" && v.parent.projectId
      ? { projectId: String(v.parent.projectId), nodeId: String(v.parent.nodeId || "") }
      : undefined,
    focus: typeof v.focus === "string" ? v.focus : undefined,
    view: v.view === "timeline" || v.view === "graph" ? v.view : undefined,
  };
}
