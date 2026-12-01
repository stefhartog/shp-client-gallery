// Selecting grid items to flag or download, and the menu for a selection.
//
// Touch: hold a photo and it's selected (selection mode starts); keep holding and drag to select
// everything between the first photo and the finger. Flag and Download are in the top bar, as in
// Google Photos or the phone's own gallery: no popup. Admin mode is the exception: lifting the
// finger after a single hold (no drag) opens a menu with the admin items (Share link, cover, …).
// Computers: right-click opens that menu for the photo; Shift-click selects a range while
// selecting.
//
// While selecting, the top bar's normal buttons are swapped for
// "✕ · N selected (size of limit) · Flag · Download" (Download only when the share allows
// downloads). A selection downloads as separate files, up to CONFIG.selectionMaxBytes.
import { CONFIG } from './config.js';
import { h, icons, formatBytes, plural } from './dom.js';
import { openMenu, showToast as showMessage } from './menu.js';
import { isFlagged, setFlagged } from './flags.js';
import { saveFiles } from './savefiles.js';

/**
 * photos: the folder's items ({ name, path, downloadHref, ... })
 * grid: the element from createGrid
 * actionsEl: the top bar's button area; normalActions: the group shown when not selecting
 * onOpen(index): open the lightbox
 */
export function createSelection({ photos, grid, hash, canDownload, onOpen, actionsEl, normalActions, extraItems = null }) {
  const selected = new Set();
  let selecting = false;
  let anchor = null;      // where the current hold-and-drag started
  let base = null;        // what was selected before it; a drag adds its range to this
  let soloHold = false;   // admin: this hold started the selection; dismissing its menu undoes it
  let lastClicked = null; // for Shift-click ranges

  // ---- Top bar while selecting -----------------------------------------------------------

  const countN = h('span');
  const countSize = h('span', { class: 'sel-size' });
  const count = h('span', { class: 'sel-count', 'aria-live': 'polite' }, countN, canDownload ? countSize : null);
  const flagLabel = h('span', {}, 'Flag');
  const flagBtn = h('button', { type: 'button', class: 'button secondary', onclick: flagSelected },
    h('span', { html: icons.flag }), flagLabel);
  // "Download 12": separate files, so the number (not "zip"). Computers have room for
  // "Download 12 files"; phones drop "files" (gallery.css), "12 selected" sits right next to it.
  const downloadN = h('span');
  const downloadFiles = h('span', { class: 'label-files' });
  const downloadBtn = canDownload
    ? h('button', { type: 'button', class: 'button', onclick: downloadSelected },
        h('span', { html: icons.download }), h('span', {}, 'Download', downloadN, downloadFiles))
    : null;
  const selectActions = h('div', { class: 'actions-group selecting', hidden: true },
    h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Stop selecting', onclick: () => stop(), html: icons.close }),
    count,
    flagBtn,
    downloadBtn);
  actionsEl.append(selectActions);

  const allSelectedFlagged = () =>
    selected.size > 0 && [...selected].every((i) => isFlagged(hash, photos[i].path));

  const selectedBytes = () => [...selected].reduce((sum, i) => sum + (photos[i].size || 0), 0);
  // The limit is for several files at once: a single file always downloads (as in the lightbox).
  const overLimit = () => selected.size > 1 && selectedBytes() > CONFIG.selectionMaxBytes;

  function update() {
    countN.textContent = `${selected.size} selected`;
    // Live size against the download limit, e.g. "34 of 100 MB".
    const bytes = selectedBytes();
    const max = formatBytes(CONFIG.selectionMaxBytes);
    if (!bytes) countSize.textContent = `up to ${max}`;
    else if (selected.size === 1 && bytes > CONFIG.selectionMaxBytes) countSize.textContent = formatBytes(bytes); // one big file: fine
    else countSize.textContent = `${formatBytes(bytes).replace(/ \S+$/, (u) => (max.endsWith(u) ? '' : u))} of ${max}`;
    countSize.classList.toggle('is-over', overLimit());
    flagBtn.disabled = selected.size === 0;
    flagLabel.textContent = allSelectedFlagged() ? 'Unflag' : 'Flag';
    if (downloadBtn) downloadBtn.classList.toggle('is-over', overLimit());
    if (downloadBtn) downloadBtn.disabled = selected.size === 0;
    downloadN.textContent = selected.size ? ` ${selected.size}` : '';
    downloadFiles.textContent = selected.size ? (selected.size === 1 ? ' file' : ' files') : '';
  }

  function start() {
    if (selecting) return;
    selecting = true;
    grid.setSelecting(true);
    normalActions.hidden = true;
    selectActions.hidden = false;
    document.body.classList.add('is-selecting');
    update();
  }

  function stop() {
    selecting = false;
    anchor = base = lastClicked = null;
    soloHold = false;
    for (const i of selected) grid.setSelected(i, false);
    selected.clear();
    grid.setSelecting(false);
    selectActions.hidden = true;
    normalActions.hidden = false;
    document.body.classList.remove('is-selecting');
  }

  // Make `next` the selection, touching only the tiles that change.
  function setSelection(next) {
    const wasOver = overLimit();
    for (const i of selected) if (!next.has(i)) grid.setSelected(i, false);
    for (const i of next) if (!selected.has(i)) grid.setSelected(i, true);
    selected.clear();
    for (const i of next) selected.add(i);
    update();
    if (canDownload && overLimit() && !wasOver) {
      showMessage(`More than ${formatBytes(CONFIG.selectionMaxBytes)}: fine for flagging, too much to download at once.`);
    }
  }

  const range = (a, b) => {
    const out = [];
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.push(i);
    return out;
  };

  // ---- Hold, drag, menu ----------------------------------------------------------------

  function holdStart(index) {
    soloHold = !selecting;
    start();
    base = new Set(selected).add(index);
    anchor = index;
    lastClicked = index;
    setSelection(new Set(base));
  }

  function dragTo(index) {
    if (anchor === null) return;
    soloHold = false; // a drag's selection survives a dismissed menu
    setSelection(new Set([...base, ...range(anchor, index)]));
    lastClicked = index;
  }

  function holdEnd(x, y) {
    anchor = base = null;
    // Clients: nothing pops up, the top bar has the actions. Admin: a single hold (no drag)
    // opens the menu with the admin items.
    if (extraItems && soloHold) selectionMenu(x, y);
    else soloHold = false;
  }

  function holdCancel() {
    anchor = base = null;
    soloHold = false; // the photo stays selected; ✕ in the top bar ends selecting
  }

  function selectionMenu(x, y) {
    const chosen = selectedPhotos();
    if (!chosen.length) return;
    const single = chosen.length === 1 ? chosen[0] : null;
    const noun = chosen.some((p) => p.kind === 'video') ? 'file' : 'photo';
    const flagged = allSelectedFlagged();
    const bytes = selectedBytes();
    const max = formatBytes(CONFIG.selectionMaxBytes);
    // Admin items (single photo): afterwards, end a selection that only this hold started.
    const extras = single && extraItems
      ? extraItems(single, x, y).map((item) => ({ ...item, action: () => { item.action(); if (soloHold) stop(); } }))
      : [];
    openMenu({
      title: single ? single.name : `${chosen.length} selected`,
      x,
      y,
      items: [
        {
          label: single ? (flagged ? 'Unflag' : 'Flag for editing') : `${flagged ? 'Unflag' : 'Flag'} ${plural(chosen.length, noun)}`,
          icon: flagged ? icons.flagFilled : icons.flag,
          action: flagSelected,
        },
        canDownload && (overLimit()
          ? { label: `Download: ${formatBytes(bytes)}, over the ${max} limit`, icon: icons.download, disabled: true, action: () => {} }
          : { label: single ? 'Download original' : `Download ${plural(chosen.length, noun)} · ${formatBytes(bytes)}`, icon: icons.download, action: downloadSelected }),
        ...extras,
        { label: 'Adjust selection', icon: icons.check, action: () => { soloHold = false; } },
      ].filter(Boolean),
      // Tapped elsewhere: undo a selection that only this hold made; keep a dragged one.
      onClose: (picked) => { if (!picked && soloHold) stop(); },
    });
  }

  function toggle(index) {
    const next = new Set(selected);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    setSelection(next);
  }

  // Selected items in shooting order, not in the order they were tapped.
  const selectedPhotos = () => [...selected].sort((a, b) => a - b).map((i) => photos[i]);

  function flagSelected() {
    const chosen = selectedPhotos();
    if (!chosen.length) return;
    const on = !allSelectedFlagged(); // all already flagged → this button unflags them
    setFlagged(hash, chosen.map((p) => p.path), on);
    showMessage(on ? `Flagged ${chosen.length} for editing` : `Unflagged ${chosen.length}`);
    stop();
  }

  function downloadSelected() {
    const chosen = selectedPhotos();
    if (!chosen.length) return;
    if (overLimit()) {
      showMessage(`Up to ${formatBytes(CONFIG.selectionMaxBytes)} at a time. Deselect a few, or download big videos on their own.`);
      return;
    }
    saveFiles(chosen);
    stop();
  }

  const onKey = (e) => {
    // The lightbox handles its own Escape.
    if (e.key === 'Escape' && selecting && !document.querySelector('.pswp')) stop();
  };
  document.addEventListener('keydown', onKey);

  return {
    // A normal tap: open the item, or toggle it while selecting (Shift-click: the whole range).
    click(index, event) {
      if (!selecting) {
        onOpen(index);
        return;
      }
      if (event?.shiftKey && lastClicked !== null) setSelection(new Set([...selected, ...range(lastClicked, index)]));
      else toggle(index);
      lastClicked = index;
    },
    // Right-click on a computer: select the photo and open the menu for the selection
    // (dismissing it undoes a selection the right-click started).
    menu(index, x, y) {
      if (!selected.has(index)) holdStart(index);
      else soloHold = false;
      anchor = base = null;
      selectionMenu(x, y);
    },
    holdStart,
    dragTo,
    holdEnd,
    holdCancel,
    start,
    destroy() {
      document.body.classList.remove('is-selecting');
      document.removeEventListener('keydown', onKey);
    },
  };
}
