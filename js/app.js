// App entry: hash routing + screens.
// Hash routes keep the Android back button working: Capacitor's WebView
// navigates back through history and closes the app at the first entry.
//
//   #/             home: all items; search, 'contains items' filter, tag filter
//   #/new          mark regions on a captured photo (new items), or choose the
//                  area for an item's new image (replace mode)
//   #/item/<id>    one item: name, tags, image, container, contents, delete

import { createStore, ContainmentError } from './store/index.js';
import { UrlPool, LazyImages } from './image.js';
import { RectEditor } from './rect-editor.js';
import { createLabelInput } from './label-input.js';
import { pickContainer } from './container-picker.js';

const JPEG_QUALITY = 0.8;
const MAX_IMAGE_SIZE = 800;     // longest side of stored images, px (cropped from the full-resolution photo)
const STEP_TIMEOUT = 20000;     // ms before a save step is reported as stuck

// iOS can't offer the photo library from a camera input, so it gets an extra
// "choose" button. iPadOS reports itself as a Mac, hence the touch check.
const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

const $ = sel => document.querySelector(sel);
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

const store = await createStore();
const urls = new UrlPool();
const images = new LazyImages(id => store.getImage(id), urls);
// Photo waiting on the crop screen: { file, mode: 'new' } or { file, mode: 'replace', itemId }
let pending = null;
// Home filter: null = all, CONTAINERS = items holding something, otherwise a tag.
const CONTAINERS = Symbol('containers');
let filter = null;

// Tag order on the home screen: 'count' (most used first) or 'alpha'. Remembered per device.
let tagSort = 'count';
try { tagSort = localStorage.getItem('tidybox.tagSort') === 'alpha' ? 'alpha' : 'count'; } catch { /* storage unavailable */ }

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
  for (const v of document.querySelectorAll('.view, #tagbar')) v.inert = !!text;
  if (text) document.activeElement?.blur?.();
}

// ---------- routing ----------

function go(hash, { replace = false } = {}) {
  if (replace) location.replace(hash);
  else location.hash = hash;
}

