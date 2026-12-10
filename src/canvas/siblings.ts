// Moving a branch among its siblings.
//
// A node's children hang from the rows of its link list, so their order
// is the order of those rows, and within a row the order of the
// connections. A branch is moved in one of two ways:
// - "row": it is the only child of its row, so the row itself moves to
//   another place in the parent's link list (other rows keep their order);
// - "edge": its row carries other children too, so it can only move among
//   them; the connection changes places with theirs.
// `siblingSlots` lists where it can go; `slotVariant` is the board with it
// moved there (for previews); `applySlot` makes it so.

import type { BoardState } from "./state";
import type { Edge, NodeLink } from "./types";

export interface Slots {
  parent: string;
  edgeId: string;
  mode: "row" | "edge";
  /** In order: link ids ("row") or edge ids ("edge"), the moving one included. */
  units: string[];
  /** Where the moving one is now. */
  index: number;
}

/** What the board would look like with a branch moved: the parent's link
 *  list, or the order of all connections. */
export interface Variant {
  parent: string;
  links?: NodeLink[];
  edges?: Edge[];
}

/** Where the branch that `edgeId` leads to can go among its siblings.
 *  `counts` picks the connections that count as siblings (the canvas
 *  counts only those its layout hangs nodes from; the outline all). */
export function siblingSlots(st: BoardState, edgeId: string, counts?: (e: Edge) => boolean): Slots | null {
  const e = st.edges.find((x) => x.id === edgeId);
  const parent = e && st.getNode(e.from);
  if (!e || !parent || !st.getNode(e.to)) return null;
  const kids = st.edges.filter((x) => x.from === e.from && st.getNode(x.to) && (x === e || !counts || counts(x)));
  const row = e.fromLink ?? "";
  const sameRow = kids.filter((x) => (x.fromLink ?? "") === row);
  if (sameRow.length > 1) {
    return { parent: e.from, edgeId, mode: "edge", units: sameRow.map((x) => x.id), index: sameRow.indexOf(e) };
  }
  const linkIndex = new Map(parent.links.map((l, i) => [l.id, i]));
  const rows = [...new Set(kids.map((x) => x.fromLink ?? ""))]
    .filter((id) => linkIndex.has(id))
    .sort((a, b) => linkIndex.get(a)! - linkIndex.get(b)!);
  const index = rows.indexOf(row);
  if (index < 0) return null;
  return { parent: e.from, edgeId, mode: "row", units: rows, index };
}

/** The board with the branch at slot `k` (null: that is where it is). */
export function slotVariant(st: BoardState, s: Slots, k: number): Variant | null {
  if (k === s.index || k < 0 || k >= s.units.length) return null;
  const moving = s.units[s.index];
  const rest = s.units.filter((u) => u !== moving);
  if (s.mode === "edge") {
    const order = rest.slice();
    order.splice(k, 0, moving);
    const byId = new Map(st.edges.map((e) => [e.id, e]));
    const unit = new Set(s.units);
    const edges = st.edges.slice();
    let j = 0;
    edges.forEach((e, i) => { if (unit.has(e.id)) edges[i] = byId.get(order[j++])!; });
    return { parent: s.parent, edges };
  }
  const node = st.getNode(s.parent);
  const link = node?.links.find((l) => l.id === moving);
  if (!node || !link) return null;
  const links = node.links.filter((l) => l.id !== moving);
  const at = k < rest.length
    ? links.findIndex((l) => l.id === rest[k])
    : links.findIndex((l) => l.id === rest[rest.length - 1]) + 1;
  links.splice(Math.max(0, at), 0, link);
  return { parent: s.parent, links };
}

/** Move the branch to slot `k`. Returns whether anything changed. */
export function applySlot(st: BoardState, s: Slots, k: number): boolean {
  const v = slotVariant(st, s, k);
  if (!v) return false;
  if (v.edges) st.setEdgeOrder(v.edges);
  if (v.links) {
    const links = v.links;
    st.patchShape(v.parent, (n) => (n.type === "node" ? { ...n, links } : n));
  }
  return true;
}
