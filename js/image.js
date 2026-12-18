// Image helpers.

/**
 * Item images in lists, grids and the item screen. There are no stored
 * thumbnails: the item's image (max 800 px) is shown cropped by CSS
 * (object-fit: cover). Images in lists load when scrolled into view.
 *
 * Each image is read once and its object URL kept by item id, so screens
 * shown again (home after an item, a container's contents) need no database
 * read and no decoding. forget(id) after an image changes; keepOnly(ids)
 * drops deleted items.
 *
 *   const images = new LazyImages(id => store.getImage(id));
 *   const el = images.element(item, 'mini-thumb');   // <img> or placeholder
 *   img.src = await images.url(item.id);              // object URL or null
 */
export class LazyImages {
  #load; #observer;
  #cache = new Map(); // item id → Promise<object URL | null>

  constructor(load) {
    this.#load = load;
    this.#observer = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        this.#observer.unobserve(e.target);
        this.#show(e.target);
      }
    }, { rootMargin: '300px' });
  }

  element(item, className) {
    if (!item.hasImage) {
      return Object.assign(document.createElement('span'), { className: `${className} placeholder`, textContent: '📦' });
    }
    const img = Object.assign(document.createElement('img'), { className, alt: '', decoding: 'async' });
    img.dataset.id = item.id;
    if (this.#cache.has(item.id)) this.#show(img); // loaded before: no need to wait for scrolling
    else this.#observer.observe(img);
    return img;
  }

  url(id) {
    let url = this.#cache.get(id);
    if (!url) {
      url = this.#load(id).then(blob => blob && URL.createObjectURL(blob));
      url.catch(() => this.#cache.delete(id)); // try again next time
      this.#cache.set(id, url);
    }
    return url;
  }

  forget(id) {
    const url = this.#cache.get(id);
    if (!url) return;
    this.#cache.delete(id);
    url.then(u => u && URL.revokeObjectURL(u), () => {});
  }

  keepOnly(ids) {
    for (const id of this.#cache.keys()) if (!ids.has(id)) this.forget(id);
  }

  async #show(img) {
    try {
      const url = await this.url(img.dataset.id);
      if (url) img.src = url;
    } catch (err) {
      console.error('Image load failed', err);
    }
  }
}
