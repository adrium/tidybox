// Image helpers: thumbnails, so the gallery never loads full-size photos.

export async function makeThumbnail(blob, maxSize = 360, quality = 0.8) {
  // createImageBitmap applies EXIF orientation by default in current browsers.
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, maxSize / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  return new Promise((resolve, reject) =>
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Thumbnail failed'))), 'image/jpeg', quality));
}

// Object URLs must be released; keep track per view and revoke on leave.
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
