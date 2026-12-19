// RectEditor — draw, select, resize, move and remove rectangles on an image.
// No dependencies. Rectangles are kept in the image's own pixel coordinates.
//
// Interaction (mouse, pen and touch through Pointer Events):
//   drag on the image          draw a new rectangle; the corner trails the
//                              finger, so the finger ends on its handle
//   two fingers on the image   draw a new rectangle with its handles under them
//   tap near an edge           select it (works for overlapping ones)
//   drag a corner handle       resize (handles sit diagonally outside the
//     (selected)               corners); dragging past the opposite corner flips
//   × above the top edge       remove
//   ✥ below the bottom edge    move
//   tap on empty image area    deselect
// Touch gestures on the editor are all ours (touch-action: none): no pinch-zoom
// there. A cancelled gesture is undone.
//
// Usage:
//   const ed = new RectEditor(stageElement);
//   await ed.load(blob);
//   ed.onChange = rects => …
//   ed.remove(id)
//   const { blob, width, height } = await ed.crop(rect, { quality: 0.8, maxSize: 800 });

const MIN_SIZE = 12;   // smallest rectangle, in screen px
const DRAG_START = 5;  // movement (screen px) before a press becomes a drag
const HANDLE_OFF = 32; // handles sit this far (screen px) diagonally outside the corners (CSS --off)

