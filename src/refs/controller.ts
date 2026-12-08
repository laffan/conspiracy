// Runs reference lookups for nodes and lets a reference be set by hand.
//
// Lookups start on their own for works the AI adds or fills in (and when a
// node's kind is changed to "work"); the Source button on a node edits the
// reference or, left empty, looks it up again. A lookup never overwrites a
// reference entered by hand.

import type { Board } from "../canvas/board";
import type { LineageNode, NodeRef } from "../canvas/types";
import { settings } from "../settings/settings";
import { askText } from "../ui/popover";
import { LookupFailed, doiUrl, lookupReference, parseRefInput } from "./references";

export class RefController {
  private running = new Map<string, AbortController>();

  constructor(private board: Board, private toast: (msg: string) => void) {}

  /** Should this node get a lookup without being asked? */
  static wants(n: LineageNode | undefined): boolean {
    return !!n && n.kind === "work" && !!n.title.trim() && !n.ref && n.refLookup !== "none";
  }

  /** Look up works among `ids` (all of them when `force`), using DOIs the
   *  model suggested where there are any. */
  find(ids: string[], suggested: Map<string, string> = new Map(), force = false): void {
    if (!settings.value.ai.findSources && !force) return;
    const st = this.board.state;
    for (const id of ids) {
      const n = st.getNode(id);
      if (!n || this.running.has(id)) continue;
      if (!force && !RefController.wants(n) && !(suggested.get(id) && !n.ref)) continue;
      if (n.ref?.source === "user" && !force) continue;
      void this.one(n, suggested.get(id));
    }
  }

  cancelAll(): void {
    for (const ac of this.running.values()) ac.abort();
  }

  private async one(n: LineageNode, suggestedDoi?: string): Promise<void> {
    const st = this.board.state;
    const ac = new AbortController();
    this.running.set(n.id, ac);
    st.setRefPending(n.id, true);
    let ref: NodeRef | null = null;
    let failed = false;
    try {
      ref = await lookupReference(n, { suggestedDoi, openalexKey: settings.value.ai.openalexKey.trim(), signal: ac.signal });
    } catch (e) {
      // Unreachable or rate-limited: leave the node as it was, so a later
      // lookup (or the Source button) can try again.
      failed = true;
      if (!(e instanceof LookupFailed)) console.warn("reference lookup failed", e);
      else console.info("[refs]", e.message);
    } finally {
      this.running.delete(n.id);
      st.setRefPending(n.id, false);
    }
    if (ac.signal.aborted || failed) return;
    const now = st.getNode(n.id);
    // The node was removed, retitled, or given a reference by hand meanwhile.
    if (!now || now.title !== n.title || now.ref?.source === "user") return;
    st.patchShape<LineageNode>(n.id, (x) => ({
      ...x,
      ref: ref ?? undefined,
      refLookup: ref ? undefined : "none",
    }));
    st.recordHistory();
  }

  /** The node's Source button: edit the reference, or look it up. */
  async edit(id: string, at: { x: number; y: number }): Promise<void> {
    const st = this.board.state;
    const n = st.getNode(id);
    if (!n) return;
    const r = n.ref;
    const initial = r?.source === "user" ? (r.pdf ?? r.url ?? (r.doi ? doiUrl(r.doi) : "")) : "";
    const v = await askText(at, {
      title: `Source for “${n.title || "untitled"}”`,
      placeholder: "A DOI, a PDF or a web address. Leave empty to look it up.",
      submit: "Save",
      hint: "empty: look up · esc to cancel",
      initial,
      allowEmpty: true,
      rows: 2,
    });
    if (v == null) return;
    if (v === "") {
      if (!n.title.trim()) { this.toast("Give the node a title first."); return; }
      st.patchShape<LineageNode>(id, (x) => ({ ...x, ref: undefined, refLookup: undefined }));
      this.find([id], new Map(), true);
      return;
    }
    const ref = parseRefInput(v);
    if (!ref) {
      this.toast("That isn't a DOI or a web address.");
      return;
    }
    this.setRef(id, ref);
  }

  /** A reference typed or pasted by hand. */
  setRef(id: string, ref: NodeRef): void {
    this.running.get(id)?.abort();
    this.board.state.patchShape<LineageNode>(id, (x) => ({ ...x, ref, refLookup: undefined }));
    this.board.state.recordHistory();
  }
}
