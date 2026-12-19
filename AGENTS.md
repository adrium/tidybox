# TidyBox: notes for AI agents

TidyBox is an offline, local-only app: take a photo, mark items on it with
rectangles, store each item as a cropped image with name, tags and an optional
container (box, shelf, room…). Main target: Android (Capacitor app); it also
runs in desktop and phone browsers, including iOS Safari, and is served as is
by GitHub Pages from the repository root.

## Constraints (from the project owner)

- **Vanilla JS, ES modules, no build step, no dependencies** in the app. It
  must run by serving the project root with any static server (GitHub Pages
  included, i.e. under a sub-path like `/<repo>/`: keep all URLs relative).
- **Keep code overhead minimal.** Prefer the smallest change that does the job.
- **Mobile first, compact UI, no layout jumps** (e.g. focusing a field must
  not move things; nothing may shift under a finger between press and release).
- **Data stays on the device.** No network access.
- When asked to *suggest* or *not implement yet*, only propose. Items the owner
  wants for later go into a backlog list they keep themselves.

## Layout

    index.html                all screens
    css/app.css, css/rect-editor.css
    js/app.js                 routing, screens, actions
    js/rect-editor.js         rectangle drawing/editing on a photo; crop + preview
    js/label-input.js         tag field (chips + input) with suggestions
    js/container-picker.js    full-screen container chooser (order: see its header)
    js/dialog.js              modal choice dialog (showDialog)
    js/image.js               LazyImages: item images, cached by item id
    js/store/index.js         storage interface (documented there)
    js/store/idb-store.js     IndexedDB implementation
    icons/                    app icon: favicon, iPhone icon, Android icon sources
                              (see icons/README.txt)
    build/                    Capacitor setup only: package.json, capacitor.config.json
                              (webDir www = build/www/, filled by the workflow)
    .github/workflows/android.yml   builds the APK (must stay in .github/workflows)
    AGENTS.md                 this file

The app files must stay in the root (GitHub Pages). Capacitor can't pack the
root itself (it contains build/), so the workflow copies index.html, css/,
js/ and icons/ into build/www/ before `cap sync`. A new top-level app file or folder must
be added to that copy step.

## Must-follow conventions

- **Storage changes go through `js/store/`.** The UI only uses the interface in
  `store/index.js`. The app is released, so users have real data: schema
  changes must raise `DB_VERSION` in `idb-store.js` and migrate existing
  records in `onupgradeneeded` (keyed on `e.oldVersion`), never drop data.
- **Container counters** (`itemCount`) are updated in the same transaction as
  every add, move and delete. Keep it that way; never count on the fly.
- **Images are stored as raw bytes** (`{ id, bytes: ArrayBuffer, type }`), not
  Blobs, because of Safari bugs. Read the Blob first, *then* open the
  transaction (awaiting non-IndexedDB work inside a transaction auto-commits it).
- **Images:** cropped from the full-resolution photo, stored as JPEG q 0.8,
  longest side ≤ 800 px. No thumbnails: lists show the image cropped by CSS,
  loaded lazily (`LazyImages`, which keeps each item's object URL for the
  session: call `images.forget(id)` after `setImage`). The original photo is
  never stored. `getItem` returns no image; read it via `LazyImages.url(id)`.

## Data model (IndexedDB `tidybox`, version 3 = first release)

The first release starts at version 3 so databases from development versions
keep working; the table holding items is therefore still called `photos`.

- `photos` (items): `{ id, createdAt, name, labels: string[] (lowercase, sorted),
  hasImage, width, height, containerId|null, itemCount }`; indexes `labels`
  (multi-entry), `createdAt`, `containerId`.
- `images`: `{ id, bytes, type }`; no record for items without an image.
- There is no tags table: tags exist only on items; `allLabels()` counts them via the index.

Rules: an item has at most one container; no loops (checked on move).
Deleting an item that contains items is refused unless `contents: 'unpack'`
(contents lose their container reference) or `'delete'` (only if none of the
contents is a container). Bulk: `deleteItems` skips non-empty containers;
`moveItems(ids, null)` unpacks.

## Screens and routes (hash routing keeps the Android back button working)

- `#/` home (everything above the grid stays pinned while scrolling): search (names + tags), filters (row 1: All, Containers, Items,
  Orphaned = in no container and not a container itself, Untagged (not containers either); row 2: the tag order button cycling
  "▼ by count:", "▲ by name:", "▼ by name:", "▲ by count:" (bold, session only), then the tags),
  selection mode (Move…, Unpack, Delete; the top row then reads: number selected,
  search, All/None, Cancel; selected items stay visible whatever the search
  or filter until the selection ends). Each tile shows its tags at the
  bottom and at the top its container's name ("In: …", white like names),
  or its own name if it isn't in a container.