let seq = 0;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export class RectEditor {
  rects = [];
  selectedId = null;
  onChange = () => {};

  #stage; #frame; #img; #layer; #url = null; #blob = null;
  #els = new Map();
  #drag = null;
  #W = 0; #H = 0; #z = 1;

  constructor(stage) {
    this.#stage = stage;
    stage.classList.add('re-stage');
    this.#frame = Object.assign(document.createElement('div'), { className: 're-frame' });
    this.#img = Object.assign(document.createElement('img'), { alt: '', draggable: false });
    this.#layer = Object.assign(document.createElement('div'), { className: 're-layer' });
    this.#frame.append(this.#img, this.#layer);
    stage.replaceChildren(this.#frame);

    stage.addEventListener('pointerdown', e => this.#down(e));
    stage.addEventListener('pointermove', e => this.#move(e));
    stage.addEventListener('pointerup', e => this.#up(e));
    stage.addEventListener('pointercancel', e => this.#cancel(e));
    stage.addEventListener('click', e => {
      const btn = e.target.closest('[data-role="close"]');
      if (btn) this.remove(btn.closest('.re-box').dataset.id);
    });
    stage.addEventListener('contextmenu', e => e.preventDefault()); // long-press menu
  }

  get blob() { return this.#blob; }
  get size() { return { width: this.#W, height: this.#H }; }

  async load(blob) {
    this.clear();
    this.#blob = blob;
    this.#url = URL.createObjectURL(blob);
    this.#img.src = this.#url;
    await this.#img.decode();
    // naturalWidth/Height already reflect EXIF orientation, as does drawImage.
    this.#W = this.#img.naturalWidth;
    this.#H = this.#img.naturalHeight;
  }

  clear() {
    this.rects = [];
    this.selectedId = null;
    this.#drag = null;
    this.#render();
    if (this.#url) URL.revokeObjectURL(this.#url);
    this.#url = this.#blob = null;
    this.#img.removeAttribute('src');
  }

  select(id) {
    if (id === this.selectedId) return;
    this.selectedId = id;
    this.#render();
  }

  remove(id) {
    this.rects = this.rects.filter(r => r.id !== id);
    if (this.selectedId === id) this.select(null);
    this.#render();
    this.onChange(this.rects);
  }

  /**
   * Cut a rectangle out of the full-resolution image, scaled down so its
   * longest side is at most `maxSize` → { blob (JPEG), width, height }.
   * The canvas is released right after encoding (iOS caps total canvas memory).
   */
  crop(rect, { quality = 0.8, maxSize = Infinity } = {}) {
    const x = Math.round(rect.x), y = Math.round(rect.y);
    const w = Math.max(1, Math.round(rect.w)), h = Math.max(1, Math.round(rect.h));
    const scale = Math.min(1, maxSize / Math.max(w, h));
    const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.#img, x, y, w, h, 0, 0, width, height);
    return new Promise((resolve, reject) =>
      canvas.toBlob(blob => {
        canvas.width = canvas.height = 0; // free the pixel memory now, not at GC
        blob ? resolve({ blob, width, height }) : reject(new Error('Could not create the image'));
      }, 'image/jpeg', quality));
  }

  /** Small preview of a rectangle as a canvas (no encoding), longest side `maxSize` CSS px. */
  preview(rect, maxSize = 96) {
    const px = maxSize * (window.devicePixelRatio || 1);
    const scale = Math.min(1, px / Math.max(rect.w, rect.h));
    const canvas = Object.assign(document.createElement('canvas'), {
      width: Math.max(1, Math.round(rect.w * scale)), height: Math.max(1, Math.round(rect.h * scale)),
    });
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.#img, rect.x, rect.y, rect.w, rect.h, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  /** Call when the pinch-zoom level changes, so handles keep their on-screen size. */
  setZoom(scale) {
    this.#z = scale || 1;
    this.#stage.style.setProperty('--z', this.#z);
  }

  // ---------- geometry ----------

  /** image px per screen (CSS) px */
  #k() {
    return this.#W / this.#img.getBoundingClientRect().width;
  }

  /** Pointer position in image px; `free` = not clamped to the image (handles lie outside it). */
  #toImg(e, free = false) {
    const r = this.#img.getBoundingClientRect();
    const x = (e.clientX - r.left) * this.#W / r.width, y = (e.clientY - r.top) * this.#H / r.height;
    return free ? { x, y } : { x: clamp(x, 0, this.#W), y: clamp(y, 0, this.#H) };
  }

  static #span(a, b) {
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
  }

  // ---------- pointer handling ----------

  #down(e) {
    const d = this.#drag;
    if (d?.role === 'draw' && !d.second && e.pointerType === 'touch') { // second finger: two-finger drawing
      this.#stage.setPointerCapture(e.pointerId);
      d.second = e.pointerId;
      d.pos = { [d.pointerId]: d.last ?? d.startFree, [e.pointerId]: this.#toImg(e, true) };
      d.moved = true;
      return this.#drawTwo(d);
    }
    if (d || !e.isPrimary || e.button > 0 || !this.#W) return;
    const handle = e.target.closest('[data-role]');
    const role = handle?.dataset.role || 'draw';
    if (role === 'close') return; // handled on click
    const id = handle?.closest('.re-box')?.dataset.id;
    const rect = id && this.rects.find(r => r.id === id);

    e.preventDefault();
    this.#stage.setPointerCapture(e.pointerId);
    this.#drag = {
      pointerId: e.pointerId, role, rect,
      corner: handle?.dataset.corner,
      orig: rect ? { ...rect } : null,
      start: this.#toImg(e), startFree: this.#toImg(e, true), cx: e.clientX, cy: e.clientY, moved: false,
    };
    if (rect) this.select(rect.id);
  }

  #move(e) {
    const d = this.#drag;
    if (d?.second) { // two fingers: either one moves
      if (!(e.pointerId in d.pos)) return;
      d.pos[e.pointerId] = this.#toImg(e, true);
      return this.#drawTwo(d);
    }
    if (!d || e.pointerId !== d.pointerId) return;
    d.last = this.#toImg(e, true);
    if (d.role === 'edge') return; // edges only select; moving is done with the move handle
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.cx, e.clientY - d.cy) < DRAG_START) return;
      d.moved = true;
      this.#stage.classList.add('re-dragging');
    }
    const dx = this.#toImg(e, true).x - d.startFree.x, dy = this.#toImg(e, true).y - d.startFree.y;

    if (d.role === 'draw') {
      // The moving corner trails the finger by up to the handle distance, growing
      // smoothly to it (full after 3× that drag), so the finger ends on the handle.
      const off = this.#handleOff();
      const trail = v => v - Math.sign(v) * off * Math.min(1, Math.abs(v) / (3 * off));
      this.#drawRect(d, d.start, {
        x: clamp(d.start.x + trail(dx), 0, this.#W),
        y: clamp(d.start.y + trail(dy), 0, this.#H),
      });
    } else if (d.role === 'move') {
      const o = d.orig;
      d.rect.x = clamp(o.x + dx, 0, this.#W - o.w);
      d.rect.y = clamp(o.y + dy, 0, this.#H - o.h);
    } else if (d.role === 'corner') {
      // The handle sits outside the corner: move the corner by the pointer's
      // movement instead of putting it under the pointer.
      const o = d.orig;
      const w = d.corner.includes('w'), n = d.corner.includes('n');
      const fixed = { x: w ? o.x + o.w : o.x, y: n ? o.y + o.h : o.y };
      const moved = {
        x: clamp((w ? o.x : o.x + o.w) + dx, 0, this.#W),
        y: clamp((n ? o.y : o.y + o.h) + dy, 0, this.#H),
      };
      Object.assign(d.rect, RectEditor.#span(fixed, moved));
    }
    this.#render();
  }

  #up(e) {
    const d = this.#drag;
    if (!d || (e.pointerId !== d.pointerId && e.pointerId !== d.second)) return; // either finger ends two-finger drawing
    this.#end();
    if (!d.moved) {
      if (d.role === 'draw') this.select(null); // tap on empty area
      return;
    }
    const minImg = MIN_SIZE * this.#k();
    if (d.rect && (d.rect.w < minImg || d.rect.h < minImg)) {
      if (d.role === 'draw') return this.remove(d.rect.id);
      Object.assign(d.rect, d.orig); // resized too small: undo
    }
    this.#render();
    this.onChange(this.rects);
  }

  #cancel(e) {
    const d = this.#drag;
    if (!d || (e.pointerId !== d.pointerId && e.pointerId !== d.second)) return;
    this.#end();
    // Usually the browser taking over for a pinch-zoom: undo this gesture.
    if (d.role === 'draw' && d.rect) return this.remove(d.rect.id);
    if (d.orig) Object.assign(d.rect, d.orig);
    this.#render();
  }

  /** Two fingers: they hold the handles, so the corners lie inside them (but never past each other). */
  #drawTwo(d) {
    const [a, b] = Object.values(d.pos), off = this.#handleOff();
    const inset = (p, q) => {
      const lo = Math.min(p, q), hi = Math.max(p, q), i = Math.min(off, (hi - lo) / 2);
      return [lo + i, hi - i];
    };
    const [x1, x2] = inset(a.x, b.x), [y1, y2] = inset(a.y, b.y);
    this.#drawRect(d, { x: clamp(x1, 0, this.#W), y: clamp(y1, 0, this.#H) },
      { x: clamp(x2, 0, this.#W), y: clamp(y2, 0, this.#H) });
    this.#render();
  }

  #drawRect(d, a, b) {
    if (!d.rect) {
      d.rect = { id: `r${++seq}`, x: a.x, y: a.y, w: 0, h: 0 };
      this.rects.push(d.rect);
      this.select(d.rect.id);
    }
    Object.assign(d.rect, RectEditor.#span(a, b));
  }

  /** The handle distance in image px. */
  #handleOff() {
    return HANDLE_OFF / this.#z * this.#k();
  }

  #end() {
    this.#drag = null;
    this.#stage.classList.remove('re-dragging');
  }

  // ---------- rendering ----------

  #render() {
    const live = new Set();
    this.rects.forEach((r, i) => {
      live.add(r.id);
      let el = this.#els.get(r.id);
      if (!el) {
        el = this.#createBox(r.id);
        this.#els.set(r.id, el);
        this.#layer.append(el);
      }
      const s = el.style;
      s.left = `${(r.x / this.#W) * 100}%`;
      s.top = `${(r.y / this.#H) * 100}%`;
      s.width = `${(r.w / this.#W) * 100}%`;
      s.height = `${(r.h / this.#H) * 100}%`;
      el.classList.toggle('sel', r.id === this.selectedId);
      el.querySelector('.re-tag').textContent = i + 1;
    });
    for (const [id, el] of this.#els) {
      if (!live.has(id)) { el.remove(); this.#els.delete(id); }
    }
  }

  // The box markup is parsed once; every further box is a copy of it.
  static #proto = null;

  #createBox(id) {
    const proto = RectEditor.#proto ??= Object.assign(document.createElement('div'), {
      className: 're-box',
      innerHTML: `
      <div class="re-edge t" data-role="edge"></div>
      <div class="re-edge b" data-role="edge"></div>
      <div class="re-edge l" data-role="edge"></div>
      <div class="re-edge r" data-role="edge"></div>
      <div class="re-tag"></div>
      <button type="button" class="re-close" data-role="close" aria-label="Remove rectangle">×</button>
      <div class="re-move" data-role="move" title="Move">✥</div>
      <div class="re-corner nw" data-role="corner" data-corner="nw"></div>
      <div class="re-corner ne" data-role="corner" data-corner="ne"></div>
      <div class="re-corner sw" data-role="corner" data-corner="sw"></div>
      <div class="re-corner se" data-role="corner" data-corner="se"></div>`,
    });
    const box = proto.cloneNode(true);
    box.dataset.id = id;
    return box;
  }
}
