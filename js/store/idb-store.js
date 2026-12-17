// IndexedDB implementation of the ItemStore interface (see ./index.js).
//
// Layout:
//   "photos" — item metadata, small enough to list all at once:
//              { id, createdAt, name, labels: string[], hasImage: boolean,
//                width?, height?, containerId: string|null, itemCount: number }
//              indexes: "labels" (multiEntry), "createdAt", "containerId"
//   "images" — the item's image, loaded only when shown:
//              { id, bytes: ArrayBuffer, type }   (no record without an image)
//              Raw bytes rather than Blobs: Safari's handling of Blobs in
//              IndexedDB has a long history of bugs. Records written by older
//              versions as { id, blob } are still read.
//
// There are no thumbnails: images are small (max 800 px), and lists show
// them cropped by CSS.
//
// Containment: an item may point to one container (containerId). The
// container's itemCount is kept in step inside the same transaction as every
// change, so it can be shown without counting.

const DB_NAME = 'tidybox';
const DB_VERSION = 3;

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
  return meta && { containerId: null, itemCount: 0, hasImage: false, ...meta };
}

/** Blob → record for the "images" store. Must run *before* opening the transaction. */
async function imageRecord(id, blob) {
  return { id, bytes: await blob.arrayBuffer(), type: blob.type || 'image/jpeg' };
}

function recordToBlob(rec) {
  if (!rec) return null;
  if (rec.bytes) return new Blob([rec.bytes], { type: rec.type });
  return rec.blob ?? null; // written by version ≤ 2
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
    if (e.oldVersion >= 1 && e.oldVersion < 3) {
      // thumbnails are gone; remember instead whether an image exists
      const cur = open.transaction.objectStore('photos').openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return;
        const v = c.value;
        v.hasImage = v.hasImage ?? v.thumb != null;
        delete v.thumb;
        c.update(v);
        c.continue();
      };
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
     * Create items in one transaction (all or nothing). `blob` is optional:
     * an item can be just a name, with an image added later.
     * items: [{ name, labels, blob?, width?, height?, containerId? }]
     * @returns {Promise<string[]>} ids
     */
    async addItems(items) {
      const now = Date.now();
      const prepared = [];
      for (const it of items) {
        const id = newId();
        prepared.push({ ...it, id, image: it.blob ? await imageRecord(id, it.blob) : null });
      }
      const tx = db.transaction(['photos', 'images'], 'readwrite');
      const photos = tx.objectStore('photos');
      for (const { id, image, name, labels, width, height, containerId } of prepared) {
        if (image) tx.objectStore('images').put(image);
        photos.put({
          id, createdAt: now, name: String(name ?? '').trim(),
          labels: normalizeLabels(labels),
          hasImage: !!image, width, height,
          containerId: containerId ?? null, itemCount: 0,
        });
        await adjustCount(photos, containerId, +1);
      }
      await done(tx);
      return prepared.map(p => p.id);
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
      return meta ? { ...withDefaults(meta), blob: recordToBlob(image) } : undefined;
    },

    /** Just the image of an item (Blob), or null. */
    async getImage(id) {
      return recordToBlob(await req(db.transaction('images').objectStore('images').get(id)));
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
    async setImage(id, { blob, width, height }) {
      const image = await imageRecord(id, blob);
      const tx = db.transaction(['photos', 'images'], 'readwrite');
      const photos = tx.objectStore('photos');
      const meta = withDefaults(await req(photos.get(id)));
      if (!meta) throw new Error('Item not found.');
      tx.objectStore('images').put(image);
      Object.assign(meta, { hasImage: true, width, height });
      photos.put(meta);
      await done(tx);
    },

    /**
     * Delete one item. If it contains items, `contents` says what happens to them:
     *   'unpack' — they stay, with their container reference removed
     *   'delete' — they are deleted too; refused if any of them is itself a container
     * Without `contents`, an item with contents is refused.
     */
    async deleteItem(id, { contents } = {}) {
      const tx = db.transaction(['photos', 'images'], 'readwrite');
      const photos = tx.objectStore('photos');
      const images = tx.objectStore('images');
      const fail = message => { tx.abort(); throw new ContainmentError(message); };
      const meta = withDefaults(await req(photos.get(id)));
      if (!meta) return;
      if (meta.itemCount > 0) {
        const children = (await req(photos.index('containerId').getAll(id))).map(withDefaults);
        if (contents === 'unpack') {
          for (const c of children) { c.containerId = null; photos.put(c); }
        } else if (contents === 'delete') {
          if (children.some(c => c.itemCount > 0)) fail('Some of its items contain other items.');
          for (const c of children) { photos.delete(c.id); images.delete(c.id); }
        } else {
          fail(`It still contains ${meta.itemCount} item${meta.itemCount > 1 ? 's' : ''}.`);
        }
      }
      await adjustCount(photos, meta.containerId, -1);
      photos.delete(id);
      images.delete(id);
      await done(tx);
    },

    /**
     * Delete several items in one transaction. Items that contain something
     * are left alone. @returns {Promise<{ deleted: number, kept: number }>}
     */
    async deleteItems(ids) {
      const tx = db.transaction(['photos', 'images'], 'readwrite');
      const photos = tx.objectStore('photos');
      // decide on the state before any deletion
      const metas = (await Promise.all(ids.map(id => req(photos.get(id))))).filter(Boolean).map(withDefaults);
      const doomed = metas.filter(m => m.itemCount === 0);
      for (const m of doomed) {
        await adjustCount(photos, m.containerId, -1);
        photos.delete(m.id);
        tx.objectStore('images').delete(m.id);
      }
      await done(tx);
      return { deleted: doomed.length, kept: metas.length - doomed.length };
    },

    /**
     * Put several items into `containerId`, or take them out of their
     * container with null ("unpack"). All or nothing; loops are refused.
     */
    async moveItems(ids, containerId) {
      const target = containerId ?? null;
      const tx = db.transaction('photos', 'readwrite');
      const photos = tx.objectStore('photos');
      try {
        for (const id of ids) {
          const meta = withDefaults(await req(photos.get(id))); // fresh: counts may have changed
          if (!meta || meta.containerId === target) continue;
          if (target) await checkNoCycle(photos, id, target);
          await adjustCount(photos, meta.containerId, -1);
          await adjustCount(photos, target, +1);
          meta.containerId = target;
          photos.put(meta);
        }
      } catch (err) {
        try { tx.abort(); } catch { /* already finished */ }
        throw err;
      }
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
