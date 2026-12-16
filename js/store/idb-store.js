// IndexedDB implementation of the ItemStore interface (see ./index.js).
//
// Layout:
//   "photos" — item metadata, small enough to list all at once:
//              { id, createdAt, name, labels: string[], thumb: Blob|null,
//                width?, height?, containerId: string|null, itemCount: number }
//              indexes: "labels" (multiEntry), "createdAt", "containerId"
//   "images" — full-size image blobs, loaded only when needed: { id, blob }
//              (no record for items without an image)
//
// Containment: an item may point to one container (containerId). The
// container's itemCount is kept in step inside the same transaction as every
// change, so it can be shown without counting.

const DB_NAME = 'tidybox';
const DB_VERSION = 2;

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

// crypto.randomUUID() only exists in secure contexts (https:// or localhost).
// crypto.getRandomValues() works everywhere, so build a v4 UUID from it.
function newId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // variant 10
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function normalizeLabels(labels) {
  const seen = new Set();
  for (const l of labels || []) {
    const t = String(l).trim().toLowerCase();
    if (t) seen.add(t);
  }
  return [...seen].sort();
}

/** Older records lack the containment fields. */
function withDefaults(meta) {
  return meta && { containerId: null, itemCount: 0, thumb: null, ...meta };
}

export class ContainmentError extends Error {}

export async function createIdbStore() {
  const open = indexedDB.open(DB_NAME, DB_VERSION);
  open.onupgradeneeded = e => {
    const db = open.result;
    if (e.oldVersion < 1) {
      const photos = db.createObjectStore('photos', { keyPath: 'id' });
      photos.createIndex('labels', 'labels', { multiEntry: true });
      photos.createIndex('createdAt', 'createdAt');
      db.createObjectStore('images', { keyPath: 'id' });
    }
    if (e.oldVersion < 2) {
      open.transaction.objectStore('photos').createIndex('containerId', 'containerId');
    }
  };
  const db = await req(open);

  // Ask the browser not to evict our data under storage pressure.
  let persisted = false;
  try {
    persisted = (await navigator.storage?.persist?.()) ?? false;
  } catch { /* not supported */ }

  async function adjustCount(photos, containerId, delta) {
    if (!containerId) return;
    const c = withDefaults(await req(photos.get(containerId)));
    if (!c) return;
    c.itemCount = Math.max(0, c.itemCount + delta);
    photos.put(c);
  }

  /** Throws if putting `id` into `containerId` would create a loop. */
  async function checkNoCycle(photos, id, containerId) {
    let cur = containerId;
    const seen = new Set();
    while (cur) {
      if (cur === id) throw new ContainmentError('An item cannot be inside itself or inside something it contains.');
      if (seen.has(cur)) break; // defensive: existing bad data
      seen.add(cur);
      const c = await req(photos.get(cur));
      if (!c) throw new ContainmentError('Container not found.');
      cur = c.containerId ?? null;
    }
  }

  return {
    persisted,

    /**
     * Create items in one transaction (all or nothing). `blob` and `thumb`
     * are optional: an item can be just a name, with an image added later.
     * items: [{ name, labels, blob?, thumb?, width?, height?, containerId? }]
     * @returns {Promise<string[]>} ids
     */
    async addItems(items) {
      const now = Date.now();
      const tx = db.transaction(['photos', 'images'], 'readwrite');
      const photos = tx.objectStore('photos');
      const ids = [];
      for (const { blob, thumb, name, labels, width, height, containerId } of items) {
        const id = newId();
        ids.push(id);
        if (blob) tx.objectStore('images').put({ id, blob });
        photos.put({
          id, createdAt: now, name: String(name ?? '').trim(),
          labels: normalizeLabels(labels),
          thumb: thumb ?? null, width, height,
          containerId: containerId ?? null, itemCount: 0,
        });
        await adjustCount(photos, containerId, +1);
      }
      await done(tx);
      return ids;
    },

    /** Newest first. Filters: `label`, or `containerId` (direct contents). */
    async listItems({ label, containerId } = {}) {
      const photos = db.transaction('photos').objectStore('photos');
      const rows = label ? await req(photos.index('labels').getAll(label))
        : containerId ? await req(photos.index('containerId').getAll(containerId))
        : await req(photos.getAll());
      return rows.map(withDefaults).sort((a, b) => b.createdAt - a.createdAt);
    },

    async getItem(id) {
      const tx = db.transaction(['photos', 'images']);
      const [meta, image] = await Promise.all([
        req(tx.objectStore('photos').get(id)),
        req(tx.objectStore('images').get(id)),
      ]);
      return meta ? { ...withDefaults(meta), blob: image?.blob ?? null } : undefined;
    },

    /**
     * Change name, labels and/or container; fields left out stay as they are.
     * containerId: null takes the item out of its container.
     */
    async updateItem(id, { name, labels, containerId } = {}) {
      const tx = db.transaction('photos', 'readwrite');
      const photos = tx.objectStore('photos');
      const meta = withDefaults(await req(photos.get(id)));
      if (!meta) throw new Error('Item not found.');
      if (name !== undefined) meta.name = String(name).trim();
      if (labels !== undefined) meta.labels = normalizeLabels(labels);
      if (containerId !== undefined && (containerId ?? null) !== meta.containerId) {
        await checkNoCycle(photos, id, containerId);
        await adjustCount(photos, meta.containerId, -1);
        await adjustCount(photos, containerId, +1);
        meta.containerId = containerId ?? null;
      }
      photos.put(meta);
      await done(tx);
    },

    /** Set or replace an item's image. */
    async setImage(id, { blob, thumb, width, height }) {
      const tx = db.transaction(['photos', 'images'], 'readwrite');
      const photos = tx.objectStore('photos');
      const meta = withDefaults(await req(photos.get(id)));
      if (!meta) throw new Error('Item not found.');
      tx.objectStore('images').put({ id, blob });
      Object.assign(meta, { thumb, width, height });
      photos.put(meta);
      await done(tx);
    },

    /** Refuses while the item still contains other items. */
    async deleteItem(id) {
      const tx = db.transaction(['photos', 'images'], 'readwrite');
      const photos = tx.objectStore('photos');
      const meta = withDefaults(await req(photos.get(id)));
      if (!meta) return;
      if (meta.itemCount > 0) {
        tx.abort();
        throw new ContainmentError(`It still contains ${meta.itemCount} item${meta.itemCount > 1 ? 's' : ''}.`);
      }
      await adjustCount(photos, meta.containerId, -1);
      photos.delete(id);
      tx.objectStore('images').delete(id);
      await done(tx);
    },

    /** All labels in use, with counts, most used first. */
    async allLabels() {
      const index = db.transaction('photos').objectStore('photos').index('labels');
      const counts = new Map();
      await new Promise((resolve, reject) => {
        const cur = index.openKeyCursor();
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c) return resolve();
          counts.set(c.key, (counts.get(c.key) || 0) + 1);
          c.continue();
        };
        cur.onerror = () => reject(cur.error);
      });
      return [...counts]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    },

    async estimate() {
      return (await navigator.storage?.estimate?.()) ?? null;
    },
  };
}
