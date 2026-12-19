// App entry: hash routing + screens.
// Hash routes keep the Android back button working: Capacitor's WebView
// navigates back through history and closes the app at the first entry.
//
//   #/             home: all items; search, filters, selection (move / unpack / delete)
//   #/new          step 1: mark regions on a captured photo (new items), or choose
//                  the area for an item's new image (replace mode)
//   #/new/details  step 2: name, container and tags for each marked region
//   #/item/<id>    one item: name, tags, image, container, contents, delete

import { createStore, ContainmentError } from './store/index.js';
import { LazyImages } from './image.js';
import { RectEditor } from './rect-editor.js';
import { createLabelInput } from './label-input.js';
import { pickContainer } from './container-picker.js';
import { showDialog } from './dialog.js';

const JPEG_QUALITY = 0.8;
const MAX_IMAGE_SIZE = 800;     // longest side of stored images, px (cropped from the full-resolution photo)
const STEP_TIMEOUT = 20000;     // ms before a save step is reported as stuck
const DAILY_MIN_ITEMS = 12;     // item of the day only with at least this many items
const DAILY_SNOOZE = 4 * 3600e3; // × hides the item of the day this long (ms)

const $ = sel => document.querySelector(sel);
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

const store = await createStore();
const images = new LazyImages(id => store.getImage(id));
// Photo waiting on the crop screen: { file, mode: 'new' } or { file, mode: 'replace', itemId }
let pending = null;
// Home filter: null = all, one of SPECIAL, or a tag (string).
// Special filters use keys that can't be tags (tags never contain ':').
const SPECIAL = {
  ':containers': { label: 'Containers', test: it => it.itemCount > 0 },
  ':items': { label: 'Items', test: it => it.itemCount === 0 },
  ':orphaned': { label: 'Orphaned', test: it => !it.containerId && it.itemCount === 0 }, // loose items, not containers
  ':untagged': { label: 'Untagged', test: it => it.labels.length === 0 && it.itemCount === 0 }, // not containers
};
let filter = null;

// Home selection mode
let selecting = false;
const selected = new Set();   // item ids
let gridItems = [];           // all items, one tile each; filter and search only hide tiles
let shownItems = [];          // the visible ones among them

