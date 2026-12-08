# Conspiracy

A canvas for mapping conceptual lineages: where an idea, person or work comes
from, and what it feeds into. You give it a subject ("José van Dijck",
"memory scholar José van Dijck", "mediated memory"), and an AI model sketches
a first graph of titled nodes with one- or two-sentence summaries, joined by
edges labelled with a word or two. From there you grow it by hand or by
asking for more.

It runs as a Tauri 2 app on macOS and iPad, and as a reduced web version for
GitHub Pages. The canvas layer (ink engine, selection, drag areas, minimap,
outline, flowchart navigation) is ported from the Notebook in
[Hush](https://github.com/laffan/hush).

## Using it

- **Build Initial Graph.** Type a subject in the bar at the bottom and press
  the button (or ↩). ⌘-click the button, or press ⌘↩, to add instructions
  first ("focus on media theory", "stay before 1950", …).
- **Links.** Each node lists a few "potential links": directions the lineage
  could go next.
  - Clicking a link generates three new connected nodes from it.
  - ⌘-clicking asks for instructions first.
  - Clicking the link's dot expands it at once.
  - Double-clicking the label edits it.
- **Edges.** Drag from any dot to connect two nodes. Drop on an empty spot to
  create a new node there. A node can have any number of incoming and
  outgoing connections. Selecting an edge lets you edit its label, have the AI
  suggest one, reverse its direction, or delete it.
- **Manual nodes.** With the Node tool (N), click to place a node and type a
  title. Then fill in the rest yourself, or press **Fill** (⌘↩ in the title)
  to have the AI complete only the empty fields.
- **Paste.**
  - Text pastes into whichever field you are editing. Pasting a multi-line
    list into a link becomes several links.
  - An image pasted while a node is selected or being edited becomes its
    thumbnail. Pasted anywhere else, it becomes an image on the canvas.
- **Notes, areas, ink.**
  - Double-click the canvas for a text note.
  - The Area tool (A), or ⌘G on a selection, draws a drag area that carries
    its contents when moved.
  - The pen (P) draws ink. Ink drawn in the automatic colour flips between
    dark and light with the appearance.
- **Flowchart behaviour.**
  - Dragging a node carries the descendants that hang only from it; hold ⌥ to
    move it alone.
  - ⌘→ / ⌘↓ / ⌘← create a child, create a sibling, or go to the parent, as in
    Hush.
- **Outline** (right sidebar, ⌘⇧O). The graph as an indented list of titles.
  A node with several parents is repeated under each of them (marked ↗), so
  the outline stays a tree. A connection that loops back is marked ↺ and not
  expanded again.

### Keyboard

| Keys | Action |
| --- | --- |
| V N T A | Select, Node, Note, Area tools |
| P E L | Pen: draw, erase, lasso |
| Space (hold) | Pan |
| ⌘Z / ⇧⌘Z | Undo / redo (two- and three-finger tap on iPad) |
| ⌘A, ⌘D, ⌘G | Select all, duplicate, wrap in area |
| ⌫ | Delete selection |
| ↩ | Edit the selected node's title or the selected edge's label |
| Arrow keys | Nudge (⇧ for 10px) |
| ⇧T | Tidy the selected lineage, or everything |
| 1 / 2 | Fit all / fit selection |
| ⌘= ⌘- ⌘0 | Zoom in / out / 100% |
| ⌘\\ | Projects sidebar |
| ⌘⇧O, ⌘⇧M | Toggle outline, minimap |
| ⌘, | Settings |
| / | Focus the subject bar |

## Settings

- **Appearance:**
  - light, dark or system mode, with a theme for each
  - node font
  - title, summary, link and note sizes
  - minimap and outline visibility
- **AI:**
  - provider (Anthropic or OpenAI), API keys and model; a custom model ID can
    be typed in
  - effort
  - graph limits: nodes and levels for the initial graph, connections per
    expansion

The initial graph is limited to **25 nodes** and **5 levels** by default. The
model chooses the shape within those limits: one wide level, a long chain, or
anything in between.

> Your request also gave "25 levels of one node each" as an example, which
> conflicts with the 5-level limit. I kept 5 levels as the default and made
> both limits adjustable: up to 25 levels and up to 60 nodes. Set the levels
> to 25 if you want long single-file chains to be possible.

### Where keys and projects are stored

| | App (macOS / iPad) | Web version |
| --- | --- | --- |
| Projects | `<AppData>/projects/<id>.json`, plus `index.json` | IndexedDB in the browser |
| Settings and API keys | `<AppData>/settings.json` | `localStorage` |

In both cases the keys are stored **in plain text**. Requests go straight from
the app or the browser to `api.anthropic.com` or `api.openai.com`; there is no
server of our own in between. On the web version, anyone who can run scripts
on the page's origin can read the key, so use a key with a spending limit.

Projects can be exported to and imported from `.json` files from the sidebar.

### Models

- Defaults: `claude-opus-5-5` for Anthropic and `gpt-6.2-astra` for OpenAI.
- Responses are requested as structured JSON (JSON Schema output on both
  APIs), then checked and trimmed before anything reaches the canvas.
- Anthropic requests opt in to server-side model fallback, and both providers
  retry without an option if a model rejects it.

## Development

Requires Node 20.19+ (CI uses 24). The native builds also need Rust and the
Tauri 2 prerequisites.

```sh
npm install

npm run dev          # Vite dev server for the app target (http://localhost:5173)
npm run dev:web      # the same, built as the web version
npm run typecheck
npm run build        # app frontend → dist/
npm run build:web    # web version → dist-web/
```

### macOS

```sh
npm run tauri:dev    # runs the app with the dev server
npm run build:macos  # bundles Conspiracy.app / .dmg into src-tauri/target/release/bundle
```

### iPad

These steps need a Mac with Xcode and the Rust iOS targets
(`rustup target add aarch64-apple-ios aarch64-apple-ios-sim`).

```sh
npm run ios:init     # generates src-tauri/gen/apple (not committed)
npm run ios:dev      # simulator or a connected device
npm run build:ios
```

- **Signing:** set your team in Xcode, or set `bundle.iOS.developmentTeam` in
  `src-tauri/tauri.conf.json`.
- **Info.plist:** `src-tauri/Info.ios.plist` is merged into the generated one.
- **`tauri-plugin-pencil`** (copied from Hush) provides:
  - the Pencil's double-tap, which toggles the eraser
  - hiding the status bar and home indicator
  - hardware-keyboard focus
  - ⌘Z / ⇧⌘Z, which iPadOS would otherwise send to its Edit menu
- **Pencil input:** in the iPad app only the Pencil draws; fingers pan, pinch
  and select.

## Web version (GitHub Pages)

The web version is the same code built with `--mode web`:

- `__TARGET__` is `"web"`, so the Tauri plugins, Pencil bridge and file
  dialogs are left out.
- Projects are kept in the browser, and import/export use ordinary downloads
  and file pickers.
- The mouse and trackpad pen still works.

`deploy/pages.yml` is a GitHub Actions workflow that builds `dist-web/` and
deploys it. It is kept outside `.github/workflows/` because the session that
wrote it could not push workflow files. To turn it on:

1. Copy it into place and commit:
   `mkdir -p .github/workflows && git mv deploy/pages.yml .github/workflows/pages.yml`
2. Settings → Pages → Build and deployment → Source: **GitHub Actions**.
3. Push to `main`, or run the workflow by hand from the Actions tab. By
   default, the `github-pages` environment accepts deployments only from the
   default branch.

The build uses relative asset paths, so it works from
`https://<user>.github.io/<repo>/`.

## Layout

```
index.html               entry for both targets
src/main.ts              wiring: board, AI, sidebar, settings, toolbar
src/canvas/              board, nodes, edges, pointer/keyboard/clipboard,
                         outline, minimap, layout; ink/ is Hush's ink engine
src/ai/                  providers (Anthropic, OpenAI), prompts, schemas, actions
src/ui/                  sidebar, settings modal, toolbar, subject bar, popovers
src/platform/            Tauri vs web: storage, files, HTTP, Pencil, ⌘Z bridge
src-tauri/               Tauri 2 shell and tauri-plugin-pencil
deploy/pages.yml         Pages workflow (move to .github/workflows/)
```