async function route() {
  urls.clear();
  knownCache = null;
  const hash = location.hash || '#/';
  const [, path, arg] = hash.match(/^#\/([^/?]*)\/?([^?]*)/) || [];
  document.querySelectorAll('.view').forEach(v => (v.hidden = true));
  showTagbar(false);

  if (path === 'new') {
    if (!pending) return go('#/', { replace: true }); // e.g. after a reload
    return showCrop();
  }
  if (editor.blob && !saving) editor.clear(); // left the crop screen (e.g. Android back)
  pending = null;
  if ((path === 'item' || path === 'photo') && arg) {
    const item = await store.getItem(decodeURIComponent(arg));
    if (!item) return go('#/', { replace: true });
    return showItem(item);
  }
  return showHome();
}

// ---------- home ----------

async function showHome() {
  const [items, labels] = await Promise.all([
    store.listItems({ label: typeof filter === 'string' ? filter : undefined }),
    store.allLabels(),
  ]);
  if (typeof filter === 'string' && !labels.some(l => l.name === filter)) filter = null;
  if (tagSort === 'alpha') labels.sort((a, b) => a.name.localeCompare(b.name));
  $('#btn-sort').textContent = tagSort === 'alpha' ? 'A–Z' : 'By count';
  $('#btn-sort').hidden = labels.length < 2;

  $('#filters').replaceChildren(
    ...(items.length || filter ? [chipToggle('All', null), chipToggle('Contains items', CONTAINERS)] : []),
    ...labels.map(l => chipToggle(l.name, l.name, l.count)),
  );

  const q = $('#search').value.trim().toLowerCase();
  const shown = items.filter(it =>
    (filter !== CONTAINERS || it.itemCount > 0) &&
    (!q || displayName(it).toLowerCase().includes(q) || it.labels.some(l => l.includes(q))));

  $('#grid').replaceChildren(...shown.map(tile));
  $('#empty').hidden = shown.length > 0;
  $('#empty').textContent = items.length || filter || q
    ? 'Nothing matches.'
    : 'Nothing saved yet. Take a photo, then mark the items you want to keep.';
  $('#view-gallery').hidden = false;
}

function tile(item) {
  const name = displayName(item);
  const li = el('li', { title: name, onclick: () => go(itemHash(item.id)) });
  if (item.hasImage) {
    li.append(thumbEl(item, 'tile-img'));
    if (item.labels.length) li.append(el('div', { className: 'tags', textContent: item.labels.join(' · ') }));
  } else {
    li.classList.add('no-image');
    li.append(el('span', { className: 'ph-icon', textContent: '📦' }), el('span', { className: 'ph-name', textContent: name }));
    if (item.labels.length) li.append(el('div', { className: 'tags', textContent: item.labels.join(' · ') }));
  }
  if (item.itemCount) li.append(el('span', { className: 'count-badge', title: `${item.itemCount} inside`, textContent: item.itemCount }));
  return li;
}

$('#btn-sort').onclick = () => {
  tagSort = tagSort === 'alpha' ? 'count' : 'alpha';
  try { localStorage.setItem('tidybox.tagSort', tagSort); } catch { /* ignore */ }
  showHome();
};

$('#search').oninput = () => showHome();

function chipToggle(text, value, count) {
  const b = el('button', { className: 'chip', type: 'button', textContent: text });
  if (count) b.append(el('span', { className: 'n', textContent: count }));
  if (value === CONTAINERS || value === null) b.classList.add('special');
  b.setAttribute('aria-pressed', String(filter === value));
  b.onclick = () => { filter = value; showHome(); };
  return b;
}

// ---------- capture ----------
// Hidden file inputs serve "new photo" (home) and "replace image" (item).
// #in-camera opens the camera on phones (a file picker on desktop);
// #in-pick (iOS only) offers the photo library.

let captureFor = null; // null = new items, otherwise the item id whose image is replaced

function capture(itemId = null, source = 'camera') {
  captureFor = itemId;
  $(source === 'pick' ? '#in-pick' : '#in-camera').click();
}
for (const input of ['#in-camera', '#in-pick']) {
  $(input).onchange = e => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow choosing the same file again
    if (!file) return;
    pending = captureFor ? { file, mode: 'replace', itemId: captureFor } : { file, mode: 'new' };
    go('#/new');
  };
}
$('#btn-camera').onclick = () => capture();
$('#btn-pick').onclick = () => capture(null, 'pick');
$('#btn-pick').hidden = !IS_IOS;

// ---------- crop screen ----------

const editor = new RectEditor($('#crop-stage'));
const isReplace = () => pending?.mode === 'replace';
let lastContainerId = null;            // new regions start in the last chosen container (this session)
const containerNames = new Map();      // id → display name, for the tag bar

async function containerName(id) {
  if (!id) return null;
  if (!containerNames.has(id)) {
    const it = await store.getItem(id);
    containerNames.set(id, it ? displayName(it) : null);
  }
  return containerNames.get(id);
}

async function showCrop() {
  $('#crop-title').textContent = isReplace() ? 'Choose image area' : 'Mark items';
  $('#view-crop').hidden = false;
  if (editor.blob !== pending.file) {
    try {
      await editor.load(pending.file);
    } catch (err) {
      console.error(err);
      toast('Could not open this image');
      pending = null;
      return history.back();
    }
  }
  updateCropUi();
  if (editor.selected && !isReplace()) showTagbar(true);
}

