// Everything that draws a screen: loading, folder, password, messages.
import { CONFIG, IS_WEBSITE } from './config.js';
import { h, icons, formatBytes, plural } from './dom.js';
import { previewUrl, fbPreviewUrl, isPortfolio, lightboxLongEdge, downloadUrl, zipUrl, deliveryZips, checkedDeliveryZips, shareExpiry, albumMedia, takenAt, deliveryCover, deliverySubfolders, deliveryStatus, getSharesFor, streamUrl, websiteVideoUrl, getFileInfo, getListing, isAdmin, getCover, setCover, clearCover, saveOrder } from './api.js';
import { folderHref, parentPath, navigate } from './router.js';
import { createGrid, createSplitGrid } from './grid.js';
import { openLightbox } from './lightbox.js';
import { createSelection } from './selection.js';
import { isFlagged, flagCount, flagList } from './flags.js';
import { showToast, openMenu, startDownload } from './menu.js';
import { downloadZip } from './zipsheet.js';
import { isTouchDevice } from './device.js';
import { applyOrder, openArrange } from './arrange.js';
import { sortByName, fixCounter, byDateTaken } from './order.js';
import { homeIntro, pageIntro, pageVideos, pageButton, siteText, wideCard, textCard, sortCards, showSiteMenu } from './site.js';
import { watchMenuGesture } from './gestures.js';
import { shareLink, removeShareLinks, preparePreviews } from './admin.js';
import { setHelpContext } from './help.js';
import { splitFolderName } from './names.js';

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

// "Expires in 12 days" (the exact date and time on hover). The last week stands out a little, so
// nobody misses it. null when the link never expires (or we don't know).
function expiryText(date) {
  if (!date) return null;
  const days = Math.floor((startOfDay(date) - startOfDay(new Date())) / 86_400_000);
  const when = days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
  return h('span', {
    class: `meta-expiry${days < 7 ? ' is-soon' : ''}`,
    title: `Available until ${date.toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })}`,
  }, `Expires ${when}`);
}
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());


// Photos and videos by the time they were created on the server, when CONFIG.mediaOrder asks
// for it. Same time, or no time: by name.
const createdAt = (f) => { const t = Date.parse(f.created); return Number.isNaN(t) ? Infinity : t; };
const byCreated = (a, b) => (createdAt(a) - createdAt(b)) || sortByName(a, b);

// What the gallery shows: photos with a preview, and videos (which get a still even without one).
function mediaKind(file) {
  if (file.hidden) return null;
  if (file.type?.startsWith('image/') && file.hasPreview) return 'photo';
  if (file.type?.startsWith('video/')) return 'video';
  return null;
}

// A folder that has only subfolders shows the cover chosen for one of them: the first, in name
// order, that has one. As a path from folderPath ("Sub/SHP04821.jpg"), or null if none has.
async function chosenBelow(hash, folderPath, names) {
  for (const name of names) {
    const chosen = await getCover(hash, `${folderPath}${name}/`);
    if (chosen) return `${name}/${chosen}`;
  }
  return null;
}

// A cover for a folder that has only subfolders: a cover chosen for one of them, else the first
// photo found by going into the first subfolder (in name order), up to a few levels deep. Costs a
// few small requests, and only for folders that have no photos of their own.
// useChosen false: skip the chosen ones (the photo it pointed to turned out to be gone).
const COVER_DEPTH = 3;
async function findCover(hash, folderPath, useChosen, depth = COVER_DEPTH) {
  const listing = await getListing(hash, folderPath);
  const photo = (listing.files || []).filter((f) => mediaKind(f) === 'photo').sort(sortByName)[0];
  if (photo) return { path: `${folderPath}${photo.name}`, modified: photo.modified };
  if (depth <= 1) return null;
  const subs = (listing.folders || []).filter((f) => !f.hidden).sort(sortByName);
  const chosen = useChosen && await chosenBelow(hash, folderPath, subs.map((f) => f.name));
  if (chosen) return { path: folderPath + chosen, chosen: true };
  return subs.length ? findCover(hash, `${folderPath}${subs[0].name}/`, useChosen, depth - 1) : null;
}

