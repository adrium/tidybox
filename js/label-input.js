// Tag entry: one field holding the current tags as removable chips followed by
// the text input (a comma adds the typed tag; so do Enter and leaving the
// field; Backspace in an empty input removes the last tag), and below it one line of suggestions: tags
// added recently in this session first (in memory only, shared by all tag
// editors), then the other known tags. The suggestion line is always shown
// and has a fixed height, so focusing or adding tags doesn't shift the layout.
// When a tag is added, every tag field on the page refreshes its suggestions
// (found by selector, so removed fields simply aren't found: nothing to clean up).
//
//   const li = createLabelInput(rootEl, {
//     getLabels: () => string[],
//     setLabels: labels => void,
//     knownLabels: () => Promise<string[]> | string[],   // most used first
//   });
//   li.refresh(); li.focus(); li.commit();   // commit = add what's typed

const recent = []; // tag names, most recently added first

// Whether a mouse button / finger is down right now (see the blur handler).
let pointerDown = false;
addEventListener('pointerdown', () => { pointerDown = true; }, true);
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => { pointerDown = false; }, true);

export function createLabelInput(root, { getLabels, setLabels, knownLabels }) {
  const field = Object.assign(document.createElement('form'), { className: 'tokenfield', autocomplete: 'off' });
  const input = Object.assign(document.createElement('input'), {
    type: 'text', enterKeyHint: 'done', autocapitalize: 'none', spellcheck: false,
    placeholder: 'Tags, comma to add', ariaLabel: 'Tags, separated by commas',
  });
  const sugg = Object.assign(document.createElement('div'), { className: 'chips scroll suggestions' });
  // chips get their own wrapper (display: contents) so the input is never
  // re-inserted: moving it would blur it and close the phone keyboard
  const chips = Object.assign(document.createElement('span'), { className: 'token-chips' });
  field.append(chips, input);
  root.replaceChildren(field, sugg);
  // a tap anywhere in the field (not on a chip) goes to the input
  field.addEventListener('click', e => { if (e.target === field) input.focus(); });

  const norm = s => s.trim().toLowerCase();

  // Chips (tags and suggestions) never take the focus themselves (pointerdown is
  // cancelled). If a text field has the focus (keyboard open), a chip's click
  // moves it to this field's input, so the focus is in the field being worked
  // on, never in one scrolled away (the browser would scroll back to it).
  // Without a focused text field nothing gets focused: tapping chips doesn't
  // open the phone keyboard, and moving the focus never closes it. Focusing on
  // click, not pointerdown: only then is a touch a user action, which phones
  // require for the keyboard.
  const noFocus = e => e.preventDefault();
  const focusHere = () => {
    const a = document.activeElement;
    if (a !== input && a?.matches('input, textarea')) input.focus({ preventScroll: true });
  };

  function add(raw) {
    const labels = [...getLabels()];
    for (const part of raw.split(',')) {
      const t = norm(part);
      if (t && !labels.includes(t)) labels.push(t);
      if (t) recent.splice(0, recent.length, t, ...recent.filter(r => r !== t));
    }
    input.value = '';
    setLabels(labels);
    for (const f of document.querySelectorAll('.tokenfield')) f.refreshTags?.();
  }

  async function refresh() {
    const labels = getLabels();
    chips.replaceChildren(...labels.map(name => {
      const b = Object.assign(document.createElement('button'), {
        type: 'button', className: 'chip', title: 'Remove', textContent: name,
      });
      b.append(Object.assign(document.createElement('span'), { className: 'x', textContent: '×' }));
      b.onpointerdown = noFocus; // no blur → no rebuild mid-tap
      b.onclick = () => { focusHere(); setLabels(getLabels().filter(l => l !== name)); refresh(); };
      return b;
    }));

    const typed = norm(input.value);
    const known = [...new Set([...recent, ...await knownLabels()])];
    const list = known.filter(n => !labels.includes(n) && (!typed || n.includes(typed))).slice(0, 15);
    sugg.replaceChildren(...list.map(name => {
      const b = Object.assign(document.createElement('button'), {
        type: 'button', className: 'chip', textContent: `+ ${name}`,
      });
      b.onpointerdown = noFocus;
      b.onclick = () => { focusHere(); add(name); };
      return b;
    }));
  }

  field.refreshTags = refresh; // lets other fields trigger a refresh (see add)
  // Leaving the field keeps what was typed (chips don't take focus, so tapping
  // one doesn't count). The tag is added only after the tap/click that caused
  // the blur has completed: adding can change the field's height, which must
  // not move the button being clicked (e.g. Save) out from under the pointer.
  input.addEventListener('blur', () => {
    const later = () => setTimeout(() => { if (norm(input.value)) add(input.value); });
    if (pointerDown) {
      addEventListener('pointerup', later, { once: true });
      addEventListener('pointercancel', later, { once: true });
    } else later();
  });
  field.onsubmit = e => { e.preventDefault(); add(input.value); };
  input.onkeydown = e => {
    const labels = getLabels();
    if (e.key === 'Backspace' && !input.value && labels.length) {
      setLabels(labels.slice(0, -1));
      refresh();
    }
  };
  input.oninput = () => {
    if (input.value.includes(',')) add(input.value);
    else refresh();
  };

  return {
    input,
    refresh,
    focus: () => input.focus({ preventScroll: true }),
    commit: () => { if (norm(input.value)) add(input.value); },
    clearInput: () => { input.value = ''; },
  };
}
