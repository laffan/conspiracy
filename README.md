# Conspiracy

A canvas for mapping conceptual lineages: where an idea, person or work comes
from, and what it feeds into. You give it a subject ("José van Dijck",
"memory scholar José van Dijck", "mediated memory"), and an AI model sketches
a first graph of titled nodes with one- or two-sentence summaries, joined by
edges labelled with a word or two, and dated where the years are known. You
read it as a graph or as a timeline, the same nodes either way. From there
you grow it by hand or by asking for more. You can also start by hand, on an
empty canvas, and ask the AI only where you want it. What the AI wrote stays
blueprint-blue until you edit it.

It runs as a Tauri 2 app on macOS and iPad, and as a reduced web version for
GitHub Pages. The canvas layer (ink engine, selection, drag areas, minimap,
outline, flowchart navigation) is ported from the Notebook in
[Hush](https://github.com/laffan/hush).

## Using it

- **Graph | Timeline.** A project has two views, as equals: the graph (the
  nodes and their connections on the canvas) and the timeline (the same
  nodes along a line of years). The switch for them sits at the top
  centre; ⇧Y switches too.
  - Each project reopens in the view it was left in, and the Projects list
    shows it ("Timeline · 14 nodes"). New projects start in the view used
    last.
  - The bottom toolbar works on whichever view is showing. In the timeline,
    the canvas tools step aside and zoom and fit act on the timeline.
- **Start by hand.** Double-click an empty canvas and type. The prompt entry
  at the top goes away as soon as there is something on the board; press / or
  the ✦ button at the top right to bring it back. If the board is emptied
  again, it returns by itself.
- **Build.** Type a subject in the bar at the top and press the button (or
  ↩). The Graph | Timeline switch at the bar's left chooses what the build
  is centred on, and the button says which ("Build graph", "Build
  timeline").
  - Centred on the graph, the AI follows the clearest threads of influence
    from the subject.
  - Centred on the timeline, it picks nodes that trace the subject through
    time (its sources, the turning points, where it stands now), spread
    across the whole period and with every node dated.
  - Either way the result is the same kind of thing: connected nodes, every
    one reachable from the subject, with years wherever the AI knows them.
    The other view is always one click away. The project opens in the view
    it was built for.
  - ⌘-click the button, or press ⌘↩, to add instructions first ("focus on
    media theory", "stay before 1950", …).
  - Once there is something on the board the bar is put away and the switch
    stands on its own in its place. Press / or the ✦ button at the top right
    to bring the bar back for another build. After a build that failed, the
    bar stays so you can try again.
- **Blueprints: who wrote what.** Every node keeps a record of whether the AI
  or a person made it. A node the AI wrote is drawn as a blueprint until
  someone edits it: no background, and everything on it in blue lines, like
  an X-ray. From then on it has its ordinary colours, and the record still says the AI wrote it first.
  - An edit is a change to what the node says: its title, summary, year,
    kind, links (adding, renaming or removing one, **+ Link** included),
    source or picture. Undoing the edit turns the node blue again.
  - These are not edits: selecting, moving, reordering or resizing it,
    connecting it, asking it questions, following its links, and anything the
    app looks up for it.
  - A node you made stays yours when you press **Fill**. The starting node of
    a build or a subgraph is the AI's, since the AI writes its summary.
  - The blue shows on the canvas and in the lineage view. The kind is still
    named at the top, without its colour. Pictures are printed in blue too;
    hover to see one as it is.
  - Nodes saved before origins were recorded have none, and look as they
    always did.
- **Links.** Each node lists a few "potential links": directions the lineage
  could go next.
  - Clicking a link generates three new connected nodes from it.
  - ⌘-clicking asks for instructions first.
  - Clicking the link's dot expands it at once.
  - Double-clicking the label edits it.
  - Every connection leaving a node leaves from a row in this list. A
    connection made without a link (the initial graph's own connections, or
    one drawn from the node's edge dot) gets a row of its own at the top of
    the list. Until you give the row a label it shows the title of the node
    it leads to, and clicking it goes to that node. Removing a row (× on
    hover) removes the connections that leave from it; undo brings them
    back.
  - A row that carries connections shows their labels at its right
    ("draws on", "critiques"), the same labels as on the edges.
- **Kinds.** A node with a kind (person, work, concept…) has a header band
  in that kind's colour, holding the kind and the year. Click the kind to
  change it. Select a node without one and click "kind" at its top to choose.
  The outline's dots use the same colours.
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
- **Photos of people, pictures of works.** Person nodes get a photo beside
  the title and summary: the lead image of the person's English Wikipedia
  article.
  - Only freely licensed images are used, the ones Wikipedia's
    `pageimages` returns by default.
  - A photo is used only when Wikidata says the article is about a human and
    their birth and death years fit the node's date. A namesake, a crater or
    a book is skipped, and a node gets no photo rather than a doubtful one.
  - Works that are seen rather than read (a painting, photograph,
    sculpture, building, film, poster) get a picture too, shown whole across
    the top of the node. The AI marks these works as visual when it writes
    them. The picture is the lead image of the work's own article, searched
    by title and makers. It is used only when the article's title names the
    work and nothing else, and Wikidata says the item is a visual thing (a
    painting, photograph, film, building… or anything with a creator,
    director or architect). Books and papers never get one: their pictures
    would only be covers.
  - Clicking the photo or picture opens the article; ⌥-click opens the
    image's page with its author and licence. × (hover, node selected)
    removes it, and it is not looked up again. Changing a node's kind to
    Person looks one up.
- **Words → links.** Select words in a node's summary or chat and a
  **+ Link** button appears over them. It adds the words to the bottom of
  that node's link list, ready to follow like any other link (undo removes
  it; a label the node already has is not added twice).
  - With a mouse, drag across the summary of the selected node. A plain
    click still edits it.
  - In the chat, any pointer can select.
  - On iPad, tap the summary to edit it, then select words as usual.
- **Follow-up questions.** Selecting a single node opens a text box under its
  summary. Ask a question (↩; ⇧↩ for a new line) and the answer streams in
  under it. The model sees the node, its path from the start, its
  connections and the other titles on the map. The conversation is saved
  with the node. It collapses when the node is deselected, and a chat icon
  on the node's top-right corner marks that it has one. The bin button
  clears it. If a request fails or is stopped, the question goes back into
  the box.
- **Lineage view.** With one node selected, the lineage button in the
  selection toolbar (or ⇧L) lays out its ancestors and descendants in a
  single horizontal line, over the faded canvas. Ancestors are on the left
  and descendants on the right, one column per generation.
  - Drag, scroll or swipe to move along it.
  - Click a node to select it, as on the canvas: its follow-up chat opens
    and you can ask it questions there. The node stays selected on the
    canvas. Clicking between the nodes clears the selection.
  - Double-click a node to follow its lineage instead.
  - **Show on canvas** closes the view and goes to the selected node.
  - Esc or × closes it (Esc in the chat box only leaves the box).

  Nothing on the canvas moves.
- **Tooltips.** Every button shows what it does on hover, with a mouse,
  trackpad or hovering Pencil.
- **Manual nodes.** With the Node tool (N), click to place a node and type a
  title. Then fill in the rest yourself: click the kind, year or summary, or
  go through them with Tab, in any order. A node left with nothing in it is
  discarded. Or press **Fill** (⌘↩ in the title) to have the AI complete only
  the empty fields. The Fill buttons (on the
  node and in the selection toolbar) show only while the node is missing
  its summary or any labelled link.
- **Subgraphs.** The subgraph button in a node's selection toolbar makes a
  new graph from that node, linked to the current one.
  - A dialog shows the node beside a box for how the new graph should use
    it: "intellectual influences" and "who they influenced" lead to very
    different graphs from the same person. Suggestions come from the
    node's kind and its own links.
  - The AI builds the new graph from the node outward in that direction.
    It is told where the node sits in the original map (its subject, the
    path to the node and its connections). The node keeps its kind, date,
    sources and photo in the new graph.
  - In Projects the subgraph is indented under the project it came from.
    Deleting that project keeps its subgraphs as projects of their own.
  - The original node gets a button for each subgraph made from it. In
    the subgraph, the original project's name appears before its own at the
    top left; clicking it goes back to the node.
- **Timeline.** The timeline view (the switch at the top centre, or ⇧Y)
  shows the project's nodes along a line of years.
  - People are strips from birth to death. A strip runs to the present for
    the living, and fades out when the end is unknown. A tick on a strip
    marks each of that person's works on the map.
  - Works are points at their first publication. Concepts and theories
    are points when they were put forward. Movements, institutions and
    events are strips when they have an end, points otherwise. Rough dates
    (c., a decade, a century) have soft ends or hollow points.
  - Each kind has its own band, packed so that labels don't overlap.
  - Hovering shows the node's summary. For a work it adds its author's age
    at publication; for a person, their works with the age at each.
  - Clicking an item shows its connections as lines (the rest fades) and
    selects the node. Each line leaves from a dot on the side of the strip
    or point that faces the other end (the top or bottom, or an arc over
    the top when both are on the same row), and its label sits in a small
    tag on the line. Selecting a node elsewhere (in the outline) selects
    it on the timeline too. Double-clicking (or double-tapping) goes to it
    in the graph view.
  - Drag or scroll to move along. Pinch, ⌘ + wheel (Ctrl + wheel on
    Windows and Linux), + / −, or the bottom toolbar zoom; 0 or 1 (or the toolbar's fit button) fits the
    whole span. Esc clears the selection.
  - While a build is running on an empty project the timeline says so;
    nodes appear on it as soon as the AI answers.
  - Dates come from the nodes. The AI now gives years with every node it
    writes (birth and death, publication, start and end). Otherwise the
    year label is read: "1998", "1866–1929", "b. 1950", "c. 1920s",
    "384–322 BCE", "early 20th century". Editing a node's year label
    replaces its years with what the new label says.
  - Nodes with no date are listed under the timeline; click one to give it
    a year. **Find dates** asks the AI for the years of those, and of nodes
    dated only roughly. It leaves a year empty rather than guess, and a
    node with no year label gets one from the answer.
  - **Graphs** in the timeline's header (shown when the project has
    subgraphs, or is one) adds related graphs to the same timeline. You
    can tick the graph this one was made from and any subgraph under it,
    at any depth. Each graph has a letter (A, B…). The open graph is always
    shown. Each project remembers its own choice.
  - **By kind** (the default) merges the layers into one set of kind
    bands. A node that is in more than one graph is drawn once: a
    subgraph's root matches the node it was made from, and other nodes
    match by title. Letters after a name show which graphs it is in, and
    connections from every graph shown are drawn.
  - **By graph** gives each graph a block of bands of its own, the open
    graph first. Clicking a node also draws a dotted line to the same
    node in the other graphs.
  - Double-clicking a node that is only in another graph opens that graph
    at the node. The undated list and Find dates cover the open graph only.
- **Paste.**
  - Text pastes into whichever field you are editing. Pasting a multi-line
    list into a link becomes several links.
  - An image pasted while a node is selected or being edited becomes its
    thumbnail. Pasted anywhere else, it becomes an image on the canvas.
- **Notes, areas, ink.**
  - Double-click the canvas for a text note.
  - **Convert to card** in a note's toolbar makes it a full node in the same
    place, with a kind, title and summary. The note's text becomes the
    summary and the title is next to be typed. Its connections are kept.
  - The Area tool (A), or ⌘G on a selection, draws a drag area that carries
    its contents when moved.
  - The pen (P) draws ink. Ink drawn in the automatic colour flips between
    dark and light with the appearance.
  - The pen only writes. Holding it still never turns a stroke into a
    selection, and putting it down clears any selection so it writes at
    once. To select ink, use the lasso (L) or the Select tool.
- **Zoom and scroll.** A two-finger trackpad swipe or a mouse wheel moves
  the canvas, up and down and sideways (⇧ turns a mouse wheel sideways).
  ⌘ + wheel zooms around the pointer (Ctrl + wheel on Windows and Linux).
  Pinching on a trackpad, or with two fingers on an iPad, zooms too, as do
  the toolbar's ± buttons and ⌘= / ⌘-.
  - Zoom stops at 100%: nodes are never drawn larger than their own size.
  - The dot paper keeps the same spacing on screen at every zoom. It moves
    with the canvas when you pan and stays still when you zoom. Zooming out
    past about 60%, a second set of dots fades in halfway between the first,
    fully there by about 30%.
- **Layout.** The app places every node that hangs from another. You place
  only the root of each map (a map is a root and everything reachable from
  it); the rest is laid out again whenever the graph changes: links added or
  removed, nodes grown or shrunk, branches reordered.
  - Columns are generations. The gap after a column grows with how far
    its connections have to travel up or down (a node with many
    descendants fans out wide), so the curves keep running forwards
    instead of bending back. The gap is worked out from the nodes at rest,
    so selecting a node never moves the columns.
  - Each subtree is arranged before its parent. A child sits level with the
    link row its connection leaves from, so a lone child's connection is a
    straight line, and several children fan out evenly above and below
    their rows.
  - Neighbouring families are pushed apart only as far as their
    descendants need, so parents with many descendants get more room.
    Siblings are 36px apart and families 76px; no two nodes come closer than
    15px.
  - A node with several parents is placed under the first that reaches
    it; its other connections are drawn as they fall.
  - Selecting a node opens its chat and actions. The nodes below it in its
    column move down to make room for them; nothing above it moves.
  - Maps keep apart by themselves: a map dragged onto another pushes that
    one aside, and a map that grows into its neighbour pushes the neighbour
    away. ⇧T lines the maps up one under another (the selected ones, or all).
  - Changes glide into place; undo restores the earlier arrangement along
    with the change.
- **Flowchart behaviour.**
  - Dragging a node reorders its branch among its siblings. The branch
    lifts, the other branches show where it would land, and a dashed outline
    marks the drop place. Releasing commits the order and the app lays the
    map out around it; Esc during the drag cancels. A node can be moved
    among the children of its parent, not to a different parent.
  - The order is kept in the graph: a branch that is alone on its link row
    moves the row in the parent's list of links; branches that share a row
    change the order of their connections.
  - ⌥↑ / ⌥↓ move the selected node's branch up or down one place.
  - Dragging a map's root moves the whole map. Notes, areas and ink move
    freely as before, and align / distribute work on them and on map roots.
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
  - Drag a row to reorder its branch among its siblings, as on the canvas. A
    line marks where it will land and the canvas previews the result; Esc
    cancels. On a touch screen, hold the row for a moment before dragging.
  - Drag the panel's left edge to resize it; double-click the edge to reset.
  - Keyboard, once the list has focus (click a row):
    - ↑ / ↓ move through the rows, selecting each node and scrolling the
      canvas to it if it is out of view.
    - → unfolds a row, or steps into its first child.
    - ← folds a row, or steps out to its parent.
    - Home / End jump to the first / last row.
    - ↩ edits the title.
    - ⌥↑ / ⌥↓ move the row's branch up or down among its siblings.
    - Esc returns the keys to the canvas.

### Keyboard

| Keys | Action |
| --- | --- |
| V N T A | Select, Node, Note, Area tools |
| P E L | Pen: draw, erase, lasso |
| Space (hold) | Pan |
| Wheel / swipe | Pan (⇧: sideways); ⌘ + wheel or pinch: zoom |
| ⌘Z / ⇧⌘Z | Undo / redo (two- and three-finger tap on iPad) |
| ⌘A, ⌘D, ⌘G | Select all, duplicate, wrap in area |
| ⌫ | Delete selection |
| ↩ | Edit the selected node's title or the selected edge's label |
| Arrow keys | Nudge notes, areas, ink and map roots (⇧ for 10px) |
| ⌥↑ / ⌥↓ | Move the selected branch up / down among its siblings |
| ⇧T | Line up the selected maps, or all of them |
| Esc | Cancel a drag; otherwise back to Select, then clear the selection |
| ⇧L | Lineage view of the selected node |
| ⇧Y | Switch between the graph and timeline views |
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
  - graph limits: nodes, levels and nodes per level for the initial graph,
    connections per expansion
  - sources: turn the DOI/PDF lookup on or off, and an optional, free
    [OpenAlex API key](https://openalex.org). DOI lookups work without the
    key; with it, works Crossref has no record of are also searched by title
    in OpenAlex.
  - photos: turn the Wikipedia lookup of photos of people and pictures of
    works on or off.

The initial graph is limited by default to **25 nodes**, **8 levels** and
**5 nodes per level** (a node's level is the number of connections between it
and the subject). The model is asked to favour depth over breadth: to follow
two or three important threads several steps out rather than list many
parallel nodes one step out. Whatever comes back is held to the limits: past
the fifth node at a level, the rest of that level (and whatever only they lead
to) is dropped. All three limits are adjustable: up to 60 nodes, 25 levels and
20 per level.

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

Photo lookups send a person's name to `en.wikipedia.org` and the matching
article's Wikidata ids to `www.wikidata.org`, at most one request every
300ms. The app sends a User-Agent naming the app. The images themselves
load from `upload.wikimedia.org` when a node is shown.

Follow-up questions go to the same AI provider as everything else, with the
node's context described above.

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
npm run deploy:ipad  # build, install over Wi-Fi, and verify on the iPad
```

Deployment requires Node.js 24+ and an iPad paired in Xcode on the same
network. If several iPads are paired, select one with
`npm run deploy:ipad -- --device "iPad name"`. Use `--dry-run` to check
signing and connectivity before installing, or `--ipa PATH` to use an
existing signed export. If Xcode loses the Wi-Fi connection during the
initial device check, the script retries, then tries `ios-deploy` with
`jq` on the same iPad. To retry the last export without rebuilding, run
`pnpm deploy:ipad --ipa src-tauri/gen/apple/build/arm64/Conspiracy.ipa` (or
`npm run deploy:ipad -- --ipa src-tauri/gen/apple/build/arm64/Conspiracy.ipa`).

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
- **Pencil input:** in the iPad app only the Pencil draws. Fingers pan and
  pinch, and a finger tap clears the selection. Selecting ink is the lasso's
  job (L): neither a still Pencil nor a still finger starts a selection any
  more.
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
  - On iPadOS, WebKit passes a trackpad pinch to the page in neither form
    (pinch-as-wheel is macOS only). The pencil plugin adds a
    `UIPinchGestureRecognizer` limited to indirect-pointer input
    (`TrackpadPinch.swift`). It hands each step to
    `window.__trackpadPinch`, which zooms the canvas. It also turns off the
    web view's own pinch, so a trackpad pinch can't zoom the whole page.
    Finger pinches are untouched.
- **`tauri-plugin-browser-view`** shows the in-app browser on iPad. It is a
  WKWebView over the browser modal and presents the share sheet. On macOS the
  browser is a child webview of the main window, which needs Tauri's
  `unstable` feature (`src-tauri/src/browser.rs`).
  - The page reports the rectangle of the modal's body in CSS pixels. On
    macOS WebKit can lay the page out below the title bar while a child
    webview is placed from the top of the window's content view, so the page
    also reports its height. The view is moved down by the difference between
    the main webview's height and the page's, which is nothing when the page
    fills the webview. On iPad the plugin allows for the inset the app's web
    view keeps at its top, read from its scroll view's content offset. Both are adapted from the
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
                         outline, minimap, layout, lineage view, timeline and
                         dates; ink/ is Hush's ink engine
src/ai/                  providers (Anthropic, OpenAI), prompts, schemas, actions
src/refs/                DOI / PDF lookup (Crossref, OpenAlex), the Source button, and
                         photos of people and pictures of works (Wikipedia, Wikidata)
src/ui/                  sidebar, settings modal, subgraph dialog, toolbar,
                         subject bar, Graph | Timeline switch, popovers,
                         in-app browser, tooltips
src/platform/            Tauri vs web: storage, files, HTTP, clipboard, Pencil, ⌘Z bridge
src-tauri/               Tauri 2 shell (src/browser.rs: in-app browser),
                         tauri-plugin-pencil, tauri-plugin-browser-view
.github/workflows/       Pages deployment (on main)
```