- Item of the day: slim banner above the grid, shown whatever the filter
  (hidden while selecting) once there are 12+ items that contain nothing.
  Pick: those items sorted by their (random UUID) id,
  index = local day number % count; computed only when home is drawn.
  × hides it for 4 hours, in memory only.
- Colours: --accent-primary (#0f766e, the icon's teal) and --accent-secondary
  (#fbbf24, the icon's amber label) in css/app.css; use them, not new blues.
  The rect editor takes both too (without them: black and blue): boxes are
  a white line with a thin teal halo, the selected one amber with a dark halo;
  the × takes --danger.
- `#/new` step 1: draw rectangles on the captured photo, with one finger
  (the corner trails it so the finger ends on the handle) or two (the handles
  under them; no pinch-zoom on the editor). Each box shows its number outside
  the top right corner. Rectangles are
  selected by tapping their edges (inside is click-through; dragging an edge
  does nothing), resized via corner handles that sit diagonally outside the
  corners (so the finger doesn't cover the area; dragging moves the corner by
  the pointer's movement), moved via ✥ below the middle of the bottom edge,
  removed via × above the middle of the top edge.
  Also used in "replace image" mode (one optional area, saves directly).
- `#/new/details` step 2: one card per rectangle (preview, name, container, tags);
  "All in …" sets every container. Save stores all.
- `#/item/<id>` item: name, image (replace), container, tags, contents (home grid tiles, each showing its own name), delete.

## UI behaviour worth knowing

- Adding items: cropping/encoding starts in the background when the details
  step opens (`cropInBackground`, one region at a time; results keyed by region
  id + geometry + photo, so only new or changed regions are redone). Save uses
  the ready results (`cropFor`) and falls back to cropping on the spot.
- Saving/moving/deleting locks the UI (`setBusy`) and wraps each step in
  `step()` with a 20 s limit that names the stuck step in the error.
- Tag field: comma, Enter or leaving the field adds the typed tag. Tags added
  on blur are applied after the current click completes (layout must not shift
  under the pointer). Chips use `pointerdown` + `preventDefault` so tapping
  them doesn't blur the input. Suggestions: tags added this session first (in
  memory), then most used; all tag fields refresh together (found via the
  `.tokenfield` selector, `field.refreshTags`).
  Chips never take the focus; if a text field is focused, a chip tap moves
  the focus to its own tag field, otherwise nothing is focused (the phone
  keyboard neither opens nor closes). On the item screen the tag input has a
  scroll-margin-bottom, so focusing it also reveals the suggestions and Save.
- Photo input: browsers get one input without `capture` (phones show a
  camera/library menu). In the Capacitor app (`window.Capacitor.isNativePlatform()`)
  that input only opens the library, so the app asks first and uses a second
  input with `capture` for the camera.
- `@capacitor/app` is installed only for the back button (web view history).
- Keep `viewport-fit=cover` out of the viewport meta tag. Without it,
  Capacitor's SystemBars pads the web view so nothing lies under the status
  or navigation bar; with it, the page is drawn edge-to-edge and sticky or
  fixed elements (top bar, dialogs) end up under the status bar, where they
  can't be tapped.
- The generated Android manifest gets a `<queries>` entry for
  `android.media.action.IMAGE_CAPTURE` (workflow step). Without it, Android 11+
  hides camera apps from the app and Capacitor's camera input falls back to the
  photo picker.
- `@capacitor/filesystem` empties the app's external Pictures folder, where
  Capacitor's WebView keeps every camera photo (`deleteCameraFiles` in
  js/app.js: at start and after a photo is saved or discarded).

## Testing

Serve the project root (`python3 -m http.server`) and drive it with a
headless browser (e.g. Playwright). Useful: seed data by importing
`./js/store/index.js` in the page; check layout at 360–390 px width.
Android build: run the GitHub workflow; locally only its steps up to
`npx cap sync android` (in `build/`, after copying the app into `build/www/`)
can be dry-run (Gradle needs the Android SDK).

Android package name: `io.github.adrium.tidybox` (`build/capacitor.config.json`;
changing it makes Android treat it as a different app). Signing: with the
repository secret ANDROID_KEYSTORE_BASE64 the workflow builds a release APK signed with that key
(`npx cap build android`; key file path, alias, passwords, APK and apksigner
are in `build/capacitor.config.json` under android.buildOptions); without them a debug APK
(new key per run, so updates may require reinstalling, which deletes app data).