function updateCropUi() {
  const n = editor.rects.length;
  const save = $('#crop-save');
  if (isReplace()) {
    save.disabled = false;
    save.textContent = n ? 'Use area' : 'Use whole photo';
    $('#crop-hint').textContent = n
      ? 'Drag corners to resize, the centre to move. × to use the whole photo.'
      : 'Optional: drag across the photo to use only a part of it.';
    return;
  }
  save.disabled = n === 0;
  save.textContent = n ? `Save ${n}` : 'Save';
  $('#crop-hint').textContent = n
    ? 'Tap a region’s edge to select it. Drag corners to resize, the centre to move.'
    : 'Drag across the photo to mark an item.';
  const sel = editor.selected;
  if (sel) {
    $('#tagbar-title').textContent = `Item ${editor.rects.indexOf(sel) + 1} of ${n}`;
    renderContainerButton(sel);
  }
}

async function renderContainerButton(rect) {
  const btn = $('#tagbar-container');
  const name = await containerName(rect.containerId);
  if (editor.selected !== rect) return; // selection moved on meanwhile
  btn.replaceChildren(
    el('span', { className: 'muted', textContent: 'In ' }),
    el('strong', { textContent: name ?? 'no container' }),
    el('span', { className: 'chev', textContent: ' ›' }),
  );
}

$('#tagbar-container').onclick = async () => {
  const rect = editor.selected;
  if (!rect) return;
  tagInput.commit();
  const result = await pickContainer({ store, currentId: rect.containerId ?? null, displayName, imageEl: thumbEl });
  if (result === undefined) return;
  rect.containerId = result?.id ?? null;
  lastContainerId = rect.containerId;
  if (result?.created) knownCache = null;
  containerNames.delete(rect.containerId);
  if (editor.selected === rect) renderContainerButton(rect);
};

// The region the tag bar is editing. Kept separately from editor.selectedId so
// text typed but not confirmed can still be added to the previous region when
// the selection changes.
let tagTarget = null;
const tagInput = createLabelInput($('#tagbar-input'), {
  getLabels: () => editor.rects.find(r => r.id === tagTarget)?.labels ?? [],
  setLabels: labels => tagTarget && editor.setLabels(tagTarget, labels),
  knownLabels: async () => {
    // tags used on other regions of this photo first, then everything stored
    const here = editor.rects.flatMap(r => r.labels);
    return [...new Set([...here, ...(await knownLabels())])];
  },
});

editor.onSelect = (rect, { pointerType, created } = {}) => {
  if (isReplace()) return updateCropUi();
  tagInput.commit(); // typed text goes to the region it was typed for
  tagInput.clearInput();
  tagTarget = rect?.id ?? null;
  if (rect && created) rect.containerId = lastContainerId;
  showTagbar(!!rect);
  updateCropUi();
  if (rect) {
    tagInput.refresh();
    // On touch, opening the keyboard would cover the photo; let the user tap the field.
    if (pointerType === 'mouse') tagInput.focus();
  }
};
editor.onChange = rects => {
  if (isReplace() && rects.length > 1) return editor.remove(rects[0].id); // one area only
  updateCropUi();
};

$('#tagbar-done').onclick = () => {
  tagInput.input.blur();
  editor.select(null);
};

$('#crop-back').onclick = () => {
  if (!isReplace() && editor.rects.length && !confirm('Discard this photo and its marked items?')) return;
  history.back();
};

const cropOptions = { quality: JPEG_QUALITY, maxSize: MAX_IMAGE_SIZE };

$('#crop-save').onclick = async () => {
  const startHash = location.hash;
  let message;
  if (isReplace()) {
    setBusy('Saving image…');
    try {
      const { width, height } = editor.size;
      const r = editor.rects[0] ?? { x: 0, y: 0, w: width, h: height };
      const image = await step(editor.crop(r, cropOptions), 'creating the image');
      await step(store.setImage(pending.itemId, image), 'storing in the database');
      message = 'Image saved';
    } catch (err) {
      console.error(err);
      setBusy(null);
      return toast(`Could not save. ${err.message}`);
    }
  } else {
    tagInput.commit(); // keep a tag typed but not confirmed
    const rects = editor.rects;
    const untagged = rects.filter(r => !r.labels.length).length;
    if (untagged && !confirm(`${untagged} item${untagged > 1 ? 's have' : ' has'} no tags. Save anyway?`)) return;

    try {
      const name = formatName(Date.now());
      const items = [];
      for (const [i, r] of rects.entries()) {
        setBusy(`Saving ${i + 1} of ${rects.length}…`);
        const image = await step(editor.crop(r, cropOptions), `creating image ${i + 1}`);
        items.push({ ...image, name, labels: r.labels, containerId: r.containerId ?? null });
      }
      setBusy('Storing…');
      await step(store.addItems(items), 'storing in the database'); // the original photo is not stored
      message = `Saved ${items.length} item${items.length > 1 ? 's' : ''}`;
    } catch (err) {
      console.error(err);
      setBusy(null);
      return toast(`Could not save. ${err.message}`);
    }
  }
  setBusy(null);
  editor.clear();
  pending = null;
  toast(message);
  if (location.hash === startHash) history.back(); // unless the user already left
  else route();
};

