// Everything that draws a screen: loading, folder, password, messages.
import { CONFIG } from './config.js';
import { h, icons, formatBytes, plural } from './dom.js';
import { previewUrl, downloadUrl, zipUrl, streamUrl, getFileInfo, getListing } from './api.js';
import { folderHref, parentPath, navigate } from './router.js';
import { createGrid } from './grid.js';
import { openLightbox } from './lightbox.js';
import { createSelection } from './selection.js';
import { isFlagged, flagCount, flagList } from './flags.js';
import { showToast } from './menu.js';
import { setHelpContext } from './help.js';

const app = () => document.getElementById('app');
const actions = () => document.getElementById('actions');

let currentGrid = null;
let currentSelection = null;
let onFlagsChange = null; // set by the folder view on screen
window.addEventListener('flags:change', (e) => onFlagsChange?.(e));

function show(...nodes) {
  onFlagsChange = null;
  currentGrid?.destroy();
  currentGrid = null;
  currentSelection?.destroy();
  currentSelection = null;
  actions().replaceChildren();
  app().replaceChildren(...nodes.filter(Boolean)); // sections may be null when not needed
}

function setTitle(text) {
  document.title = text ? `${text} · ${CONFIG.brandName}` : CONFIG.brandName;
}

// Intercepts clicks on in-gallery links so navigation doesn't reload the page.
function internalLink(href, attrs, ...children) {
  return h('a', {
    ...attrs,
    href,
    onclick: (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // allow "open in new tab"
      e.preventDefault();
      navigate(href);
    },
  }, ...children);
}

const sortByName = (a, b) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

// What the gallery shows: photos with a preview, and videos (which get a still even without one).
function mediaKind(file) {
  if (file.hidden) return null;
  if (file.type?.startsWith('image/') && file.hasPreview) return 'photo';
  if (file.type?.startsWith('video/')) return 'video';
  return null;
}

// A cover for a folder that has only subfolders: the first photo found by going into the first
// subfolder (in name order), up to a few levels deep. Costs one small listing per level, and
// only for folders that have no photos of their own.
const COVER_DEPTH = 3;
async function findCover(hash, folderPath, depth = COVER_DEPTH) {
  const listing = await getListing(hash, folderPath);
  const photo = (listing.files || []).filter((f) => mediaKind(f) === 'photo').sort(sortByName)[0];
  if (photo) return `${folderPath}${photo.name}`;
  if (depth <= 1) return null;
  const sub = (listing.folders || []).filter((f) => !f.hidden).sort(sortByName)[0];
  return sub ? findCover(hash, `${folderPath}${sub.name}/`, depth - 1) : null;
}

async function borrowCover(img, hash, folderPath) {
  img.onerror = null; // only try once
  img.style.visibility = 'hidden';
  try {
    const cover = await findCover(hash, folderPath);
    if (cover && img.isConnected) {
      img.onerror = () => img.remove();
      img.onload = () => { img.style.visibility = ''; };
      img.src = previewUrl(hash, cover, CONFIG.gridSize);
      return;
    }
  } catch { /* no cover then */ }
  img.remove();
}

export function showLoading() {
  // A few rows of mixed widths, roughly what a justified grid looks like.
  const pattern = [[2, 3, 2], [3, 2], [2, 2, 3], [3, 2]];
  const rowHeight = window.innerWidth < 600 ? 170 : 240;
  show(
    h('section', { class: 'hero' },
      h('div', { class: 'skeleton skeleton-title' }),
      h('div', { class: 'skeleton skeleton-meta' })),
    h('div', { class: 'grid-rows', 'aria-label': 'Loading photos' },
      pattern.map((row) =>
        h('div', { class: 'grid-row skeleton-row', style: `height:${rowHeight}px` },
          row.map((grow) => h('div', { class: 'skeleton', style: `flex:${grow}` }))))),
  );
}

// Video durations aren't in the folder listing, only in a per-file request. Fetch them after the
// grid is up, a few at a time, and fill in the badges as they arrive.
async function loadDurations(hash, items, grid) {
  const videos = items.map((item, index) => ({ item, index })).filter((v) => v.item.kind === 'video');
  for (let i = 0; i < videos.length; i += 4) {
    await Promise.all(videos.slice(i, i + 4).map(async ({ item, index }) => {
      try {
        const info = await getFileInfo(hash, item.path);
        item.duration = info?.metadata?.duration;
        grid.setDuration(index, item.duration);
      } catch { /* no badge; not worth an error */ }
    }));
    if (!grid.isConnected) return; // the client moved on to another folder
  }
}

/**
 * hash, path: where we are.  listing: FileBrowser's directory JSON.  info: share info JSON.
 * rootName: the share's top folder name, for the back link (may be unknown on a deep link).
 */
