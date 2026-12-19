// Full-screen sheet for choosing an item's container.
//
//   const result = await pickContainer({ store, currentId, excludeIds, displayName, imageEl, allowNone });
//   imageEl(item, className) → element showing the item's image or a placeholder
//   result === undefined      → cancelled, change nothing
//   result === null           → "No container"
//   result === { id, created }→ chosen (created: true if made here from a name)
//
// Any item can be a container. Without a search the list shows "No container",
// the current container, the 4 last chosen ones, a thick line, then the other
// items holding something. A search shows "Create …", then every match. Both lists
// use one order: items holding something, fewest inside first (more likely to
// have room); then empty ones, those without a picture first (made as
// containers by name); ties: newest first. `excludeIds` hide those items and everything inside them (an
// item can't go into itself). allowNone: false hides the "No container" row.
// currentId: the container now (✓), null = none (✓ on "No container"),
// undefined = unknown or mixed (no ✓).

const RECENT_SHOWN = 4;
const group = it => (it.itemCount > 0 ? 0 : it.hasImage ? 2 : 1); // holding something, empty without picture, empty with picture
let recent = []; // last chosen container ids, newest first; this session only (a restart starts fresh)
function rememberContainer(id) {
  if (id) recent = [id, ...recent.filter(x => x !== id)].slice(0, RECENT_SHOWN + 1); // +1: the current one isn't shown twice
}

const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

export async function pickContainer({ store, currentId, excludeIds = [], displayName, imageEl, allowNone = true }) {
  const all = await store.listItems();

  // hide excludeIds and their descendants
  const hidden = new Set();
  if (excludeIds.length) {
    const children = new Map();
    for (const it of all) if (it.containerId) {
      (children.get(it.containerId) ?? children.set(it.containerId, []).get(it.containerId)).push(it.id);
    }
    const stack = [...excludeIds];
    while (stack.length) {
      const id = stack.pop();
      if (hidden.has(id)) continue;
      hidden.add(id);
      stack.push(...(children.get(id) || []));
    }
  }
  const candidates = all
    .filter(it => !hidden.has(it.id))
    .sort((a, b) => group(a) - group(b) || a.itemCount - b.itemCount || b.createdAt - a.createdAt);
  const byId = new Map(candidates.map(it => [it.id, it]));
  const current = byId.get(currentId);
  const recentShown = recent.filter(id => id !== currentId && byId.has(id)).slice(0, RECENT_SHOWN).map(id => byId.get(id));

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

    let exact = null; // container named exactly like the search

    function render() {
      const q = search.value.trim().toLowerCase();
      exact = q ? candidates.find(it => displayName(it).toLowerCase() === q) : null;
      const rows = [];
      let items;
      if (q) { // "Create …" always offered, even when a container already has this name
        rows.push(row([el('span', { className: 'picker-thumb add', textContent: '+' }),
          el('span', { className: 'picker-text' },
            el('strong', { textContent: `Create “${search.value.trim()}”` }),
            el('small', { textContent: 'New container, name only; add a photo later' }))],
          () => create(search.value.trim()), 'create'));
        items = candidates.filter(it => displayName(it).toLowerCase().includes(q) || it.labels.some(l => l.includes(q)));
      } else {
        const none = currentId === null;
        if (allowNone) rows.push(row([el('span', { className: 'picker-thumb none', textContent: '∅' }),
          el('span', { className: 'picker-text' }, el('strong', { textContent: 'No container' })),
          none ? el('span', { className: 'picker-check', textContent: '✓' }) : ''],
          () => close(null), none ? 'current' : ''));
        const top = [current, ...recentShown].filter(Boolean);
        rows.push(...top.map(itemRow));
        items = candidates.filter(it => it.itemCount > 0 && !top.includes(it)); // not again what's shown above
        if (rows.length && items.length) rows.push(el('li', { className: 'picker-divider', role: 'separator' }));
      }
      rows.push(...items.slice(0, 200).map(itemRow));
      if (!rows.length) rows.push(el('li', { className: 'picker-empty', textContent: 'Type a name to create a container.' }));
      list.replaceChildren(...rows);
    }

    function itemRow(it) {
      const meta = [it.itemCount ? `${it.itemCount} inside` : '', it.labels.join(', ')].filter(Boolean).join(' · ');
      return row([imageEl(it, 'picker-thumb'),
        el('span', { className: 'picker-text' },
          el('strong', { textContent: displayName(it) }),
          el('small', { textContent: meta })),
        it.id === currentId ? el('span', { className: 'picker-check', textContent: '✓' }) : ''],
        () => close({ id: it.id, created: false }),
        it.id === currentId ? 'current' : '');
    }

    search.oninput = render;
    search.onkeydown = e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      // an existing container with exactly this name wins over creating a duplicate
      if (exact) close({ id: exact.id, created: false });
      else list.querySelector('.picker-row')?.click(); // first row: create, or best match
    };

    render();
    document.body.append(sheet);
    // On touch, don't pop the keyboard over the list straight away.
    if (matchMedia('(pointer: fine)').matches) search.focus();
  });
}
