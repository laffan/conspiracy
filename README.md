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

- **Build Initial Graph.** Type a subject in the bar at the top and press
  the button (or ↩). ⌘-click the button, or press ⌘↩, to add instructions
  first ("focus on media theory", "stay before 1950", …). Once the board has
  a graph the bar is hidden. Press / or the ✦ button at the top right to
  bring it back for another graph.
- **Links.** Each node lists a few "potential links": directions the lineage
  could go next.
  - Clicking a link generates three new connected nodes from it.
  - ⌘-clicking asks for instructions first.
  - Clicking the link's dot expands it at once.
  - Double-clicking the label edits it.
- **Edges.** Drag from any dot to connect two nodes. Drop on an empty spot to
  create a new node there. A node can have any number of incoming and
  outgoing connections, and every connection has a dot where it leaves and
  where it arrives. Selecting an edge lets you edit its label, have the AI
  suggest one, reverse its direction, or delete it.
- **Sources for works.** Works (papers, books, chapters) get links under
  their summary:
  - **PDF** (red badge): an open-access copy.
  - **DOI**: the work's DOI page, with a copy button beside it that copies
    the `https://doi.org/…` link.
  - A plain link: an open-access page such as PubMed Central.
  - **Search**: a Google Scholar search, when nothing could be confirmed.

  The links come from Crossref and OpenAlex, not from the model. The model is
  asked for each work's authors and, only if it knows it exactly, its DOI.
  - A suggested DOI is kept only if Crossref's record for it has a matching
    title and author.
  - Otherwise Crossref is searched by title, author and year with the same
    check. A much later record by the same author is accepted only as a
    reprint or translation of a pre-1980 work.
  - OpenAlex then supplies an open-access PDF or page for the DOI.

  To set a source by hand, select a node and press **Source** (an empty
  entry looks it up again), or paste a URL or DOI while the node is
  selected.
- **In-app browser.** In the macOS and iPad apps, links open in a modal
  browser over the canvas rather than in Safari. It has back / forward /
  reload buttons and an address field, with copy and share buttons joined to
  the field. The field takes a web address, a DOI (opened at doi.org) or
  words to search for (DuckDuckGo). The ↗ button opens the page in your
  default browser. Keys: ⌘L address, ⌘[ / ⌘] back / forward, ⌘R reload, Esc
  or ⌘W close.
  - Share uses the system share sheet on iPad and the Web Share API on macOS.
    Where the web view has no Web Share API, the address is copied instead.
  - The web version opens links in a new tab: most sites refuse to be shown
    inside another page.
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
  - Nodes make room on drop. Each node the dropped one lands on moves away
    from it: down or up when the two overlap one above the other, right or
    left when side by side. A node pushed onto another pushes that one the
    same way, so a column shifts as one. Hold ⇧ while releasing to drop on
    top instead. Undo restores both.
  - ⌘→ / ⌘↓ / ⌘← create a child, create a sibling, or go to the parent, as in
    Hush.