export function showFolder({ hash, path, listing, info, rootName }) {
  const canDownload = !info.disableDownload;
  setHelpContext({ canDownload, inShare: true }); // the help leaves out downloading if it's off
  const folders = (listing.folders || []).filter((f) => !f.hidden).sort(sortByName);
  // "photos" holds videos too: they share the grid, the lightbox and the selection.
  let photos = (listing.files || []).filter(mediaKind).sort(sortByName).map((file) => {
    const filePath = path + file.name;
    const kind = mediaKind(file);
    return {
      kind,
      name: file.name,
      path: filePath,
      gridSrc: previewUrl(hash, filePath, CONFIG.gridSize),
      lightboxSrc: previewUrl(hash, filePath, CONFIG.lightboxSize), // for videos: the poster
      streamSrc: kind === 'video' ? streamUrl(hash, filePath, file.viewToken) : null,
      downloadHref: downloadUrl(hash, filePath),
    };
  });
  const videoCount = photos.filter((p) => p.kind === 'video').length;
  const photoCount = photos.length - videoCount;

  const isRoot = path === '/';
  const title = listing.name || rootName || 'Gallery';
  setTitle(title);

  // Back link to the parent folder.
  let back = null;
  if (!isRoot) {
    const parent = parentPath(path);
    const parentName = parent === '/' ? (rootName || 'All photos') : parent.split('/').filter(Boolean).pop();
    back = internalLink(folderHref(hash, parent), { class: 'back' },
      h('span', { html: icons.back }), parentName);
  }

  const allPhotos = photos;
  const flaggedHere = () => allPhotos.filter((p) => isFlagged(hash, p.path)).length;

  // The line under the title: "2 albums · 76 photos · ⚑ 3 flagged". The flag part is a button
  // that switches to the flagged-only view.
  function metaLine(view) {
    const parts = [];
    // The flag icon sits outside the link, so the underline covers only the words and the text
    // stays on the same line as "707 photos".
    const flagIcon = () => h('span', { class: 'meta-flag-icon', html: icons.flagFilled });
    if (view === 'flagged') {
      parts.push(h('span', {}, flagIcon(), `${flaggedHere()} flagged`));
      parts.push(h('button', { type: 'button', class: 'meta-link', onclick: () => render('all') }, 'Show all'));
    } else {
      if (folders.length) parts.push(plural(folders.length, 'album'));
      if (photoCount) parts.push(plural(photoCount, 'photo'));
      if (videoCount) parts.push(plural(videoCount, 'video'));
      const n = flaggedHere();
      if (n) {
        parts.push(h('span', {}, flagIcon(),
          h('button', { type: 'button', class: 'meta-link', title: 'Show only flagged photos', onclick: () => render('flagged') }, `${n} flagged`)));
      }
    }
    if (!parts.length) return null;
    const p = h('p', { class: 'meta' });
    parts.forEach((part, i) => p.append(...(i ? [' · ', part] : [part])));
    return p;
  }

  // Flagged-only view: the button that sends the list, and the list itself to check.
  function sendPanel() {
    const total = flagCount(hash);
    if (!total) {
      return h('div', { class: 'send-panel' },
        h('p', {}, 'Nothing flagged yet. Tap the flag on a photo, or select a few and press Flag.'));
    }
    const elsewhere = total - flaggedHere();
    return h('div', { class: 'send-panel' },
      h('p', {},
        `When you’re happy with your selection, send it to ${CONFIG.photographerName}.`,
        elsewhere > 0 ? ` This includes ${elsewhere} flagged in other albums.` : ''),
      h('div', { class: 'send-actions' },
        h('button', { type: 'button', class: 'button', onclick: () => sendFlags(hash, title) },
          h('span', { html: icons.send }), `Send ${total} to ${CONFIG.photographerName}`)),
      h('details', { class: 'send-list' },
        h('summary', {}, 'Show file names'),
        h('p', {}, flagList(hash))));
  }

  const albums = folders.length
    ? h('section', { class: 'albums', 'aria-label': 'Albums' },
        folders.map((folder) => {
          const folderPath = `${path}${folder.name}/`;
          return internalLink(folderHref(hash, folderPath), { class: 'album' },
            h('img', {
              src: previewUrl(hash, folderPath, CONFIG.gridSize),
              alt: '',
              loading: 'lazy',
              draggable: 'false',
              // FileBrowser has no cover for a folder without photos of its own; borrow one from
              // its subfolders instead (or leave the dark tile).
              onerror: (e) => borrowCover(e.target, hash, folderPath),
            }),
            h('span', { class: 'album-name' }, folder.name));
        }))
    : null;

  let grid = null;
  let selection = null;
  let view = 'all';

  // Draws the folder: everything ('all'), or only the flagged items ('flagged').
  function render(newView) {
    view = newView;
    photos = view === 'flagged' ? allPhotos.filter((p) => isFlagged(hash, p.path)) : allPhotos;
    photos.forEach((p) => { p.flagged = isFlagged(hash, p.path); });

    const hero = h('section', { class: 'hero' },
      back,
      h('h1', { class: 'title' }, title),
      metaLine(view));

    grid = null;
    selection = null;
    if (photos.length) {
      // The grid reports clicks and menu gestures; the selection (created below) decides what
      // they mean.
      grid = createGrid(photos, {
        onClick: (index) => selection.click(index),
        onMenu: (index, x, y) => selection.menu(index, x, y),
      });
    }

    const empty = view === 'all' && !folders.length && !photos.length
      ? h('div', { class: 'message' },
          h('h1', {}, 'Nothing here yet'),
          h('p', {}, 'This folder is empty. If you were expecting photos, please check back a little later.'))
      : null;

    // Also tears down the previous grid, selection and buttons.
    show(hero, view === 'flagged' ? sendPanel() : albums, grid, empty);
    onFlagsChange = refreshFlags;

    // Top-right buttons. While selecting, selection.js swaps this group for its own.
    const normalActions = h('div', { class: 'actions-group' });
    actions().append(normalActions);
    if (photos.length) {
      normalActions.append(
        h('button', { type: 'button', class: 'button secondary', onclick: () => selection.start() }, 'Select'));
    }
    if (canDownload && view === 'all' && (photos.length || folders.length)) {
      normalActions.append(
        h('a', { class: 'button', href: zipUrl(hash, path), download: true, title: 'Download everything in this folder as a zip file' },
          h('span', { html: icons.download }),
          'Download all',
          listing.size ? h('span', { class: 'size' }, formatBytes(listing.size)) : null));
    }

    if (grid) {
      const shown = photos;
      const thisGrid = grid;
      selection = createSelection({
        photos: shown,
        grid: thisGrid,
        hash,
        canDownload,
        actionsEl: actions(),
        normalActions,
        onOpen: (index) => openLightbox({ photos: shown, index, grid: thisGrid, hash, canDownload }),
      });
      if (videoCount) loadDurations(hash, shown, thisGrid);
    }
    currentGrid = grid;
    currentSelection = selection;
  }

  // Flags changed (grid menu, lightbox or selection): update badges and counts in place. The
  // flagged-only view keeps an unflagged photo on screen until it is drawn again, so the grid
  // doesn't jump while the client is reviewing.
  function refreshFlags(e) {
    if (e.detail.hash !== hash) return;
    photos.forEach((p, i) => {
      p.flagged = isFlagged(hash, p.path);
      grid?.setFlagged(i, p.flagged);
    });
    const hero = app().querySelector('.hero');
    const oldMeta = hero?.querySelector('.meta');
    const newMeta = metaLine(view);
    if (oldMeta && newMeta) oldMeta.replaceWith(newMeta);
    else if (newMeta) hero?.append(newMeta);
    else oldMeta?.remove();
    if (view === 'flagged') app().querySelector('.send-panel')?.replaceWith(sendPanel());
  }

  render('all');
}

