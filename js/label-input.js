// Tag entry: current tags as removable chips, a text field (Enter or comma
// adds), and suggestions from tags already in use.
//
//   const li = createLabelInput(rootEl, {
//     getLabels: () => string[],
//     setLabels: labels => void,
//     knownLabels: () => Promise<string[]> | string[],   // most used first
//   });
//   li.refresh(); li.focus(); li.commit();   // commit = add what's typed

export function createLabelInput(root, { getLabels, setLabels, knownLabels }) {
  const chips = Object.assign(document.createElement('div'), { className: 'chips' });
  const form = Object.assign(document.createElement('form'), { className: 'label-form', autocomplete: 'off' });
  const input = Object.assign(document.createElement('input'), {
    type: 'text', placeholder: 'Add tag, press Enter', enterKeyHint: 'done',
    autocapitalize: 'none', spellcheck: false,
  });
  const sugg = Object.assign(document.createElement('div'), { className: 'chips scroll suggestions' });
  form.append(input);
  root.replaceChildren(chips, form, sugg);

  const norm = s => s.trim().toLowerCase();

  function add(raw) {
    const labels = [...getLabels()];
    for (const part of raw.split(',')) {
      const t = norm(part);
      if (t && !labels.includes(t)) labels.push(t);
    }
    input.value = '';
    setLabels(labels);
    refresh();
  }

  async function refresh() {
    const labels = getLabels();
    chips.replaceChildren(...labels.map(name => {
      const b = Object.assign(document.createElement('button'), {
        type: 'button', className: 'chip', title: 'Remove', textContent: name,
      });
      b.append(Object.assign(document.createElement('span'), { className: 'x', textContent: '×' }));
      b.onclick = () => { setLabels(getLabels().filter(l => l !== name)); refresh(); };
      return b;
    }));

    const typed = norm(input.value);
    const known = await knownLabels();
    const list = known.filter(n => !labels.includes(n) && (!typed || n.includes(typed))).slice(0, 15);
    sugg.replaceChildren(...list.map(name => {
      const b = Object.assign(document.createElement('button'), {
        type: 'button', className: 'chip', textContent: `+ ${name}`,
      });
      // pointerdown + preventDefault keeps the keyboard open on phones
      b.onpointerdown = e => e.preventDefault();
      b.onclick = () => add(name);
      return b;
    }));
  }

  form.onsubmit = e => { e.preventDefault(); add(input.value); };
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
