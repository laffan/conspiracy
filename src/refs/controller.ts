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
import { findPortrait, findWorkPicture } from "./portraits";

export class RefController {
  private running = new Map<string, AbortController>();
  private portraits = new Map<string, AbortController>();

  constructor(private board: Board, private toast: (msg: string) => void) {}

  /** Should this node get a lookup without being asked? */
  static wants(n: LineageNode | undefined): boolean {
    return !!n && n.kind === "work" && !!n.title.trim() && !n.ref && n.refLookup !== "none";
  }

  /** Look up works among `ids` (all of them when `force`), using DOIs the
   *  model suggested where there are any. */
  find(ids: string[], suggested: Map<string, string> = new Map(), force = false): void {
    this.findPortraits(ids, force);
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
    for (const ac of this.portraits.values()) ac.abort();
  }

  // ---------- portraits ----------

  /** Does this node get a picture: a person, or a work that is seen? */
  static pictured(n: LineageNode): boolean {
    return n.kind === "person" || (n.kind === "work" && !!n.visual);
  }

  /** Look for a photo of each person, and a picture of each visual work,
   *  among `ids` that has none yet. */
  findPortraits(ids: string[], force = false): void {
    if (!settings.value.ai.findPortraits && !force) return;
    const st = this.board.state;
    for (const id of ids) {
      const n = st.getNode(id);
      if (!n || !RefController.pictured(n) || !n.title.trim() || n.portrait || this.portraits.has(id)) continue;
      if (n.portraitLookup === "none" && !force) continue;
      void this.portrait(n);
    }
  }

  private async portrait(n: LineageNode): Promise<void> {
    const st = this.board.state;
    const ac = new AbortController();
    this.portraits.set(n.id, ac);
    let found: LineageNode["portrait"] | null = null;
    try {
      found = n.kind === "person" ? await findPortrait(n, ac.signal) : await findWorkPicture(n, ac.signal);
    } catch (e) {
      // Unreachable or rate-limited: try again next time.
      if (!(e instanceof LookupFailed)) console.warn("portrait lookup failed", e);
      else console.info("[portraits]", e.message);
      return;
    } finally {
      this.portraits.delete(n.id);
    }
    if (ac.signal.aborted) return;
    const now = st.getNode(n.id);
    if (!now || now.title !== n.title || now.kind !== n.kind || now.portrait) return;
    st.patchShape<LineageNode>(n.id, (x) => ({
      ...x,
      portrait: found ?? undefined,
      portraitLookup: found ? undefined : "none",
    }));
    st.recordHistory();
  }

  /** Remove a node's photo; it is not looked up again on its own. */
  removePortrait(id: string): void {
    this.portraits.get(id)?.abort();
    this.board.state.patchShape<LineageNode>(id, (x) => ({ ...x, portrait: undefined, portraitLookup: "none" }));
    this.board.state.recordHistory();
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
