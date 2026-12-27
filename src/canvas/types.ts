// Canvas data model.
//
// Shapes are immutable once they are in `state.shapes`: every mutation
// replaces the object (`shapes.map(s => s.id === id ? { ...s, … } : s)`).
// Two subsystems rely on it, as they do in Hush: the ink sync shim's
// identity diff, and the undo manager's structurally shared checkpoints.

export type Tool = "select" | "note" | "node" | "area" | "pen";

/** Sub-tool while Tool === "pen". */
export type DrawingSubTool = "draw" | "erase" | "slice" | "select";

export interface Point { x: number; y: number }

export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }

export interface Camera {
  x: number;
  y: number;
  zoom: number;
  /** Kept for the ported ink engine's math; the board never rotates. */
  rotation?: number;
}

interface ShapeBase {
  id: string;
  /** Drag-area parent, if any. */
  parentId?: string;
  groupId?: string;
  /** Unused here; the ink engine reads it (Hush's pocket). */
  pocketed?: boolean;
  layerId?: string;
  createdAt?: number;
}

// ---------- ink ----------

export interface DrawPoint extends Point {
  pressure: number;
  t?: number;
}

export interface DrawShape extends ShapeBase {
  type: "draw";
  color: string;
  size: number;
  brushId: string;
  mode: "normal" | "highlighter";
  blend?: boolean;
  layerId: string;
  points: DrawPoint[];
  /** Colour follows theme.foreground — ink that flips with light/dark. */
  colorIsAuto?: boolean;
  colorIsHeading?: boolean;
}

export interface Layer { id: string; name: string; locked: boolean; hidden: boolean }

export interface DrawingSlot {
  brushId: string;
  color: string;            // hex, "auto" or "heading"
  size: number;
  streamline: number;
  spacing: number;
  mode: "normal" | "highlighter";
  blend?: boolean;
  straightLine?: boolean;
}

// ---------- lineage graph ----------

export type NodeKind =
  | "concept" | "person" | "work" | "theory" | "movement" | "event" | "institution" | "other";

export const NODE_KINDS: NodeKind[] = [
  "concept", "person", "work", "theory", "movement", "event", "institution", "other",
];

/** A "potential link" listed on a node: a direction the lineage could be
 *  followed in. Its attachment dot is where edges generated from it leave. */
export interface NodeLink {
  id: string;
  label: string;
  /** Set once the AI has expanded it, so the dot reads as used. */
  expanded?: boolean;
  /** Made to carry a connection drawn from the node itself. With an empty
   *  label it reads as its targets' titles; it goes when its edges go. */
  auto?: boolean;
}

/** Where to read a work. `doi` and the open-access `pdf` / `url` found by
 *  lookup are checked against Crossref and OpenAlex; `source: "user"` marks
 *  one typed or pasted by hand. */
export interface NodeRef {
  doi?: string;
  pdf?: string;
  url?: string;
  source?: "lookup" | "user";
}

export interface LineageNode extends ShapeBase {
  type: "node";
  position: Point;
  width: number;
  title: string;
  summary: string;
  kind?: NodeKind;
  /** Free-form date label ("1998", "c. 1920s"). */
  year?: string;
  /** The same as years, for the timeline (dates.ts). */
  dates?: NodeDates;
  links: NodeLink[];
  /** Thumbnail as a data URL. */
  image?: string;
  /** The node the initial graph was built from. */
  root?: boolean;
  /** Authors or editors of a work (family names), used to look it up. */
  creators?: string;
  /** DOI page and PDF for a work. */
  ref?: NodeRef;
  /** Set when a lookup found nothing (the node then offers a search). */
  refLookup?: "none";
  /** A work that is something seen rather than read (a painting, a
   *  photograph, a building, a film): it gets a picture, as a person gets
   *  a portrait. */
  visual?: boolean;
  /** A person's photo, or a picture of a visual work, found on Wikipedia
   *  (freely licensed images only). */
  portrait?: NodePortrait;
  /** Set when a portrait lookup found nothing, or the photo was removed. */
  portraitLookup?: "none";
  /** Follow-up questions about the node and the AI's answers. */
  chat?: ChatMessage[];
  /** Who wrote the node in the first place. Missing on nodes saved before
   *  this was recorded. */
  origin?: NodeOrigin;
  /** A person has changed its content since the AI wrote it. */
  edited?: boolean;
}

export type NodeOrigin = "ai" | "human";

/** When a node happened, in years (negative for BCE): a person's birth and
 *  death, a work's first publication, when a concept or theory was put
 *  forward, a movement's, institution's or event's start and end. `label`
 *  is the year label they go with: once the label is edited they no
 *  longer apply, and the label itself is read instead. */
export interface NodeDates {
  start?: number;
  end?: number;
  label: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  text: string;
}

export interface NodePortrait {
  /** Thumbnail URL on upload.wikimedia.org. */
  src: string;
  /** The Wikipedia article it came from. */
  page: string;
  /** Its file page, which carries author and licence. */
  credit?: string;
}

export interface NoteShape extends ShapeBase {
  type: "note";
  position: Point;
  /** Undefined = size to the text. */
  width?: number;
  text: string;
}

export interface AreaShape extends ShapeBase {
  type: "area";
  position: Point;
  width: number;
  height: number;
  title: string;
}

export interface ImageShape extends ShapeBase {
  type: "image";
  position: Point;
  width: number;
  height: number;
  src: string;
}

export type Shape = DrawShape | LineageNode | NoteShape | AreaShape | ImageShape;
export type BoxShape = LineageNode | NoteShape | AreaShape | ImageShape;

/** A labelled connection. `from` → `to` reads "from [label] to". When it
 *  was generated from (or drawn out of) one of the source node's links,
 *  `fromLink` names it and the edge leaves from that link's dot. */
export interface Edge {
  id: string;
  from: string;
  to: string;
  fromLink?: string;
  label: string;
}

export const DEFAULT_NODE_WIDTH = 390;
export const NOTE_MAX_AUTO_WIDTH = 320;
export const FONT_FAMILY = 'var(--node-font, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif)';

/** Written by the AI and not edited by anyone yet: drawn as a blueprint. */
export function isBlueprint(n: LineageNode): boolean {
  return n.origin === "ai" && !n.edited;
}

export function isBox(s: Shape): s is BoxShape {
  return s.type !== "draw";
}
