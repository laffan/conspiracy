// Project and settings persistence.
//
//   Tauri (macOS, iPad): JSON files in the app's data directory —
//     <AppData>/projects/<id>.json, plus projects/index.json (the list the
//     sidebar shows, so opening the app doesn't parse every board), and
//     <AppData>/settings.json (API keys included — see the README).
//   Web (GitHub Pages): IndexedDB for projects (boards with thumbnails
//     outgrow localStorage quickly), localStorage for settings.

import { IS_TAURI } from "./env";
import type { ProjectFile, ProjectMeta } from "../project/model";
import { metaOf } from "../project/model";

export interface ProjectStore {
  list(): Promise<ProjectMeta[]>;
  load(id: string): Promise<ProjectFile | null>;
  save(file: ProjectFile): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface SettingsStore {
  load(): Promise<unknown>;
  save(value: unknown): Promise<void>;
}

// ---------------------------------------------------------------- Tauri

const DIR = "projects";
let appDataReady: Promise<void> | null = null;

/** Creates <AppData>/projects (and with it <AppData>) on first use. */
function ensureDir(): Promise<void> {
  if (!appDataReady) {
    appDataReady = (async () => {
      const fs = await import("@tauri-apps/plugin-fs");
      const opts = { baseDir: fs.BaseDirectory.AppData };
      if (!(await fs.exists(DIR, opts))) await fs.mkdir(DIR, { ...opts, recursive: true });
    })();
  }
  return appDataReady;
}

function tauriProjectStore(): ProjectStore {
  const fsP = import("@tauri-apps/plugin-fs");
  let index: ProjectMeta[] | null = null;

  async function writeAtomic(path: string, text: string): Promise<void> {
    const fs = await fsP;
    const base = fs.BaseDirectory.AppData;
    const tmp = `${path}.tmp`;
    await fs.writeTextFile(tmp, text, { baseDir: base });
    await fs.rename(tmp, path, { oldPathBaseDir: base, newPathBaseDir: base });
  }

  async function readIndex(): Promise<ProjectMeta[]> {
    if (index) return index;
    const fs = await fsP;
    const base = fs.BaseDirectory.AppData;
    await ensureDir();
    try {
      index = JSON.parse(await fs.readTextFile(`${DIR}/index.json`, { baseDir: base })) as ProjectMeta[];
      return index;
    } catch {
      // Missing or damaged: rebuild it from the project files themselves.
      const rebuilt: ProjectMeta[] = [];
      for (const entry of await fs.readDir(DIR, { baseDir: base })) {
        if (!entry.isFile || !entry.name.endsWith(".json") || entry.name === "index.json") continue;
        try {
          rebuilt.push(metaOf(JSON.parse(await fs.readTextFile(`${DIR}/${entry.name}`, { baseDir: base }))));
        } catch { /* skip unreadable files */ }
      }
      index = rebuilt;
      await writeAtomic(`${DIR}/index.json`, JSON.stringify(index));
      return index;
    }
  }

  async function putMeta(meta: ProjectMeta | null, removeId?: string): Promise<void> {
    const list = (await readIndex()).filter((m) => m.id !== (meta?.id ?? removeId));
    if (meta) list.push(meta);
    index = list;
    await writeAtomic(`${DIR}/index.json`, JSON.stringify(list));
  }

  return {
    async list() {
      return [...(await readIndex())].sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async load(id) {
      const fs = await fsP;
      await ensureDir();
      try {
        return JSON.parse(await fs.readTextFile(`${DIR}/${id}.json`, { baseDir: fs.BaseDirectory.AppData })) as ProjectFile;
      } catch {
        return null;
      }
    },
    async save(file) {
      await ensureDir();
      await writeAtomic(`${DIR}/${file.id}.json`, JSON.stringify(file));
      await putMeta(metaOf(file));
    },
    async remove(id) {
      const fs = await fsP;
      await ensureDir();
      try { await fs.remove(`${DIR}/${id}.json`, { baseDir: fs.BaseDirectory.AppData }); } catch { /* already gone */ }
      await putMeta(null, id);
    },
  };
}

function tauriSettingsStore(): SettingsStore {
  const fsP = import("@tauri-apps/plugin-fs");
  return {
    async load() {
      const fs = await fsP;
      try {
        return JSON.parse(await fs.readTextFile("settings.json", { baseDir: fs.BaseDirectory.AppData }));
      } catch {
        return null;
      }
    },
    async save(value) {
      const fs = await fsP;
      await ensureDir();
      await fs.writeTextFile("settings.json", JSON.stringify(value, null, 2), { baseDir: fs.BaseDirectory.AppData });
    },
  };
}

// ---------------------------------------------------------------- Web

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("conspiracy", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("projects")) db.createObjectStore("projects");
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

function webProjectStore(): ProjectStore {
  const dbP = idb();
  return {
    async list() {
      const db = await dbP;
      const all = (await tx<ProjectMeta[]>(db, ["meta"], "readonly", (t) => t.objectStore("meta").getAll())) ?? [];
      return all.sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async load(id) {
      const db = await dbP;
      return (await tx<ProjectFile>(db, ["projects"], "readonly", (t) => t.objectStore("projects").get(id))) ?? null;
    },
    async save(file) {
      const db = await dbP;
      await tx(db, ["projects", "meta"], "readwrite", (t) => {
        t.objectStore("projects").put(file, file.id);
        t.objectStore("meta").put(metaOf(file), file.id);
      });
    },
    async remove(id) {
      const db = await dbP;
      await tx(db, ["projects", "meta"], "readwrite", (t) => {
        t.objectStore("projects").delete(id);
        t.objectStore("meta").delete(id);
      });
    },
  };
}

function webSettingsStore(): SettingsStore {
  const KEY = "conspiracy.settings";
  return {
    async load() {
      try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch { return null; }
    },
    async save(value) {
      localStorage.setItem(KEY, JSON.stringify(value));
    },
  };
}

export const projectStore: ProjectStore = IS_TAURI ? tauriProjectStore() : webProjectStore();
export const settingsStore: SettingsStore = IS_TAURI ? tauriSettingsStore() : webSettingsStore();
