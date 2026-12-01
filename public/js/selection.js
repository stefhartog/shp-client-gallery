// Right-click / long-press menu on grid tiles, and selecting several items to flag or download.
//
// While selecting, the top bar's normal buttons are swapped for
// "✕ · N selected (size of limit) · Flag · Download" (Download only when the share allows
// downloads). A selection downloads as separate files, up to CONFIG.selectionMaxBytes.
import { CONFIG } from './config.js';
import { h, icons, formatBytes } from './dom.js';
import { openMenu, startDownload, showToast as showMessage } from './menu.js';
import { isFlagged, setFlagged, toggleFlag } from './flags.js';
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

  // ---- Top bar while selecting -----------------------------------------------------------

  const countN = h('span');
  const countSize = h('span', { class: 'sel-size' });
  const count = h('span', { class: 'sel-count', 'aria-live': 'polite' }, countN, canDownload ? countSize : null);
  const flagLabel = h('span', {}, 'Flag');
  const flagBtn = h('button', { type: 'button', class: 'button secondary', onclick: flagSelected },
    h('span', { html: icons.flag }), flagLabel);
  const downloadBtn = canDownload
    ? h('button', { type: 'button', class: 'button', onclick: downloadSelected },
        h('span', { html: icons.download }), h('span', { class: 'label-long' }, 'Download'))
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
  const overLimit = () => selectedBytes() > CONFIG.selectionMaxBytes;

  function update() {
    countN.textContent = `${selected.size} selected`;
    // Live size against the download limit, e.g. "34 of 100 MB".
    const bytes = selectedBytes();
    const max = formatBytes(CONFIG.selectionMaxBytes);
    countSize.textContent = bytes ? `${formatBytes(bytes).replace(/ \S+$/, (u) => (max.endsWith(u) ? '' : u))} of ${max}` : `up to ${max}`;
    countSize.classList.toggle('is-over', bytes > CONFIG.selectionMaxBytes);
    flagBtn.disabled = selected.size === 0;
    flagLabel.textContent = allSelectedFlagged() ? 'Unflag' : 'Flag';
    if (downloadBtn) downloadBtn.classList.toggle('is-over', overLimit());
    if (downloadBtn) downloadBtn.disabled = selected.size === 0;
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
    for (const i of selected) grid.setSelected(i, false);
    selected.clear();
    grid.setSelecting(false);
    selectActions.hidden = true;
    normalActions.hidden = false;
    document.body.classList.remove('is-selecting');
  }

  function toggle(index) {
    const wasOver = overLimit();
    if (selected.has(index)) selected.delete(index);
    else selected.add(index);
    grid.setSelected(index, selected.has(index));
    update();
    if (canDownload && overLimit() && !wasOver) {
      showMessage(`More than ${formatBytes(CONFIG.selectionMaxBytes)}: fine for flagging, too much to download at once.`);
    }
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
      showMessage(`Up to ${formatBytes(CONFIG.selectionMaxBytes)} at a time. Deselect a few, or use Download all for everything.`);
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
    // A normal tap: open the item, or toggle it while selecting.
    click(index) {
      if (selecting) toggle(index);
      else onOpen(index);
    },
    menu(index, x, y) {
      const photo = photos[index];
      const flagged = isFlagged(hash, photo.path);
      const isSelected = selecting && selected.has(index);
      openMenu({
        title: photo.name,
        x,
        y,
        items: [
          { label: 'Open', icon: icons.expand, action: () => onOpen(index) },
          { label: flagged ? 'Unflag' : 'Flag for editing', icon: flagged ? icons.flagFilled : icons.flag, action: () => toggleFlag(hash, photo.path) },
          canDownload && { label: 'Download original', icon: icons.download, action: () => startDownload(photo.downloadHref) },
          ...(extraItems ? extraItems(photo, x, y) : []),
          {
            label: isSelected ? 'Deselect' : 'Select',
            icon: icons.check,
            action: () => { start(); toggle(index); },
          },
        ].filter(Boolean),
      });
    },
    start,
    destroy() {
      document.body.classList.remove('is-selecting');
      document.removeEventListener('keydown', onKey);
    },
  };
}