// Opens the phone's share sheet (WhatsApp, Mail, …) with the flagged file names. Where there is
// no share sheet (most computers), copies them to the clipboard instead.
async function sendFlags(hash, title) {
  const n = flagCount(hash);
  const text = `${title}: ${plural(n, 'photo')} to edit\n${flagList(hash)}`;
  const isPhone = window.matchMedia('(pointer: coarse)').matches;
  if (navigator.share && isPhone) {
    try {
      await navigator.share({ title: `Photos to edit: ${title}`, text });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return; // the client closed the share sheet
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast(`Copied ${plural(n, 'file name')}. Paste them in a message to ${CONFIG.photographerName}.`);
  } catch {
    // No clipboard access: open the list so it can be copied by hand.
    const details = app().querySelector('.send-list');
    if (details) details.open = true;
    showToast(`Copy the file names below and send them to ${CONFIG.photographerName}.`);
  }
}

export function showPassword({ wrong, onSubmit }) {
  setTitle('Password required');
  const input = h('input', {
    type: 'password',
    name: 'password',
    autocomplete: 'current-password',
    placeholder: 'Password',
    required: true,
    'aria-label': 'Password',
  });
  const error = h('p', { class: 'form-error', role: 'alert' },
    wrong ? 'That password didn’t work. Please try again.' : '');
  const form = h('form', {
    class: 'password-form',
    onsubmit: (e) => {
      e.preventDefault();
      if (input.value) onSubmit(input.value);
    },
  }, input, error, h('button', { class: 'button', type: 'submit' }, 'View photos'));

  show(h('div', { class: 'message' },
    h('h1', {}, 'This gallery is private'),
    h('p', {}, 'Enter the password you received with the link.'),
    form));
  input.focus();
}

export function showMessage({ title, text, retry }) {
  setTitle(title);
  show(h('div', { class: 'message' },
    h('h1', {}, title),
    h('p', {}, text),
    retry ? h('button', { class: 'button secondary', onclick: retry }, 'Try again') : null));
}
