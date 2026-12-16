// Full-screen sheet for choosing an item's container.
//
//   const result = await pickContainer({ store, currentId, excludeId, displayName });
//   result === undefined      → cancelled, change nothing
//   result === null           → "No container"
//   result === { id, created }→ chosen (created: true if made here from a name)
//
// Any item can be a container. Recently chosen containers come first, then
// those already holding items, then newest. `excludeId` hides that item and
// everything inside it (an item can't go into itself).

const RECENT_KEY = 'tidybox.recentContainers';

function recent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; }
}
export function rememberContainer(id) {
  if (!id) return;
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recent().filter(x => x !== id)].slice(0, 8))); } catch { /* ignore */ }
}

const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

export async function pickContainer({ store, currentId = null, excludeId = null, displayName }) {
  const all = await store.listItems();

  // hide excludeId and its descendants
  const hidden = new Set();
  if (excludeId) {
    const children = new Map();
    for (const it of all) if (it.containerId) {
      (children.get(it.containerId) ?? children.set(it.containerId, []).get(it.containerId)).push(it.id);
    }
    const stack = [excludeId];
    while (stack.length) {
      const id = stack.pop();
      if (hidden.has(id)) continue;
      hidden.add(id);
      stack.push(...(children.get(id) || []));
    }
  }
  const rank = new Map(recent().map((id, i) => [id, i]));
  const candidates = all
    .filter(it => !hidden.has(it.id))
    .sort((a, b) =>
      (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99) ||
      (b.itemCount > 0) - (a.itemCount > 0) ||
      b.createdAt - a.createdAt);

  const urls = [];
  const thumbUrl = blob => { const u = URL.createObjectURL(blob); urls.push(u); return u; };

  return new Promise(resolve => {
    const search = el('input', {
      type: 'search', placeholder: 'Search or type a new container name',
      autocomplete: 'off', enterKeyHint: 'done',
    });
    const list = el('ul', { className: 'picker-list' });
    const sheet = el('div', { className: 'picker', role: 'dialog', ariaModal: 'true' },
      el('header', { className: 'bar' },
        el('button', { className: 'icon', type: 'button', ariaLabel: 'Cancel', textContent: '✕', onclick: () => close(undefined) }),
        el('h1', { textContent: 'Choose container' })),
      el('div', { className: 'picker-search' }, search),
      list,
    );

    function close(result) {
      window.removeEventListener('hashchange', onHash);
      sheet.remove();
      urls.forEach(u => URL.revokeObjectURL(u));
      if (result?.id) rememberContainer(result.id);
      resolve(result);
    }
    const onHash = () => close(undefined); // Android back / navigation
    window.addEventListener('hashchange', onHash);

    async function create(name) {
      const [id] = await store.addItems([{ name, labels: [] }]);
      close({ id, created: true });
    }

    function row(content, onclick, extraClass = '') {
      return el('li', {}, el('button', { type: 'button', className: `picker-row ${extraClass}`, onclick }, ...content));
    }

    function render() {
      const q = search.value.trim().toLowerCase();
      const matches = candidates.filter(it =>
        !q || displayName(it).toLowerCase().includes(q) || it.labels.some(l => l.includes(q)));
      const exact = candidates.some(it => displayName(it).toLowerCase() === q);
      const rows = [];
      if (q && !exact) {
        rows.push(row([el('span', { className: 'picker-thumb add', textContent: '+' }),
          el('span', { className: 'picker-text' },
            el('strong', { textContent: `Create “${search.value.trim()}”` }),
            el('small', { textContent: 'New container, name only; add a photo later' }))],
          () => create(search.value.trim()), 'create'));
      }
      if (currentId && !q) {
        rows.push(row([el('span', { className: 'picker-thumb none', textContent: '∅' }),
          el('span', { className: 'picker-text' }, el('strong', { textContent: 'No container' }))],
          () => close(null)));
      }
      for (const it of matches.slice(0, 200)) {
        const thumb = it.thumb
          ? el('img', { className: 'picker-thumb', src: thumbUrl(it.thumb), alt: '' })
          : el('span', { className: 'picker-thumb placeholder', textContent: '📦' });
        const meta = [it.itemCount ? `${it.itemCount} inside` : '', it.labels.join(', ')].filter(Boolean).join(' · ');
        rows.push(row([thumb,
          el('span', { className: 'picker-text' },
            el('strong', { textContent: displayName(it) }),
            el('small', { textContent: meta })),
          it.id === currentId ? el('span', { className: 'picker-check', textContent: '✓' }) : ''],
          () => close({ id: it.id, created: false }),
          it.id === currentId ? 'current' : ''));
      }
      if (!rows.length) rows.push(el('li', { className: 'picker-empty', textContent: 'Type a name to create a container.' }));
      list.replaceChildren(...rows);
    }

    search.oninput = render;
    search.onkeydown = e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      list.querySelector('.picker-row')?.click(); // first row: create, or best match
    };

    render();
    document.body.append(sheet);
    // On touch, don't pop the keyboard over the list straight away.
    if (matchMedia('(pointer: fine)').matches) search.focus();
  });
}
