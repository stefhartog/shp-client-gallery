// Right-click / long-press menu on grid tiles, and selecting several items to flag or download.
//
// While selecting, the top bar's normal buttons are swapped for
// "✕ · N selected · Flag · Download" (Download only when the share allows downloads).
import { h, icons } from './dom.js';
import { zipUrl } from './api.js';
import { downloadZip } from './zipsheet.js';
import { openMenu, startDownload, showToast as showMessage } from './menu.js';
import { isFlagged, setFlagged, toggleFlag } from './flags.js';

// Nginx refuses request lines over ~8 KB by default; stay well under that.
const MAX_URL_LENGTH = 7000;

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

  const count = h('span', { class: 'sel-count', 'aria-live': 'polite' });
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

  function update() {
    count.textContent = `${selected.size} selected`;
    flagBtn.disabled = selected.size === 0;
    flagLabel.textContent = allSelectedFlagged() ? 'Unflag' : 'Flag';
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
    if (selected.has(index)) selected.delete(index);
    else selected.add(index);
    grid.setSelected(index, selected.has(index));
    update();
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
    if (chosen.length === 1) {
      startDownload(chosen[0].downloadHref);
    } else {
      const href = zipUrl(hash, chosen.map((p) => p.path));
      if (href.length > MAX_URL_LENGTH) {
        showMessage('Too many for one zip. Select fewer, or use Download all.');
        return;
      }
      const size = chosen.reduce((sum, p) => sum + (p.size || 0), 0);
      downloadZip({ href, size, title: `Download ${chosen.length} photos`, what: `the ${chosen.length} photos you selected`, tip: false });
    }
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
