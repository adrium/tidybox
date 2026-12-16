// Image helpers.

// Object URLs must be released; keep track per screen and revoke on leave.
export class UrlPool {
  #urls = [];
  url(blob) {
    const u = URL.createObjectURL(blob);
    this.#urls.push(u);
    return u;
  }
  clear() {
    this.#urls.forEach(u => URL.revokeObjectURL(u));
    this.#urls = [];
  }
}

/**
 * Small images in lists and grids, loaded only when scrolled into view.
 * There are no stored thumbnails: the item's image (max 800 px) is shown
 * cropped by CSS (object-fit: cover).
 *
 *   const images = new LazyImages(id => store.getImage(id), urlPool);
 *   const el = images.element(item, 'mini-thumb');   // <img> or placeholder
 */
export class LazyImages {
  #load; #urls; #observer;
  constructor(load, urls) {
    this.#load = load;
    this.#urls = urls;
    this.#observer = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        this.#observer.unobserve(e.target);
        this.#fill(e.target);
      }
    }, { rootMargin: '300px' });
  }

  element(item, className) {
    if (!item.hasImage) {
      return Object.assign(document.createElement('span'), { className: `${className} placeholder`, textContent: '📦' });
    }
    const img = Object.assign(document.createElement('img'), { className, alt: '', decoding: 'async' });
    img.dataset.id = item.id;
    this.#observer.observe(img);
    return img;
  }

  async #fill(img) {
    try {
      const blob = await this.#load(img.dataset.id);
      if (blob && img.isConnected) img.src = this.#urls.url(blob);
    } catch (err) {
      console.error('Image load failed', err);
    }
  }
}