async function borrowCover(img, hash, folderPath, useChosen = true) {
  img.onerror = null; // only try once
  img.style.visibility = 'hidden';
  try {
    const cover = await findCover(hash, folderPath, useChosen);
    if (cover && img.isConnected) {
      img.onerror = () => (cover.chosen ? borrowCover(img, hash, folderPath, false) : img.remove());
      img.onload = () => { img.style.visibility = ''; };
      img.src = previewUrl(hash, cover.path, CONFIG.gridSize, cover.modified);
      return;
    }
  } catch { /* no cover then */ }
  img.remove();
}

// An album tile's picture: the cover chosen in admin mode if there is one, else FileBrowser's
// folder preview (its first photo), else one borrowed from a subfolder (findCover), else the dark
// tile.
// Shares on R2 use the same photo's sharpened R2 preview instead (deliveryCover), falling back to
// the above if that fails.
// wide: shown across the page (the website's trips) instead of as an album tile.
function albumCover(hash, folderPath, modified, wide = false) {
  const img = h('img', { alt: '', loading: 'lazy', draggable: 'false' });
  const folderPreview = () => {
    // FileBrowser has no cover for a folder without photos of its own; borrow one from its
    // subfolders instead.
    img.onerror = () => borrowCover(img, hash, folderPath);
    img.src = previewUrl(hash, folderPath, CONFIG.gridSize, modified); // changes when the folder does
  };
  const chosenPreview = (name) => {
    img.onerror = folderPreview; // the chosen photo was removed or renamed
    img.src = previewUrl(hash, folderPath + name, CONFIG.gridSize);
  };
  getCover(hash, folderPath).then(async (name) => {
    let published = deliveryCover(hash, folderPath, name);
    if (!name) {
      const subs = deliverySubfolders(hash, folderPath).sort((a, b) => sortByName({ name: a }, { name: b }));
      const below = await chosenBelow(hash, folderPath, subs);
      if (below) published = deliveryCover(hash, folderPath, below) || published;
    }
    if (published) {
      img.onerror = () => {
        img.removeAttribute('srcset'); // or it would keep overriding the fallback's src
        if (name) chosenPreview(name); else folderPreview();
      };
      const grid = previewUrl(hash, published.path, CONFIG.gridSize, published.modified);
      // A cover is shown bigger than a grid photo (up to ~370 pt wide, ~740 px on a sharp screen), so
      // offer the 1600 px lightbox preview too and let the browser pick the smallest that's sharp on
      // this screen. Widths are for a portrait cover; sizes follows .albums in gallery.css (2, 3 or 4
      // per row, page at most 1200 px wide).
      const edge = lightboxLongEdge(hash, published.path, published.modified);
      if (edge > CONFIG.lightboxLongEdge) {
        img.sizes = wide ? '(min-width: 784px) 720px, 100vw' : '(min-width: 1100px) min(24vw, 280px), (min-width: 700px) 32vw, 48vw';
        img.srcset = `${grid} ${Math.round(CONFIG.deliveryLongEdge.grid * 2 / 3)}w, `
          + `${previewUrl(hash, published.path, CONFIG.lightboxSize, published.modified)} ${Math.round(edge * 2 / 3)}w`;
      }
      img.src = grid;
    } else if (name) {
      chosenPreview(name);
    } else {
      folderPreview();
    }
  });
  return img;
}

// An album tile shows its cover with two more photos from the album stacked behind it, so it reads
// as "more inside" and can't be mistaken for a single photo. The two come from about a third and
// two thirds of the way through (shooting order), from the R2 manifest; video stills if the album
// has too few photos. Without a manifest (not on R2 yet, admin mode) plain cards stand in for them.
const isVideoPath = (p) => /\.(mp4|m4v|mov)$/i.test(p);
function albumPicture(hash, folderPath, modified) {
  const cover = albumCover(hash, folderPath, modified);
  const all = albumMedia(hash, folderPath) || [];
  const photos = all.filter((m) => !isVideoPath(m.path));
  const media = photos.length >= 3 ? photos : all;
  const step = Math.floor(media.length / 3);
  const picks = media.length >= 3 ? [media[2 * step], media[step]] : [];
  const back = (m) => (m
    ? h('img', { alt: '', loading: 'lazy', draggable: 'false', src: previewUrl(hash, m.path, CONFIG.gridSize, m.modified) })
    : h('span', { class: 'album-card' }));
  return h('span', { class: 'album-pile' }, back(picks[0]), back(picks[1]), cover);
}

