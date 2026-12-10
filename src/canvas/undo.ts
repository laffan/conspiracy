// Snapshot undo/redo, after Hush's undo-manager.ts.
//
// Shapes are shared BY REFERENCE across checkpoints and with the live
// `state.shapes` array; only the arrays are copied. That is what keeps
// recording cheap after a pen-up on an ink-heavy board, and it is sound
// only because a shape is never mutated in place once it is in
// `state.shapes`. Edges and layers are tiny and are copied per element.

import type { Edge, Layer, Shape } from "./types";

const MAX_HISTORY = 150;

export interface Checkpoint {
  shapes: Shape[];
  edges: Edge[];
  layers: Layer[];
}

function snapshot(cp: Checkpoint): Checkpoint {
  return {
    shapes: cp.shapes.slice(),
    edges: cp.edges.map((e) => ({ ...e })),
    layers: cp.layers.map((l) => ({ ...l })),
  };
}

function sameRecord(a: object, b: object): boolean {
  if (a === b) return true;
  const ra = a as Record<string, unknown>, rb = b as Record<string, unknown>;
  const ka = Object.keys(ra);
  return ka.length === Object.keys(rb).length && ka.every((k) => ra[k] === rb[k]);
}

export function sameList<T extends object>(a: T[], b: T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!sameRecord(a[i], b[i])) return false;
  return true;
}

/** A checkpoint that changes nothing is dropped, so ⌘Z never spends a
 *  press on a no-op (opening a field and leaving it as it was). */
function unchanged(prev: Checkpoint, next: Checkpoint): boolean {
  return sameList(prev.shapes, next.shapes) && sameList(prev.edges, next.edges)
    && sameList(prev.layers, next.layers);
}

export class UndoManager {
  private history: Checkpoint[] = [];
  private index = -1;

  init(cp: Checkpoint): void {
    this.history = [snapshot(cp)];
    this.index = 0;
  }

  record(cp: Checkpoint): boolean {
    const current = this.history[this.index];
    if (current && unchanged(current, cp)) return false;
    this.history.splice(this.index + 1);
    this.history.push(snapshot(cp));
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.index = this.history.length - 1;
    return true;
  }

  /** Replace the current step with `cp` when `same(current, cp)` holds:
   *  for changes that belong to the step already recorded (where the
   *  layout put nodes after it), so they are not a step of their own. */
  amend(cp: Checkpoint, same: (a: Checkpoint, b: Checkpoint) => boolean): boolean {
    const current = this.history[this.index];
    if (!current || !same(current, cp)) return false;
    this.history[this.index] = snapshot(cp);
    return true;
  }

  undo(): Checkpoint | null {
    if (this.index <= 0) return null;
    this.index--;
    return snapshot(this.history[this.index]);
  }

  redo(): Checkpoint | null {
    if (this.index >= this.history.length - 1) return null;
    this.index++;
    return snapshot(this.history[this.index]);
  }

  get canUndo(): boolean { return this.index > 0; }
  get canRedo(): boolean { return this.index < this.history.length - 1; }
}