- **Outline** (right sidebar, ⌘⇧O). The graph as an indented list of
  titles, each with a dot in its kind's colour (the same colours as on the
  canvas).
  - A node with several parents is repeated under each of them (marked ↗), so
    the outline stays a tree. A connection that loops back is marked ↺ and
    not expanded again.
  - The chips at the top filter by kind (people, works, concepts…). Click a
    chip to hide or show that kind; ⌥-click to show only that kind. Children
    of hidden nodes move up to the nearest shown ancestor, marked "…".
  - While the outline is open, nodes of the kinds it hides fade on the
    canvas, along with their connections.
  - Drag the panel's left edge to resize it; double-click the edge to reset.
  - Keyboard, once the list has focus (click a row):
    - ↑ / ↓ move through the rows, selecting each node and scrolling the
      canvas to it if it is out of view.
    - → unfolds a row, or steps into its first child.
    - ← folds a row, or steps out to its parent.
    - Home / End jump to the first / last row.
    - ↩ edits the title.
    - Esc returns the keys to the canvas.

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
| / | Show the subject bar (to build another graph) |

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
  - sources: turn the DOI/PDF lookup on or off, and an optional, free
    [OpenAlex API key](https://openalex.org). DOI lookups work without the
    key; with it, works Crossref has no record of are also searched by title
    in OpenAlex.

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

Source lookups send a work's title, authors and year (or a DOI) to
`api.crossref.org` and `api.openalex.org`. No contact details are sent, so
Crossref answers from its public pool, which allows one search per second.
Lookups are queued at that rate and retried when rate-limited. A lookup that
fails is not recorded as "nothing found", so it can be retried later.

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
  It includes the trackpad fix from Snorkle: native indirect input, and a
  single window scene run by Tao's `TaoSceneDelegate`. Without it, vertical
  trackpad and mouse-wheel scrolling arrived sideways in landscape. A plist
  change needs a rebuild (`npm run ios:dev` / `build:ios`); reloading the
  JavaScript does not apply it. If the app was generated before this change,
  run `npm run ios:init` again.
- **`tauri-plugin-pencil`** (copied from Hush) provides:
  - the Pencil's double-tap, which toggles the eraser
  - hiding the status bar and home indicator
  - hardware-keyboard focus
  - ⌘Z / ⇧⌘Z, which iPadOS would otherwise send to its Edit menu
- **Pencil input:** in the iPad app only the Pencil draws; fingers pan, pinch
  and select.
- **Touch gestures:**
  - Outside pen mode, two-finger pan and pinch are handled by the canvas's
    pointer code (`src/canvas/pointer.ts`). In pen mode they are handled by
    the ink engine's recogniser (`src/canvas/ink/engine/gestures.js`).
  - The recogniser listens on the whole window, so it used to take every
    two-finger touch in any tool. The canvas then kept dragging, and
    selecting, the node under the first finger while the camera zoomed.
  - A pinch that starts with a finger on a node puts the selection back as
    it was.
  - Trackpad pinches arrive from WebKit both as gesture events and as
    ctrl+wheel, so only one of the two zooms at a time.
- **`tauri-plugin-browser-view`** shows the in-app browser on iPad. It is a
  WKWebView over the browser modal and presents the share sheet. On macOS the
  browser is a child webview of the main window, which needs Tauri's
  `unstable` feature (`src-tauri/src/browser.rs`). Both are adapted from the
  capture browser in
  [zotero-helper](https://github.com/laffan/zotero-helper).

## Web version (GitHub Pages)

The web version is the same code built with `--mode web`:

- `__TARGET__` is `"web"`, so the Tauri plugins, Pencil bridge and file
  dialogs are left out.
- Projects are kept in the browser, and import/export use ordinary downloads
  and file pickers.
- The mouse and trackpad pen still works.

`.github/workflows/pages.yml` (on `main`) builds `dist-web/` and deploys it on
every push to `main`, or when run by hand from the Actions tab. Pages must be
set to deploy from GitHub Actions (Settings → Pages → Source). By default,
the `github-pages` environment accepts deployments only from the default
branch.

The build uses relative asset paths, so it works from
`https://<user>.github.io/<repo>/`.

## Layout

```
index.html               entry for both targets
src/main.ts              wiring: board, AI, sidebar, settings, toolbar
src/canvas/              board, nodes, edges, pointer/keyboard/clipboard,
                         outline, minimap, layout; ink/ is Hush's ink engine
src/ai/                  providers (Anthropic, OpenAI), prompts, schemas, actions
src/refs/                DOI / PDF lookup (Crossref, OpenAlex) and the Source button
src/ui/                  sidebar, settings modal, toolbar, subject bar, popovers,
                         in-app browser
src/platform/            Tauri vs web: storage, files, HTTP, clipboard, Pencil, ⌘Z bridge
src-tauri/               Tauri 2 shell (src/browser.rs: in-app browser),
                         tauri-plugin-pencil, tauri-plugin-browser-view
.github/workflows/       Pages deployment (on main)
```
