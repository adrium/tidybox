// Modal choice dialog.
//
//   const choice = await showDialog({
//     title: 'Delete “Box”?',
//     message: 'It contains 3 items.',
//     actions: [
//       { label: 'Unpack items', value: 'unpack', note: 'They stay, without a container' },
//       { label: 'Delete items too', value: 'delete', danger: true, disabled: true, note: 'Not possible: …' },
//     ],
//   });
//   // → the chosen action's value, or null for Cancel / tap outside / Escape / navigation
//
// A Cancel button is always added at the end.

const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

export function showDialog({ title, message = '', actions }) {
  return new Promise(resolve => {
    const buttons = actions.map(a => el('button', {
      type: 'button',
      className: `dlg-action${a.danger ? ' danger' : ''}`,
      disabled: !!a.disabled,
      onclick: () => close(a.value),
    }, el('span', { className: 'dlg-label', textContent: a.label }),
       ...(a.note ? [el('small', { textContent: a.note })] : [])));
    const cancel = el('button', { type: 'button', className: 'dlg-action cancel', textContent: 'Cancel', onclick: () => close(null) });

    const box = el('div', { className: 'dlg', role: 'dialog', ariaModal: 'true' },
      el('h2', { textContent: title }),
      ...(message ? [el('p', { textContent: message })] : []),
      el('div', { className: 'dlg-actions' }, ...buttons, cancel));
    const backdrop = el('div', { className: 'dlg-backdrop' }, box);
    backdrop.addEventListener('click', e => { if (e.target === backdrop) close(null); });

    const onKey = e => { if (e.key === 'Escape') close(null); };
    const onHash = () => close(null); // Android back / navigation
    function close(value) {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('hashchange', onHash);
      backdrop.remove();
      resolve(value);
    }
    document.addEventListener('keydown', onKey);
    window.addEventListener('hashchange', onHash);

    document.body.append(backdrop);
    cancel.focus({ preventScroll: true }); // safe default: Enter never deletes
  });
}
