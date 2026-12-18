// The single storage abstraction the UI talks to.
//
// Item: { id, createdAt, name, labels, hasImage, width?, height?,
//         containerId|null, itemCount }
//
// ItemStore interface:
//   persisted: boolean                                   browser agreed not to evict data
//   addItems([{ name, labels, blob?, width?, height?, containerId? }]) → Promise<id[]>
//   listItems({ label?, containerId? })                  → Promise<Item[]>   newest first
//   getItem(id)                                          → Promise<Item|undefined>  without image
//   getImage(id)                                         → Promise<Blob|null>
//   updateItem(id, { name?, labels?, containerId? })     → Promise<void>     keeps counters, refuses loops
//   setImage(id, { blob, width, height })                → Promise<void>
//   deleteItem(id, { contents?: 'unpack'|'delete' })     → Promise<void>     with contents: unpack them, or
//                                                                          delete them (refused if any is a container);
//                                                                          without: refused while itemCount > 0
//   deleteItems(ids)                                     → Promise<{ deleted, kept }>  skips items with contents
//   moveItems(ids, containerId|null)                     → Promise<void>     null = unpack; refuses loops
//   allLabels()                                          → Promise<[{ name, count }]>  most used first
//   estimate()                                           → Promise<StorageEstimate | null>
//
// Refusals are thrown as ContainmentError, with a message fit to show the user.
//
// Today there is one implementation (IndexedDB), used in the desktop browser
// and in the Android app. For an iOS port, where the OS may evict IndexedDB,
// add e.g. a native file/SQLite implementation and pick it here.

import { createIdbStore, ContainmentError } from './idb-store.js';

export { ContainmentError };

export function createStore() {
  return createIdbStore();
}