// "707 photos · 16 videos" under an album's name, from the R2 manifest (null without one).
function albumCount(hash, folderPath) {
  const media = albumMedia(hash, folderPath);
  if (!media?.length) return null;
  const videos = media.filter((m) => isVideoPath(m.path)).length;
  const photos = media.length - videos;
  return [photos && plural(photos, 'photo'), videos && plural(videos, 'video')].filter(Boolean).join(' · ');
}

// The name on an album tile, with the date from the name (if any) as a smaller line above it,
// so the names line up along the bottom whether a folder has a date or not.
function albumLabel(name, count) {
  const { title, date } = splitFolderName(name);
  return h('span', { class: 'album-name' }, date ? h('span', { class: 'album-date' }, date) : null, title,
    count ? h('span', { class: 'album-count' }, count) : null);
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
 * order: the order chosen in admin mode, { albums, files }, or null (js/arrange.js).
 * site: the website's texts and cards for this folder, or null (js/site.js).
 */
export function showFolder({ hash, path, listing, info, rootName, order = null, site = null }) {
  // A portfolio: look, click through and swipe, nothing else. The top bar then has the site's name
  // instead of buttons (gallery.css), and the logo goes to its front page (main.js).
  const portfolio = isPortfolio(info);
  const canDownload = !info.disableDownload && !portfolio;
  const admin = isAdmin(hash); // Stef's own view: adds "Share link" (js/admin.js)
  document.body.classList.toggle('is-admin', admin);
  if (site) showSiteMenu({ hash, path, menu: site.menu });
  setHelpContext({ canDownload, inShare: true }); // the help leaves out downloading if it's off
  const foldersByName = (listing.folders || []).filter((f) => !f.hidden).sort(sortByName);
  const folders = applyOrder(foldersByName, order?.albums);
  // A share of one file: FileBrowser answers with the file itself, which lives at path "/". Show
  // it as a folder holding just that file.
  const single = !!listing.type && listing.type !== 'directory';
  const files = single ? [listing] : (listing.files || []);
  // "photos" holds videos too: they share the grid, the lightbox and the selection.
  let normalOrder = files.filter(mediaKind);
  if (CONFIG.mediaOrder === 'created') normalOrder.sort(byCreated);
  else {
    normalOrder = fixCounter(normalOrder.sort(sortByName));
    // Not in a portfolio: that mixes shoots, where the date says nothing about the best order.
    if (CONFIG.mediaOrder === 'taken' && !portfolio) normalOrder = byDateTaken(normalOrder, (f) => takenAt(hash, path + f.name));
  }
  let photos = applyOrder(normalOrder, order?.files).map((file) => {
    const filePath = single ? '/' : path + file.name;
    const kind = mediaKind(file);
    return {
      kind,
      name: file.name,
      path: filePath,
      gridSrc: previewUrl(hash, filePath, CONFIG.gridSize, file.modified),
      lightboxSrc: previewUrl(hash, filePath, CONFIG.lightboxSize, file.modified), // for videos: the poster
      lightboxEdge: lightboxLongEdge(hash, filePath, file.modified),
      // FileBrowser's own previews, used if an R2 preview fails to load.
      gridFallback: fbPreviewUrl(hash, filePath, CONFIG.gridSize, file.modified),
      lightboxFallback: fbPreviewUrl(hash, filePath, CONFIG.lightboxSize, file.modified),
      streamSrc: kind !== 'video' ? null
        : IS_WEBSITE ? websiteVideoUrl(file) : streamUrl(hash, filePath, file.viewToken),
      downloadHref: downloadUrl(hash, filePath),
      size: file.size || 0,
    };
  });
  // The website shows its videos in the page itself (pageVideos), so there the grid is only photos.
  const siteVideos = site ? photos.filter((p) => p.kind === 'video') : [];
  if (site) photos = photos.filter((p) => p.kind === 'photo');
  const videoCount = photos.filter((p) => p.kind === 'video').length;
  const photoCount = photos.length - videoCount;

  const isRoot = path === '/';
  // The folder's real name goes into "Send to Stef" (easy to find on disk); clients see it tidied
  // up, with the date from the name shown separately (js/names.js).
  const folderName = listing.name || rootName || 'Gallery';
  const { title, date } = splitFolderName(folderName);
  setTitle(site && isRoot ? '' : site?.page?.title || title);

  // Back link to the parent folder: admin mode only (deep in the whole FileBrowser tree). Clients
  // use their phone's or browser's back, which the gallery's history supports.
  let back = null;
  if (!isRoot && admin) {
    const parent = parentPath(path);
    const topName = rootName || (admin ? CONFIG.adminRootName : 'All photos');
    const parentName = splitFolderName(parent === '/' ? topName : parent.split('/').filter(Boolean).pop()).title;
    back = internalLink(folderHref(hash, parent), { class: 'back' },
      h('span', { html: icons.back }), parentName);
  }

  const allPhotos = photos;
  const flaggedHere = () => allPhotos.filter((p) => isFlagged(hash, p.path)).length;

  // The line under the title: "2 albums · 76 photos · ⚑ 3 flagged". The flag part is a button
  // that switches to the flagged-only view.
  function metaLine(view) {
    const parts = date ? [date] : [];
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
      if (isRoot && !admin) {
        const until = expiryText(shareExpiry(hash));
        if (until) parts.push(until);
      }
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
        h('button', { type: 'button', class: 'button', onclick: () => sendFlags(hash, folderName) },
          h('span', { html: icons.send }), `Send ${total} to ${CONFIG.photographerName}`)),
      h('details', { class: 'send-list' },
        h('summary', {}, 'Show file names'),
        h('p', {}, flagList(hash))));
  }

  // The website's other cards: wide ones (trips, the portfolio) and pages without photos (the rates).
  const cardOf = (folder) => site?.cards.get(folder.name);
  const { wide, albums: albumFolders, texts } = site
    ? sortCards(folders, site.cards, !!order?.albums?.length) : { wide: [], albums: folders, texts: [] };
  const siteCards = (cls, list, make) => {
    return list.length ? h('section', { class: cls }, list.map((folder) => {
      const folderPath = `${path}${folder.name}/`;
      const { page } = cardOf(folder);
      return make({
        link: (attrs, ...children) => internalLink(folderHref(hash, folderPath), attrs, ...children),
        title: page.title || splitFolderName(folder.name).title,
        page,
        cover: () => albumCover(hash, folderPath, folder.modified, true), // only made when it's used
      });
    })) : null;
  };

  const albums = albumFolders.length
    ? h('section', { class: 'albums', 'aria-label': 'Albums' },
        albumFolders.map((folder) => {
          const folderPath = `${path}${folder.name}/`;
          const album = internalLink(folderHref(hash, folderPath), { class: 'album', draggable: 'false' },
            albumPicture(hash, folderPath, folder.modified),
            portfolio
              ? h('span', { class: 'album-name' }, cardOf(folder)?.page?.title || splitFolderName(folder.name).title)
              : albumLabel(folder.name, albumCount(hash, folderPath)),
            admin && folder.isShared ? h('span', { class: 'album-shared', title: 'Has a share link', html: icons.link }) : null);
          if (admin) adminAlbumMenu(album, folderPath, folder.name);
          else if (canDownload) clientAlbumMenu(album, folderPath, folder);
          if (admin && folder.isShared) r2Status(album, folderPath);
          return album;
        }))
    : null;

  // Admin: the cover this folder shows as an album tile in its parent folder.
  let cover = null;
  if (admin && !single) getCover(hash, path).then((name) => { cover = name; });
  async function chooseCover(name) {
    try {
      if (name) await setCover(path, name); else await clearCover(path);
      cover = name;
      showToast(name ? 'Album cover set' : 'Album cover removed; back to the first photo');
    } catch (err) {
      showToast(err.status === 401 ? 'Your login ran out. Reload the page to log in again.' : 'Couldn’t change the album cover');
    }
  }

  // Admin: a small cloud next to the link mark, saying where the album's share stands on R2
  // (ready / working / waiting / not on R2, and why). The same words head the album's menu.
  const R2_ICONS = { ready: icons.cloudReady, working: icons.cloudWorking, waiting: icons.cloudWaiting, off: icons.cloudOff };
  async function r2Status(album, folderPath) {
    album.querySelector('.album-r2')?.remove();
    delete album.dataset.r2;
    try {
      const shares = await getSharesFor(folderPath);
      // With both a client link and a portfolio link, the client's is the one to watch.
      const working = shares.filter((s) => !s.expire || s.expire * 1000 > Date.now());
      const live = working.find((s) => !isPortfolio(s)) || working[0] || shares[0];
      const status = live && await deliveryStatus(live);
      if (!status || !album.isConnected) return;
      album.dataset.r2 = status.text;
      album.dataset.r2State = status.state;
      album.append(h('span', { class: `album-r2 is-${status.state}`, title: status.text, html: R2_ICONS[status.state] }));
    } catch { /* no status then; the album works as before */ }
  }

  // Admin: right-click / long-press on an album offers its share link.
  function adminAlbumMenu(album, folderPath, name) {
    const press = watchMenuGesture(album, (x, y) => openMenu({
      title: splitFolderName(name).title,
      x,
      y,
      items: [
        album.dataset.r2 && { label: album.dataset.r2, icon: R2_ICONS[album.dataset.r2State], disabled: true, action: () => {} },
        { label: 'Open', icon: icons.expand, action: () => navigate(folderHref(hash, folderPath)) },
        { label: 'Share link', icon: icons.link, action: () => shareLink(folderPath, name, x, y).then((s) => { if (s) { markShared(album); r2Status(album, folderPath); } }) },
        { label: 'Portfolio link', icon: icons.image, action: () => shareLink(folderPath, splitFolderName(name).title, x, y, true).then((s) => { if (s) { markShared(album); r2Status(album, folderPath); } }) },
        album.querySelector('.album-shared') && {
          label: 'Remove share link', icon: icons.close,
          action: () => removeShareLinks(folderPath, splitFolderName(name).title).then((done) => {
            if (!done) return;
            album.querySelector('.album-shared')?.remove();
            album.querySelector('.album-r2')?.remove();
            delete album.dataset.r2;
          }),
        },
        coverItem(album),
        { label: 'Prepare previews', icon: icons.grid, action: () => preparePreviews(folderPath, splitFolderName(name).title) },
      ].filter(Boolean),
    }));
    // The finger lifting after a long-press is not a tap; don't open the album.
    album.addEventListener('click', (e) => {
      if (press.wasLongPress()) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
  }
  // Clients: right-click / long-press on an album offers its download: the same zip(s) as the
  // album's own "Download zip" (from R2 when published and still current, otherwise FileBrowser's
  // zip). Checked when the menu opens, not when the page is drawn.
  function clientAlbumMenu(album, folderPath, folder) {
    const title = splitFolderName(folder.name).title;
    const download = (href, size, label) => () =>
      downloadZip({ href, size, title: `Download “${label}” as zip`, what: `everything in “${label}”` });
    const itemsFor = (zips) => zips
      ? zips.map((z) => {
          const sub = z.folder.slice(folderPath.length).split('/').filter(Boolean).map((n) => splitFolderName(n).title);
          const label = [title, ...sub].join(' / ') + (z.parts > 1 ? `, part ${z.part} of ${z.parts}` : '');
          return { label: `Download “${label}” as zip · ${formatBytes(z.size)}`, icon: icons.download, action: download(z.url, z.size, label) };
        })
      : [{
          label: `Download “${title}” as zip${folder.size ? ` · ${formatBytes(folder.size)}` : ''}`,
          icon: icons.download,
          action: download(zipUrl(hash, folderPath), folder.size || 0, title),
        }];
    const press = watchMenuGesture(album, async (x, y) => {
      const zips = deliveryZips(hash, folderPath) && await checkedDeliveryZips(hash, folderPath, null);
      openMenu({ title, x, y, items: itemsFor(zips) });
    });
    // The finger lifting after a long-press is not a tap; don't open the album.
    album.addEventListener('click', (e) => {
      if (press.wasLongPress()) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
  }

  // Admin: an album's picture as the cover of the folder we're in (for folders that hold only
  // albums). Stored relative to this folder ("Sub/SHP04821.jpg"), so it works the same in admin
  // mode and in a share, whose paths start lower down.
  function coverItem(album) {
    if (single || path === '/') return null; // the top folder has no album tile anywhere
    const img = album.querySelector('.album-pile > img:last-child'); // the cover, in front
    const shown = img?.naturalWidth ? new URL(img.src).searchParams.get('path') : null;
    if (!shown?.startsWith(path)) return null; // no picture on this tile (yet)
    const rel = shown.slice(path.length);
    return rel === cover
      ? { label: 'Remove as album cover', icon: icons.image, action: () => chooseCover(null) }
      : { label: `Use as cover for “${title}”`, icon: icons.image, action: () => chooseCover(rel) };
  }
  function markShared(album) {
    if (!album.querySelector('.album-shared')) {
      album.append(h('span', { class: 'album-shared', title: 'Has a share link', html: icons.link }));
    }
  }

  // Admin: "Share link" and the album cover in the photo menus (grid and lightbox).
  const adminPhotoItems = admin
    ? (photo, x, y) => [
        { label: 'Share link', icon: icons.link, action: () => shareLink(photo.path, photo.name, x, y) },
        { label: 'Remove share link', icon: icons.close, action: () => removeShareLinks(photo.path, photo.name) },
        !single && (photo.name === cover
          ? { label: 'Remove as album cover', icon: icons.image, action: () => chooseCover(null) }
          : { label: 'Use as album cover', icon: icons.image, action: () => chooseCover(photo.name) }),
      ].filter(Boolean)
    : null;

  // Admin: drag the albums and photos into another order (js/arrange.js).
  function arrange() {
    const picture = (src) => h('img', { alt: '', loading: 'lazy', draggable: 'false', src });
    openArrange({
      title,
      albums: folders.map((f) => ({
        name: f.name, label: splitFolderName(f.name).title, img: albumCover(hash, `${path}${f.name}/`, f.modified),
      })),
      photos: allPhotos.map((p) => ({ name: p.name, img: picture(p.gridSrc) })),
      byName: { albums: foldersByName.map((f) => f.name), files: normalOrder.map((f) => f.name) },
      mount: (content, buttons) => { show(content); actions().append(buttons); window.scrollTo(0, 0); },
      save: (newOrder) => saveOrder(path, newOrder),
      done: (newOrder) => {
        // Back or forward to another folder: main.js draws that one.
        showFolder({ hash, path, listing, info, rootName, order: newOrder === undefined ? order : newOrder });
        window.scrollTo(0, 0);
      },
    });
  }

  let grid = null;
  let selection = null;
  let view = 'all';

  // Draws the folder: everything ('all'), or only the flagged items ('flagged').
  function render(newView) {
    view = newView;
    photos = view === 'flagged' ? allPhotos.filter((p) => isFlagged(hash, p.path)) : allPhotos;
    photos.forEach((p) => { p.flagged = !portfolio && isFlagged(hash, p.path); });

    const hero = h('section', { class: 'hero' },
      admin ? h('p', { class: 'admin-tag' }, 'Admin') : null,
      back,
      h('h1', { class: 'title' }, title),
      portfolio ? null : metaLine(view));

    grid = null;
    selection = null;
    // The website: a few photos between the texts, the rest at the bottom ("[photos 5]" in page.md).
    const photosFirst = site && !isRoot ? site.page?.photosFirst : null;
    const split = photosFirst && photos.length > photosFirst ? createSplitGrid(photos, photosFirst, {
      onClick: (index) => openLightbox({ photos, index, grid: split.both, hash, canDownload, viewOnly: true }),
    }) : null;
    if (photos.length && !split) {
      // The grid reports clicks and menu gestures; the selection (created below) decides what
      // they mean.
      grid = createGrid(photos, portfolio ? {
        onClick: (index) => openLightbox({ photos, index, grid, hash, canDownload, viewOnly: true }),
      } : {
        onClick: (index, event) => selection.click(index, event),
        onMenu: (index, x, y) => selection.menu(index, x, y),
        onHoldStart: (index) => selection.holdStart(index),
        onDragTo: (index) => selection.dragTo(index),
        onHoldEnd: (x, y) => selection.holdEnd(x, y),
        onHoldCancel: () => selection.holdCancel(),
      });
    }

    const empty = view === 'all' && !folders.length && !photos.length
      ? h('div', { class: 'message' },
          h('h1', {}, 'Nothing here yet'),
          h('p', {}, 'This folder is empty. If you were expecting photos, please check back a little later.'))
      : null;

    if (site) {
      const { home, page } = site;
      const section = (text) => (text ? h('section', { class: 'page-section' }, siteText(text, home)) : null);
      const top = isRoot ? homeIntro(home)
        : page ? pageIntro({
          page, title: page.title || title,
          cover: photos.length && !siteVideos.length ? albumCover(hash, path, listing.modified, true) : null,
        }) : hero;
      show(top, siteVideos.length ? pageVideos(siteVideos) : null,
        isRoot ? null : section(page?.body),
        siteCards('trip-cards', wide, wideCard), albums, siteCards('text-cards', texts, textCard),
        split ? split.first : grid, section(page?.after), split?.rest, page && !isRoot ? pageButton({ page, home }) : null, page || siteVideos.length ? null : empty);
      currentGrid = split ? split.both : grid;
      return;
    }

    // Also tears down the previous grid, selection and buttons.
    show(hero, view === 'flagged' ? sendPanel() : albums, grid, empty);
    if (portfolio) { // no buttons, no selecting, no flags
      if (videoCount) loadDurations(hash, photos, grid);
      currentGrid = grid;
      return;
    }
    onFlagsChange = refreshFlags;

    // Top-right buttons. While selecting, selection.js swaps this group for its own.
    const normalActions = h('div', { class: 'actions-group' });
    actions().append(normalActions);
    if (photos.length) {
      normalActions.append(
        h('button', { type: 'button', class: 'button secondary', onclick: () => selection.start() }, 'Select'));
    }
    // Dragging needs a mouse, so not on phones.
    if (admin && !isRoot && !single && view === 'all' && !isTouchDevice() && (photos.length > 1 || folders.length > 1)) {
      normalActions.append(h('button', {
        type: 'button', class: 'button secondary', title: 'Drag albums and photos into your own order', onclick: arrange,
      }, 'Arrange'));
    }
    if (admin && !isRoot && view === 'all') {
      const btn = h('button', { type: 'button', class: 'button secondary share-link-button', 'aria-label': 'Share link', title: 'Copy a share link for this folder (makes one if needed)' },
        h('span', { html: icons.link }), h('span', { class: 'label-long' }, 'Share link'));
      btn.addEventListener('click', () => {
        const r = btn.getBoundingClientRect();
        shareLink(path, folderName, r.left, r.bottom + 6);
      });
      normalActions.append(btn);
    }
    if (canDownload && view === 'all' && !single && (photos.length || folders.length)) {
      normalActions.append(downloadAllButton(hash, path, title, listing));
    }

    if (grid) {
      const shown = photos;
      const thisGrid = grid;
      selection = createSelection({
        photos: shown,
        grid: thisGrid,
        hash,
        canDownload,
        extraItems: adminPhotoItems,
        actionsEl: actions(),
        normalActions,
        onOpen: (index) => openLightbox({ photos: shown, index, grid: thisGrid, hash, canDownload, extraItems: adminPhotoItems }),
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

// Admin mode without a FileBrowser login: just the password (the user name is CONFIG.adminUser). The
// hidden user name field is there for password managers, so the iPhone offers the saved login.
// onSubmit(password) resolves when logged in, or rejects with the text to show.
export function showAdminLogin({ onSubmit }) {
  setTitle('Log in');
  const input = h('input', {
    type: 'password', name: 'password', autocomplete: 'current-password',
    placeholder: 'Password', required: true, 'aria-label': 'Password',
  });
  const error = h('p', { class: 'form-error', role: 'alert' });
  const button = h('button', { class: 'button', type: 'submit' }, 'Log in');
  const form = h('form', {
    class: 'password-form',
    onsubmit: async (e) => {
      e.preventDefault();
      if (!input.value || button.disabled) return;
      button.disabled = true;
      error.textContent = '';
      try {
        await onSubmit(input.value);
      } catch (message) {
        error.textContent = message;
        button.disabled = false;
        input.select();
      }
    },
  }, h('input', { type: 'text', name: 'username', autocomplete: 'username', value: CONFIG.adminUser, hidden: true }),
  input, error, button);

  show(h('div', { class: 'message' },
    h('h1', {}, 'Admin mode'),
    h('p', {}, 'Log in with your FileBrowser password.'),
    form));
  input.focus();
}

export function showMessage({ title, text, retry, link }) {
  setTitle(title);
  show(h('div', { class: 'message' },
    h('h1', {}, title),
    h('p', {}, text),
    retry ? h('button', { class: 'button secondary', onclick: retry }, 'Try again') : null,
    link ? h('a', { class: 'button', href: link.href }, link.label) : null));
}

// "Download zip": prebuilt zips from R2 when the share is published (one per folder, so a folder
// with subfolders gives several: then "Download zips" and a choice), otherwise FileBrowser's zip
// of the whole folder as before. The label says "zip" so it's clear this is one package to unpack,
// not separate photos (that's what Select does: "Download 12").
// On phones every zip goes through the zip sheet (zipsheet.js), which explains what to do with it.
function downloadAllButton(hash, path, title, listing) {
  const content = (size, label = 'Download zip') => [h('span', { html: icons.download }), label,
    size ? h('span', { class: 'size' }, formatBytes(size)) : null];
  // A link (so a computer can also right-click → save), but a click goes through downloadZip.
  const what = `everything in “${title}”`;
  // FileBrowser's own zip of the whole folder: when the share isn't on R2, or its R2 zips no
  // longer match the folders (checked on the tap, see checkedDeliveryZips).
  const fileBrowserZip = () => downloadZip({ href: zipUrl(hash, path), size: listing.size, what });
  // Usually the check is done before the tap (checkAhead). If not, the button shows a spinner, so
  // it's clear the tap was seen, and more taps do nothing.
  let busy = false;
  const checked = async (button, then) => {
    if (busy) return;
    busy = true;
    const spinner = setTimeout(() => {
      button.classList.add('is-busy');
      button.setAttribute('aria-busy', 'true');
    }, 100); // not for a check that's ready: it would only flash
    const fresh = await checkedDeliveryZips(hash, path, null);
    clearTimeout(spinner);
    button.classList.remove('is-busy');
    button.removeAttribute('aria-busy');
    busy = false;
    if (fresh) then(); else fileBrowserZip();
  };
  // Shortly after the page opens, so the covers and photos get the connection first.
  const checkAhead = (button) => setTimeout(() => {
    if (button.isConnected) checkedDeliveryZips(hash, path, listing);
  }, 800);
  const zipLink = (href, size, r2) => {
    const a = h('a', { class: 'button', href, download: true, title: 'Download everything in this album as a zip file' }, ...content(size));
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (!r2) fileBrowserZip();
      else checked(a, () => downloadZip({ href, size, what }));
    });
    if (r2) checkAhead(a);
    return a;
  };
  const zips = deliveryZips(hash, path);
  if (!zips) return zipLink(zipUrl(hash, path), listing.size, false);
  const total = zips.reduce((sum, z) => sum + (z.size || 0), 0);
  if (zips.length === 1) return zipLink(zips[0].url, total, true);

  // Several zips (one per album below this one): a menu listing them with their sizes. On a
  // computer also "All, one after another"; phones don't handle several downloads in a row well.
  const name = (z) => {
    const rel = z.folder.slice(path.length).split('/').filter(Boolean).map((n) => splitFolderName(n).title);
    const part = z.parts > 1 ? `, part ${z.part} of ${z.parts}` : '';
    return `${rel.length ? rel.join(' / ') : title}${part}`;
  };
  const downloadAll = () => {
    showToast(`Downloading ${plural(zips.length, 'zip file')}`);
    zips.forEach((z, i) => setTimeout(() => startDownload(z.url), i * 400));
  };
  const btn = h('button', { type: 'button', class: 'button', title: 'Choose which album to download' },
    ...content(total, 'Download zips'));
  btn.addEventListener('click', () => checked(btn, () => {
    const r = btn.getBoundingClientRect();
    openMenu({
      title: isTouchDevice() ? 'Which album?' : `${plural(zips.length, 'zip file')} · ${formatBytes(total)}`,
      items: [
        !isTouchDevice() && { label: 'All, one after another', icon: icons.download, action: downloadAll },
        ...zips.map((z) => ({
          label: `${name(z)} · ${formatBytes(z.size)}`,
          icon: icons.download,
          action: () => downloadZip({ href: z.url, size: z.size, title: `Download “${name(z)}” as zip`, what: `everything in “${name(z)}”` }),
        })),
      ].filter(Boolean),
      x: r.left, y: r.bottom + 6,
    });
  }));
  checkAhead(btn);
  return btn;
}
