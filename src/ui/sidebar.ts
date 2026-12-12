// Projects sidebar (left). Opened from the button in the upper left; the
// settings button sits at its foot.

import type { ProjectController } from "../project/controller";
import type { ProjectMeta } from "../project/model";
import { h } from "./dom";
import { I } from "./icons";
import { chooseFrom } from "./popover";
import { openTextFile, safeFileName, saveTextFile } from "../platform/files";
import { IS_WEB } from "../platform/env";
import { projectStore } from "../platform/storage";

export interface SidebarHost {
  openSettings(): void;
  toast(msg: string): void;
}

export class Sidebar {
  readonly el: HTMLElement;
  private list: HTMLDivElement;
  private renaming: string | null = null;
  open = false;

  constructor(parent: HTMLElement, private projects: ProjectController, private host: SidebarHost, private onToggle: (open: boolean) => void) {
    const newBtn = h("button", { class: "cn-icon-btn", type: "button", title: "New project", "aria-label": "New project" });
    newBtn.innerHTML = I.plus;
    newBtn.addEventListener("click", () => { void projects.create(); });
    this.list = h("div", { class: "cn-projects" });
    const importBtn = h("button", { class: "cn-btn cn-btn-ghost", type: "button", title: "Import a project file" });
    importBtn.innerHTML = `${I.upload}<span>Import…</span>`;
    importBtn.addEventListener("click", () => { void this.importProject(); });
    const settingsBtn = h("button", { class: "cn-btn cn-btn-ghost", type: "button", title: "Settings: appearance and AI" });
    settingsBtn.innerHTML = `${I.settings}<span>Settings</span>`;
    settingsBtn.addEventListener("click", () => host.openSettings());
    this.el = h("aside", { class: "cn-sidebar cn-ui", "aria-label": "Projects" },
      h("header", { class: "cn-sidebar-head" }, h("span", { class: "cn-sidebar-title" }, "Projects"), newBtn),
      this.list,
      h("footer", { class: "cn-sidebar-foot" },
        importBtn,
        settingsBtn,
        IS_WEB ? h("p", { class: "cn-sidebar-note" }, "Web version: projects are kept in this browser only.") : null,
      ),
    );
    parent.append(this.el);
    projects.onChange(() => this.render());
    this.render();
  }

  toggle(open = !this.open): void {
    this.open = open;
    this.el.classList.toggle("is-open", open);
    document.body.classList.toggle("sidebar-open", open);
    this.onToggle(open);
  }

  /** Projects newest first; each subgraph indented under the project it
   *  was made from (a subgraph whose parent is gone stands on its own). */
  render(): void {
    const cur = this.projects.current?.id;
    const ids = new Set(this.projects.list.map((m) => m.id));
    const rows: HTMLElement[] = [];
    const placed = new Set<string>();
    const add = (m: ProjectMeta, depth: number) => {
      if (placed.has(m.id)) return;
      placed.add(m.id);
      rows.push(this.row(m, m.id === cur, depth));
      for (const c of this.projects.children(m.id)) add(c, depth + 1);
    };
    for (const m of this.projects.list) if (!m.parentId || !ids.has(m.parentId)) add(m, 0);
    // Anything left is in a loop of parents; list it plainly.
    for (const m of this.projects.list) add(m, 0);
    if (rows.length === 0) rows.push(h("div", { class: "cn-projects-empty" }, "No projects yet."));
    this.list.replaceChildren(...rows);
  }

  private row(m: ProjectMeta, active: boolean, depth = 0): HTMLElement {
    if (this.renaming === m.id) {
      const input = h("input", { class: "cn-rename", type: "text", value: m.title });
      const done = (save: boolean) => {
        if (this.renaming !== m.id) return;
        this.renaming = null;
        if (save && input.value.trim() && input.value.trim() !== m.title) void this.projects.rename(m.id, input.value);
        else this.render();
      };
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") done(true);
        if (e.key === "Escape") done(false);
      });
      input.addEventListener("blur", () => done(true));
      requestAnimationFrame(() => { input.focus(); input.select(); });
      return h("div", { class: "cn-project is-renaming" }, input);
    }
    const menu = h("button", { class: "cn-icon-btn cn-project-menu", type: "button", title: "More", "aria-label": "More" });
    menu.innerHTML = I.menu;
    menu.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.menu(m, { x: e.clientX, y: e.clientY });
    });
    const date = new Date(m.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const sub = depth > 0 ? h("span", { class: "cn-project-sub", "aria-hidden": "true", html: I.subgraph }) : null;
    const row = h("div", {
      class: `cn-project ${active ? "is-active" : ""} ${depth ? "is-subgraph" : ""}`.replace(/\s+/g, " ").trim(),
      role: "button", tabindex: "0", style: depth ? `--depth: ${depth}` : undefined,
      title: m.focus ? `Subgraph: ${m.focus}` : undefined,
    },
      sub,
      h("div", { class: "cn-project-text" },
        h("div", { class: "cn-project-title" }, m.title || "Untitled"),
        h("div", { class: "cn-project-meta" }, `${m.view === "timeline" ? "Timeline" : "Graph"} · ${m.nodeCount} node${m.nodeCount === 1 ? "" : "s"} · ${date}`),
      ),
      menu,
    );
    row.addEventListener("click", () => { if (!active) void this.projects.open(m.id); });
    row.addEventListener("dblclick", () => { this.renaming = m.id; this.render(); });
    row.addEventListener("keydown", (e) => { if (e.key === "Enter" && !active) void this.projects.open(m.id); });
    return row;
  }

  private async menu(m: ProjectMeta, at: { x: number; y: number }): Promise<void> {
    const choice = await chooseFrom(at, m.title || "Untitled", [
      { value: "rename", label: "Rename" },
      { value: "duplicate", label: "Duplicate" },
      { value: "export", label: "Export as JSON…" },
      { value: "delete", label: "Delete…" },
    ]);
    if (choice === "rename") { this.renaming = m.id; this.render(); }
    else if (choice === "duplicate") await this.projects.duplicate(m.id);
    else if (choice === "export") await this.exportProject(m.id);
    else if (choice === "delete") {
      const subs = this.projects.children(m.id).length;
      const note = subs ? ` Its ${subs === 1 ? "subgraph stays" : `${subs} subgraphs stay`} as ${subs === 1 ? "a project" : "projects"} of ${subs === 1 ? "its" : "their"} own.` : "";
      const sure = await chooseFrom(at, `Delete “${m.title || "Untitled"}”? This can't be undone.${note}`, [
        { value: "yes", label: "Delete project" },
        { value: "no", label: "Cancel" },
      ]);
      if (sure === "yes") await this.projects.remove(m.id);
    }
  }

  async exportProject(id = this.projects.current?.id): Promise<void> {
    if (!id) return;
    await this.projects.flush();
    const file = id === this.projects.current?.id ? this.projects.snapshot() : await projectStore.load(id);
    if (!file) return;
    try {
      const ok = await saveTextFile(`${safeFileName(file.title)}.conspiracy.json`, JSON.stringify(file, null, 1));
      if (ok && !IS_WEB) this.host.toast("Exported.");
    } catch (e) {
      console.error(e);
      this.host.toast("Export failed.");
    }
  }

  private async importProject(): Promise<void> {
    try {
      const text = await openTextFile();
      if (!text) return;
      await this.projects.importFile(text);
      this.host.toast("Imported.");
    } catch (e) {
      console.error(e);
      this.host.toast("That file isn't a Conspiracy project.");
    }
  }
}