// Tag order on the home screen; the button steps through them. Kept for the
// session only. ▼ = large to small (most used first, Z–A), ▲ = the reverse.
const TAG_SORTS = [
  { label: '▼ by count:', by: 'count', dir: -1 }, // default
  { label: '▲ by name:', by: 'name', dir: 1 },
  { label: '▼ by name:', by: 'name', dir: -1 },
  { label: '▲ by count:', by: 'count', dir: 1 },
];
let tagSort = 0;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Default name for a new item, e.g. "16 Dec 2026, 22:18". */
function formatName(ts) {
  const d = new Date(ts);
  const p2 = n => String(n).padStart(2, '0');
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
const displayName = item => item.name || formatName(item.createdAt);
const itemHash = id => `#/item/${encodeURIComponent(id)}`;

let knownCache = null;
async function knownLabels() {
  knownCache ??= (await store.allLabels()).map(l => l.name);
  return knownCache;
}

/** Small image (lazy, cropped by CSS) or placeholder for an item. */
const thumbEl = (item, className) => images.element(item, className);

/** Reject with "Stuck at: …" if a step doesn't finish in time. */
function step(promise, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Stuck at: ${what}`)), STEP_TIMEOUT);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// While saving, the whole UI is locked: an overlay catches taps, and `inert`
// keeps the keyboard out of the screens underneath.
let saving = false;
function setBusy(text) {
  saving = !!text;
  $('#busy').hidden = !text;
  $('#busy-text').textContent = text || '';
  for (const v of document.querySelectorAll('.view')) v.inert = !!text;
  if (text) document.activeElement?.blur?.();
}

// ---------- routing ----------

function go(hash, { replace = false } = {}) {
  if (replace) location.replace(hash);
  else location.hash = hash;
}

async function route() {
  detailRows.forEach(d => d.tags.commit()); // leaving the details list keeps tags typed but not confirmed
  knownCache = null;
  const hash = location.hash || '#/';
  const [, path, arg] = hash.match(/^#\/([^/?]*)\/?([^?]*)/) || [];
  document.querySelectorAll('.view').forEach(v => (v.hidden = true));

  if (path === 'new') {
    if (!pending) return go('#/', { replace: true }); // e.g. after a reload
    return arg === 'details' && !isReplace() ? showDetails() : showCrop();
  }
  if (editor.blob && !saving) { editor.clear(); crops.clear(); deleteCameraFiles(); } // left the crop screens (e.g. Android back)
  pending = null;
  if (path) setSelecting(false); // selection lives on the home screen only
  if ((path === 'item' || path === 'photo') && arg) {
    const item = await store.getItem(decodeURIComponent(arg));
    if (!item) return go('#/', { replace: true });
    return showItem(item);
  }
  return showHome();
}

// ---------- home ----------

let homeNames = new Map(); // item id → display name, for the container line on tiles

async function showHome() {
  const [all, labels] = await Promise.all([store.listItems(), store.allLabels()]);
  homeNames = new Map(all.map(it => [it.id, displayName(it)]));
  images.keepOnly(new Set(homeNames.keys())); // release images of deleted items
  if (filter && !SPECIAL[filter] && !labels.some(l => l.name === filter)) filter = null;

  $('#filters').replaceChildren(
    ...(all.length ? [chipToggle('All', null), ...Object.entries(SPECIAL).map(([key, f]) => chipToggle(f.label, key))] : []),
  );
  $('#tag-filters').replaceChildren($('#btn-sort'), ...labels.map(l => chipToggle(l.name, l.name, l.count)));
  $('#tag-filters').hidden = !labels.length;
  sortTagChips();

  gridItems = all;
  renderDaily(all);
  $('#grid').replaceChildren(...gridItems.map(it => tile(it)));
  applySearch();
  $('#view-gallery').hidden = false;
}

// ---------- item of the day ----------

let dailyShowAfter = 0; // 0: shown; × sets it 4 hours ahead (not persisted, a restart shows it again)

// Days since 1970 by the local calendar: changes at the user's midnight.
function dayNumber(d = new Date()) {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
}

// Shown above the grid whatever the filter. Only plain items take part
// (not containers). They're walked through in a fixed shuffled order, one per
// day: ids are random UUIDs, so sorting by id is a fair shuffle.
function renderDaily(all) {
  const box = $('#daily');
  const pool = all.filter(it => !it.itemCount);
  box.hidden = pool.length < DAILY_MIN_ITEMS || Date.now() < dailyShowAfter;
  if (box.hidden) return;
  pool.sort((a, b) => a.id.localeCompare(b.id)); // ids are hex and hyphens only: same order everywhere
  const item = pool[dayNumber() % pool.length];
  box.replaceChildren(
    el('button', { type: 'button', className: 'daily-open', onclick: () => go(itemHash(item.id)) },
      thumbEl(item, 'mini-thumb'),
      el('span', { className: 'daily-text' },
        el('small', { textContent: 'Item of the day' }),
        el('span', { textContent: item.labels.join(' · ') || displayName(item) }))), // name if untagged
    el('button', { type: 'button', className: 'icon', ariaLabel: 'Hide for 4 hours', title: 'Hide for 4 hours', textContent: '×',
      onclick: () => { dailyShowAfter = Date.now() + DAILY_SNOOZE; box.hidden = true; } }));
}

// Filters and search only hide and show the tiles already on the grid: no
// database reads and no new images, so nothing reloads (or flickers).
function applySearch() {
  const q = $('#search').value.trim().toLowerCase();
  const special = SPECIAL[filter];
  for (const b of document.querySelectorAll('#filters .chip, #tag-filters .chip[data-f]')) {
    b.setAttribute('aria-pressed', String(b.dataset.f === (filter ?? '')));
  }
  const tiles = $('#grid').children;
  shownItems = gridItems.filter((it, i) => {
    const inFilter = !filter || (special ? special.test(it) : it.labels.includes(filter));
    const match = (inFilter && (!q || displayName(it).toLowerCase().includes(q) || it.labels.some(l => l.includes(q)))) ||
      (selecting && selected.has(it.id)); // selected items always stay visible
    tiles[i].hidden = !match;
    return match;
  });
  updateSelectionUi();
  $('#empty').hidden = shownItems.length > 0;
  $('#empty').textContent = gridItems.length
    ? 'Nothing matches.'
    : 'Nothing saved yet. Take a photo, then mark the items you want to keep.';
}

// One grid tile, on home and in an item's contents. ownName: always show the
// item's own name on top (contents: they're all in the container on screen).
function tile(item, ownName = false) {
  const name = displayName(item);
  const li = el('li', { title: name, onclick: () => (selecting && !ownName ? toggleSelected(item.id, li) : go(itemHash(item.id))) });
  li.dataset.id = item.id;
  li.classList.toggle('selected', !ownName && selected.has(item.id));
  // top line: the container's name if the item is inside one, otherwise its own name
  // (tiles without image already show the name in the middle)
  if (item.containerId && !ownName) {
    li.append(el('div', { className: 'tile-top in-container', textContent: homeNames.get(item.containerId) ?? '' }));
  } else if (item.hasImage) {
    li.append(el('div', { className: 'tile-top', textContent: name }));
  }
  if (item.hasImage) {
    li.append(thumbEl(item, 'tile-img'));
    if (item.labels.length) li.append(el('div', { className: 'tags', textContent: item.labels.join(' · ') }));
  } else {
    li.classList.add('no-image');
    li.append(el('span', { className: 'ph-icon', textContent: '📦' }), el('span', { className: 'ph-name', textContent: name }));
    if (item.labels.length) li.append(el('div', { className: 'tags', textContent: item.labels.join(' · ') }));
  }
  if (item.itemCount) {
    li.classList.add('has-badge');
    li.append(el('span', { className: 'count-badge', title: `${item.itemCount} inside`, textContent: item.itemCount }));
  }
  return li;
}

$('#btn-sort').onclick = () => {
  tagSort = (tagSort + 1) % TAG_SORTS.length;
  sortTagChips(); // reorders the chips only; the grid stays as it is
};

$('#search').oninput = applySearch;

// Reorders the tag chips in place; equal counts stay A–Z.
function sortTagChips() {
  const { label, by, dir } = TAG_SORTS[tagSort];
  const chips = [...$('#tag-filters').querySelectorAll('.chip[data-f]')];
  const name = (a, b) => a.dataset.f.localeCompare(b.dataset.f);
  const count = (a, b) => (+(a.dataset.n || 0) - +(b.dataset.n || 0)) * dir || name(a, b);
  chips.sort(by === 'name' ? (a, b) => name(a, b) * dir : count);
  $('#tag-filters').append(...chips);
  $('#btn-sort').textContent = label;
}

function chipToggle(text, value, count) {
  const b = el('button', { className: 'chip', type: 'button', textContent: text });
  if (count) b.append(el('span', { className: 'n', textContent: count }));
  if (count) b.dataset.n = count;
  if (value === null || SPECIAL[value]) b.classList.add('special');
  b.dataset.f = value ?? '';
  b.setAttribute('aria-pressed', String(filter === value));
  b.onclick = () => { filter = value; applySearch(); };
  return b;
}

// ---------- selection (home) ----------

function setSelecting(on) {
  selecting = on;
  selected.clear();
  // same top row: the title shows the count, Select gives way to All/None and Cancel
  $('#btn-select').hidden = on;
  $('#select-all').hidden = !on;
  $('#select-cancel').hidden = !on;
  if (!on) $('#home-title').textContent = 'TidyBox';
  $('#select-actions').hidden = !on;
  $('#view-gallery .fabs').hidden = on;
  $('#view-gallery').classList.toggle('selecting', on);
  document.querySelectorAll('#grid li.selected').forEach(li => li.classList.remove('selected'));
  updateSelectionUi();
}

function toggleSelected(id, li) {
  if (selected.has(id)) selected.delete(id); else selected.add(id);
  li.classList.toggle('selected', selected.has(id));
  updateSelectionUi();
}

function selectedItems() {
  return shownItems.filter(it => selected.has(it.id));
}

function updateSelectionUi() {
  if (!selecting) return;
  // forget ids of items that no longer exist (selected ones always stay on screen)
  for (const id of selected) if (!shownItems.some(it => it.id === id)) selected.delete(id);
  const sel = selectedItems();
  $('#home-title').textContent = sel.length; // just the number: leaves room for the search bar
  $('#select-all').textContent = sel.length && sel.length === shownItems.length ? 'None' : 'All';
  $('#sel-move').disabled = !sel.length;
  $('#sel-unpack').disabled = !sel.some(it => it.containerId);
  $('#sel-delete').disabled = !sel.some(it => it.itemCount === 0);
}

$('#btn-select').onclick = () => setSelecting(true);
$('#select-cancel').onclick = () => { setSelecting(false); showHome(); }; // re-apply search and filters
$('#select-all').onclick = () => {
  const all = selected.size !== shownItems.length;
  selected.clear();
  if (all) shownItems.forEach(it => selected.add(it.id));
  document.querySelectorAll('#grid li').forEach(li => li.classList.toggle('selected', selected.has(li.dataset.id)));
  updateSelectionUi();
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

$('#sel-move').onclick = async () => {
  const ids = selectedItems().map(it => it.id);
  const result = await pickContainer({ store, excludeIds: ids, displayName, imageEl: thumbEl, allowNone: false });
  if (!result) return; // cancelled
  await selectionAction('Moving…', async () => {
    await store.moveItems(ids, result.id);
    return `Moved ${plural(ids.length, 'item')}`;
  });
};

$('#sel-unpack').onclick = async () => {
  const ids = selectedItems().filter(it => it.containerId).map(it => it.id);
  await selectionAction('Unpacking…', async () => {
    await store.moveItems(ids, null);
    return `Unpacked ${plural(ids.length, 'item')}`;
  });
};

$('#sel-delete').onclick = async () => {
  const sel = selectedItems();
  const deletable = sel.filter(it => it.itemCount === 0).length;
  const kept = sel.length - deletable;
  const choice = await showDialog({
    title: `Delete ${plural(deletable, 'item')}?`,
    message: kept ? `${plural(kept, 'container')} with contents will be kept.` : '',
    actions: [{ label: 'Delete', value: 'delete', danger: true }],
  });
  if (choice !== 'delete') return;
  await selectionAction('Deleting…', async () => {
    const r = await store.deleteItems(sel.map(it => it.id));
    return `Deleted ${plural(r.deleted, 'item')}${r.kept ? `, kept ${plural(r.kept, 'container')}` : ''}`;
  });
};

async function selectionAction(busyText, run) {
  setBusy(busyText);
  try {
    const message = await step(run(), 'storing in the database');
    setBusy(null);
    toast(message);
    setSelecting(false);
  } catch (err) {
    setBusy(null);
    toast(err instanceof ContainmentError ? err.message : `Could not do that. ${err.message}`);
  }
  showHome();
}

// ---------- capture ----------
// Hidden file inputs serve "new photo" (home) and "replace image" (item).
// In browsers, #in-photo (no `capture`) makes phones offer camera *and* photo
// library. Inside the Capacitor Android app that input opens only the library,
// so there the 📷 button asks first and uses #in-camera (with `capture`) for photos.

let captureFor = null; // null = new items, otherwise the item id whose image is replaced

const IN_APP = !!window.Capacitor?.isNativePlatform?.(); // set by Capacitor's bridge in the app

// In the app, every photo taken with the camera input is saved by Capacitor's
// WebView into the app's external Pictures folder (Android/data/<app id>/files/
// Pictures) and never deleted; cancelled shots leave empty files. Only the crops
// are kept, so the folder is emptied at start and once a photo is saved or
// discarded. Browsers have no such folder: there this does nothing.
function deleteCameraFiles() {
  window.Capacitor?.Plugins?.Filesystem?.rmdir({ path: 'Pictures', directory: 'EXTERNAL', recursive: true })
    .catch(() => {}); // no folder yet: nothing to delete
}

async function capture(itemId = null) {
  captureFor = itemId;
  if (!IN_APP) return $('#in-photo').click();
  const source = await showDialog({
    title: 'Add photo',
    actions: [{ label: '📷 Take photo', value: 'camera' }, { label: '🖼 Choose from library', value: 'library' }],
  });
  if (source) $(source === 'camera' ? '#in-camera' : '#in-photo').click();
}
for (const input of ['#in-photo', '#in-camera']) {
  $(input).onchange = e => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow choosing the same file again
    if (!file) return;
    pending = captureFor ? { file, mode: 'replace', itemId: captureFor } : { file, mode: 'new' };
    go('#/new');
  };
}
$('#btn-photo').onclick = () => capture();

// ---------- crop screen (step 1: draw rectangles) ----------
// New items take two steps: draw rectangles here, then "Next" opens the
// details list (#/new/details) for name, container and tags of each region.
// Replace mode (an item's new image) has one optional area and saves directly.

const editor = new RectEditor($('#crop-stage'));
const isReplace = () => pending?.mode === 'replace';
let lastContainerId = null;   // new regions start in the last chosen container (this session)

async function loadPending() {
  if (editor.blob === pending.file) return true;
  crops.clear(); // results belong to the previous photo
  try {
    await editor.load(pending.file);
    return true;
  } catch (err) {
    console.error(err);
    toast('Could not open this image');
    pending = null;
    history.back();
    return false;
  }
}

async function showCrop() {
  $('#crop-title').textContent = isReplace() ? 'Choose image area' : 'Mark items';
  $('#view-crop').hidden = false;
  if (await loadPending()) updateCropUi();
}

function updateCropUi() {
  const n = editor.rects.length;
  const save = $('#crop-save');
  if (isReplace()) {
    save.disabled = false;
    save.textContent = n ? 'Use area' : 'Use whole photo';
    $('#crop-hint').textContent = n
      ? 'Drag corners to resize, ✥ below to move. × to use the whole photo.'
      : 'Optional: drag across the photo, or put two fingers on opposite corners, to use a part.';
    return;
  }
  save.disabled = n === 0;
  save.textContent = n ? `Next (${n})` : 'Next';
  $('#crop-hint').textContent = n
    ? 'Drag or use two fingers to add more. Tap an edge to select, drag corners to resize.'
    : 'Drag across the photo, or put two fingers on opposite corners, to mark an item.';
}

editor.onChange = rects => {
  if (isReplace() && rects.length > 1) return editor.remove(rects[0].id); // one area only
  updateCropUi();
};

// handles keep their on-screen size while the page is pinch-zoomed
const updateZoom = () => editor.setZoom(window.visualViewport?.scale ?? 1);
window.visualViewport?.addEventListener('resize', updateZoom);

$('#crop-back').onclick = () => {
  if (!isReplace() && editor.rects.length && !confirm('Discard this photo and its marked items?')) return;
  history.back();
};

const cropOptions = { quality: JPEG_QUALITY, maxSize: MAX_IMAGE_SIZE };

// Background cropping: once the regions are drawn (from "Next" on), each one
// is cut out, scaled and encoded while the user describes the items, so Save
// mostly just stores the results. Regions are done one after another with a
// short pause in between, so typing stays responsive.
const crops = new Map();          // region id → { key, source, promise }
let cropQueue = Promise.resolve();
const cropKey = r => `${r.x},${r.y},${r.w},${r.h}`;

function cropInBackground() {
  for (const r of editor.rects) {
    const key = cropKey(r), source = editor.blob;
    const c = crops.get(r.id);
    if (c?.key === key && c.source === source) continue; // already done or queued
    const geom = { x: r.x, y: r.y, w: r.w, h: r.h };     // the region as it is now
    const promise = cropQueue
      .then(() => new Promise(resolve => setTimeout(resolve, 50)))
      .then(() => {
        if (editor.blob !== source) throw new Error('Photo changed');
        return editor.crop(geom, cropOptions);
      });
    promise.catch(() => {}); // a failed background crop is redone on Save
    cropQueue = promise.catch(() => {});
    crops.set(r.id, { key, source, promise });
  }
}

/** The finished (or still running) background crop of a region, or a fresh crop. */
function cropFor(r) {
  const c = crops.get(r.id);
  const fresh = () => editor.crop(r, cropOptions);
  return c?.key === cropKey(r) && c.source === editor.blob ? c.promise.catch(fresh) : fresh();
}

$('#crop-save').onclick = async () => {
  if (!isReplace()) return go('#/new/details');
  const startHash = location.hash;
  setBusy('Saving image…');
  try {
    const { width, height } = editor.size;
    const r = editor.rects[0] ?? { x: 0, y: 0, w: width, h: height };
    const image = await step(editor.crop(r, cropOptions), 'creating the image');
    await step(store.setImage(pending.itemId, image), 'storing in the database');
    images.forget(pending.itemId); // the old image is cached
  } catch (err) {
    console.error(err);
    setBusy(null);
    return toast(`Could not save. ${err.message}`);
  }
  finishCrop('Image saved', startHash, 1);
};

/** After saving: leave the crop screens (`depth` history entries) unless the user already left. */
function finishCrop(message, startHash, depth) {
  setBusy(null);
  editor.clear();
  crops.clear();
  pending = null;
  deleteCameraFiles();
  toast(message);
  if (location.hash === startHash) history.go(-depth);
  else route();
}

// ---------- details (step 2: name, container, tags per region) ----------

const containerNames = new Map(); // id → display name
async function containerName(id) {
  if (!id) return null;
  if (!containerNames.has(id)) {
    const it = await store.getItem(id);
    containerNames.set(id, it ? displayName(it) : null);
  }
  return containerNames.get(id);
}

async function renderContainerButton(btn, id, prefix = 'In:') {
  const name = await containerName(id);
  btn.replaceChildren(
    el('span', { className: 'muted', textContent: `${prefix} ` }),
    el('strong', { textContent: name ?? 'no container' }),
    el('span', { className: 'chev', textContent: ' ›' }),
  );
}

let detailRows = []; // { rect, tags (label input), containerBtn }

async function showDetails() {
  if (!(await loadPending())) return;
  const rects = editor.rects;
  if (!rects.length) return go('#/new', { replace: true });
  cropInBackground(); // only regions that are new or changed since the last time
  const defaultName = formatName(Date.now());

  detailRows = rects.map((r, i) => {
    r.containerId ??= lastContainerId;
    r.labels ??= [];
    const containerBtn = el('button', { type: 'button', className: 'container-btn', onclick: () => chooseContainer([r]) });
    const tagsRoot = el('div', { className: 'details-tags' });
    const tags = createLabelInput(tagsRoot, {
      getLabels: () => r.labels,
      setLabels: labels => { r.labels = labels; },
      knownLabels,
    });
    const row = el('li', { className: 'details-row' },
      el('div', { className: 'details-head' },
        el('div', { className: 'details-preview' }, editor.preview(r), el('span', { className: 'details-num', textContent: i + 1 })),
        el('div', { className: 'details-fields' },
          el('input', {
            type: 'text', className: 'details-name', value: r.name ?? '', placeholder: defaultName,
            ariaLabel: `Name of item ${i + 1}`, enterKeyHint: 'next', autocomplete: 'off',
            oninput: e => { r.name = e.target.value; },
          }),
          containerBtn)),
      tagsRoot);
    tags.refresh();
    return { rect: r, tags, containerBtn, row };
  });
  $('#details-list').replaceChildren(...detailRows.map(d => d.row));
  $('#details-all').hidden = rects.length < 2;
  $('#details-save').textContent = `Save ${rects.length}`;
  renderContainers();
  $('#view-details').hidden = false;
}

function renderContainers() {
  for (const d of detailRows) renderContainerButton(d.containerBtn, d.rect.containerId);
  const ids = new Set(detailRows.map(d => d.rect.containerId ?? null));
  const allBtn = $('#details-all-container');
  if (ids.size === 1) renderContainerButton(allBtn, [...ids][0], 'All in:');
  else allBtn.replaceChildren(el('span', { className: 'muted', textContent: 'All in: ' }), el('strong', { textContent: 'various' }), el('span', { className: 'chev', textContent: ' ›' }));
}

async function chooseContainer(rects) {
  const ids = new Set(rects.map(r => r.containerId ?? null));
  const result = await pickContainer({ store, currentId: ids.size === 1 ? [...ids][0] : undefined, displayName, imageEl: thumbEl });
  if (result === undefined) return;
  for (const r of rects) r.containerId = result?.id ?? null;
  lastContainerId = result?.id ?? null;
  if (result?.created) knownCache = null;
  renderContainers();
}

$('#details-all-container').onclick = () => chooseContainer(editor.rects);
$('#details-back').onclick = () => history.back(); // to the drawing step; everything entered is kept

$('#details-save').onclick = async () => {
  detailRows.forEach(d => d.tags.commit()); // keep tags typed but not confirmed
  const rects = editor.rects;
  const untagged = rects.filter(r => !r.labels.length).length;
  if (untagged && !confirm(`${untagged} item${untagged > 1 ? 's have' : ' has'} no tags. Save anyway?`)) return;

  const startHash = location.hash;
  try {
    const defaultName = formatName(Date.now());
    const items = [];
    for (const [i, r] of rects.entries()) {
      setBusy(`Saving ${i + 1} of ${rects.length}…`);
      const image = await step(cropFor(r), `creating image ${i + 1}`);
      items.push({ ...image, name: r.name?.trim() || defaultName, labels: r.labels, containerId: r.containerId ?? null });
    }
    setBusy('Storing…');
    await step(store.addItems(items), 'storing in the database'); // the original photo is not stored
  } catch (err) {
    console.error(err);
    setBusy(null);
    return toast(`Could not save. ${err.message}`);
  }
  finishCrop(`Saved ${plural(rects.length, 'item')}`, startHash, 2);
};

// ---------- item screen ----------
// Name and tags are saved with the Save button. Actions (change container,
// replace image, delete) apply immediately.

let current = null;
const itemInput = createLabelInput($('#photo-labels'), {
  getLabels: () => current?.labels ?? [],
  setLabels: labels => { current.labels = labels; },
  knownLabels,
});

async function showItem(item) {
  current = item;
  $('#photo-name').value = displayName(item);

  // image or placeholder
  const img = $('#photo-img');
  img.hidden = !item.hasImage;
  img.removeAttribute('src');
  if (item.hasImage) images.url(item.id).then(u => { if (current === item && u) img.src = u; }); // instant if shown before
  $('#photo-noimg').hidden = item.hasImage;
  $('#img-actions-label').textContent = item.hasImage ? 'Replace image' : 'Add image';

  itemInput.clearInput();
  itemInput.refresh();

  // container
  const container = item.containerId ? await store.getItem(item.containerId) : null;
  if (current !== item) return;
  const link = $('#container-link');
  link.replaceChildren(...(container
    ? [thumbEl(container, 'mini-thumb'), el('span', { textContent: displayName(container) }), el('span', { className: 'chev', textContent: '›' })]
    : [el('span', { className: 'muted', textContent: 'Not in a container' })]));
  link.disabled = !container;
  link.onclick = () => container && go(itemHash(container.id));
  $('#container-change').textContent = container ? 'Change' : 'Choose';

  // contents
  const contents = item.itemCount ? await store.listItems({ containerId: item.id }) : [];
  if (current !== item) return;
  $('#contents').hidden = !contents.length;
  $('#contents-title').textContent = `Contains ${contents.length} item${contents.length === 1 ? '' : 's'}`;
  $('#contents-list').replaceChildren(...contents.map(c => tile(c, true))); // same tiles as on home

  $('#view-photo').hidden = false;
}

async function reloadItem() {
  const fresh = await store.getItem(current.id);
  // keep unsaved edits of name and tags
  showItem({ ...fresh, name: $('#photo-name').value, labels: current.labels });
}

$('#container-change').onclick = async () => {
  const item = current;
  const result = await pickContainer({ store, currentId: item.containerId ?? null, excludeIds: [item.id], displayName, imageEl: thumbEl });
  if (result === undefined) return;
  setBusy('Moving…');
  try {
    await step(store.updateItem(item.id, { containerId: result?.id ?? null }), 'storing in the database');
    toast(result ? 'Moved' : 'Taken out of its container');
    if (current === item) reloadItem();
  } catch (err) {
    toast(err instanceof ContainmentError ? err.message : `Could not move. ${err.message}`);
  } finally {
    setBusy(null);
  }
};

$('#img-photo').onclick = () => capture(current.id);

$('#photo-back').onclick = () => (history.length > 1 ? history.back() : go('#/', { replace: true }));

$('#photo-save').onclick = async () => {
  itemInput.commit();
  const startHash = location.hash;
  setBusy('Saving…');
  try {
    const name = $('#photo-name').value.trim() || formatName(current.createdAt);
    await step(store.updateItem(current.id, { name, labels: current.labels }), 'storing in the database');
    setBusy(null);
    toast('Saved');
    if (location.hash === startHash) history.back();
  } catch (err) {
    setBusy(null);
    toast(`Could not save. ${err.message}`);
  }
};

$('#photo-name').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };

$('#photo-delete').onclick = async () => {
  if (!current) return;
  const item = current;
  const title = `Delete “${displayName(item)}”?`;
  let contents;
  if (item.itemCount > 0) {
    // A container: its contents are either unpacked or deleted along with it.
    const children = await store.listItems({ containerId: item.id });
    const nested = children.filter(c => c.itemCount > 0).length;
    contents = await showDialog({
      title,
      message: `It contains ${plural(children.length, 'item')}.`,
      actions: [
        { label: 'Unpack items', value: 'unpack', note: 'Delete only the container; its items stay, without container' },
        nested
          ? { label: 'Delete items too', value: 'delete', danger: true, disabled: true,
              note: `Not possible: ${plural(nested, 'item')} inside ${nested === 1 ? 'is a container' : 'are containers'}` }
          : { label: 'Delete items too', value: 'delete', danger: true, note: `Deletes ${plural(children.length + 1, 'item')} in total` },
      ],
    });
    if (!contents) return;
  } else {
    const choice = await showDialog({ title, actions: [{ label: 'Delete', value: 'delete', danger: true }] });
    if (!choice) return;
  }
  const startHash = location.hash;
  setBusy('Deleting…');
  try {
    await step(store.deleteItem(item.id, { contents }), 'deleting from the database');
    setBusy(null);
    toast('Deleted');
    if (location.hash === startHash) history.back();
  } catch (err) {
    setBusy(null);
    toast(err instanceof ContainmentError ? `Can’t delete: ${err.message}` : `Could not delete. ${err.message}`);
  }
};

// ---------- misc ----------

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2800);
}

if (!store.persisted) console.info('Storage is not marked persistent; the browser may evict data under pressure.');

window.addEventListener('hashchange', route);
deleteCameraFiles(); // leftovers from an earlier run
route();