// Tag bar: keep it pinned to the bottom of the *visual* viewport, so it sits
// above the on-screen keyboard and keeps its size while the page is pinch-zoomed.
function showTagbar(on) {
  $('#tagbar').hidden = !on;
  if (on) placeTagbar();
}

function placeTagbar() {
  const vv = window.visualViewport;
  const bar = $('#tagbar');
  editor.setZoom(vv?.scale ?? 1);
  if (bar.hidden) return;
  if (!vv) { bar.style.cssText = 'top:auto;bottom:0;width:100%'; return; }
  const s = vv.scale;
  bar.style.width = `${vv.width * s}px`;
  const h = bar.offsetHeight;
  bar.style.transform =
    `translate(${vv.offsetLeft}px, ${vv.offsetTop + vv.height - h / s}px) scale(${1 / s})`;
}
window.visualViewport?.addEventListener('resize', placeTagbar);
window.visualViewport?.addEventListener('scroll', placeTagbar);
new ResizeObserver(placeTagbar).observe($('#tagbar')); // height changes with chips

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
  img.hidden = !item.blob;
  if (item.blob) img.src = urls.url(item.blob);
  else img.removeAttribute('src');
  $('#photo-noimg').hidden = !!item.blob;
  $('#img-actions-label').textContent = item.blob ? 'Replace image' : 'Add image';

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
  $('#contents-list').replaceChildren(...contents.map(c =>
    el('li', {}, el('button', { type: 'button', className: 'content-row', onclick: () => go(itemHash(c.id)) },
      thumbEl(c, 'mini-thumb'),
      el('span', { className: 'content-text' },
        el('span', { textContent: displayName(c) }),
        el('small', { className: 'muted', textContent: [c.itemCount ? `${c.itemCount} inside` : '', c.labels.join(', ')].filter(Boolean).join(' · ') })),
      el('span', { className: 'chev', textContent: '›' })))));

  $('#photo-delete').classList.toggle('blocked', item.itemCount > 0);
  $('#photo-delete').title = item.itemCount > 0 ? 'Empty it first' : 'Delete';
  $('#view-photo').hidden = false;
}

async function reloadItem() {
  const fresh = await store.getItem(current.id);
  // keep unsaved edits of name and tags
  showItem({ ...fresh, name: $('#photo-name').value, labels: current.labels });
}

$('#container-change').onclick = async () => {
  const item = current;
  const result = await pickContainer({ store, currentId: item.containerId, excludeId: item.id, displayName, imageEl: thumbEl });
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

$('#img-camera').onclick = () => capture(current.id);
$('#img-pick').onclick = () => capture(current.id, 'pick');
$('#img-pick').hidden = !IS_IOS;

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
  if (current.itemCount > 0) {
    return toast(`Can’t delete: it contains ${current.itemCount} item${current.itemCount > 1 ? 's' : ''}. Move or delete them first.`);
  }
  if (!confirm(`Delete “${displayName(current)}”?`)) return;
  const startHash = location.hash;
  setBusy('Deleting…');
  try {
    await step(store.deleteItem(current.id), 'deleting from the database');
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
route();
