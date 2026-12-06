// Admin mode (/gallery/admin): Stef browsing his own FileBrowser files with his FileBrowser login,
// with "Share link" in the menus. Clients never get here: without that login FileBrowser answers
// every admin request with 401 (see main.js).
import { CONFIG, BASE_PATH } from './config.js';
import { icons } from './dom.js';
import { getSharesFor, createShare, deleteShare, getListing, previewUrl, isPortfolio } from './api.js';
import { openMenu, showToast } from './menu.js';

const galleryLink = (hash) => `${location.origin}${BASE_PATH}${encodeURIComponent(hash)}`;

// A link that still works: no expiry, or one in the future (expire is in Unix seconds).
const isLive = (share) => !share.expire || share.expire * 1000 > Date.now();

let busy = false;

/**
 * The gallery link for a folder or file: an existing share if there is one, otherwise a new one
 * with the default settings. Copied to the clipboard; if the browser won't allow that (the request
 * took too long after the tap), a small menu offers the link to copy with one more tap.
 * x, y: where to put that menu.
 * portfolio: the folder's portfolio link instead (view-only, never expires; CONFIG.portfolioShare).
 * A folder can have both kinds; neither is ever handed out as the other.
 */
export async function shareLink(path, name, x = window.innerWidth / 2, y = 120, portfolio = false) {
  if (busy) return;
  busy = true;
  showToast('Getting link…');
  try {
    let share = (await getSharesFor(path)).find((s) => isLive(s) && isPortfolio(s) === portfolio);
    const isNew = !share;
    if (isNew && portfolio && !window.confirm(`Make “${name}” a portfolio?

Anyone with the link can look at everything in it, without downloading. The link doesn’t expire.`)) {
      showToast('No link made');
      return null;
    }
    if (isNew) share = await createShare(path, portfolio ? CONFIG.portfolioShare : {});
    if (!share?.hash) throw new Error('No hash in the answer');
    const url = galleryLink(share.hash);
    const until = share.expire
      ? `, until ${new Date(share.expire * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`
      : '';
    const kind = portfolio ? 'portfolio link' : 'link';
    const what = `${isNew ? `New ${kind}` : kind[0].toUpperCase() + kind.slice(1)}${share.hasPassword ? ' (with password)' : ''}${until}`;
    try {
      await navigator.clipboard.writeText(url);
      showToast(`${what} copied`);
    } catch {
      showToast(`${what} ready`);
      openMenu({
        title: url,
        x,
        y,
        items: [{ label: 'Copy link', icon: icons.link, action: () => copyAgain(url) }],
      });
    }
    return share;
  } catch (err) {
    showToast(err.status === 401 ? 'Your login ran out. Reload the page to log in again.' : `Couldn’t make a link for ${name}`);
    return null;
  } finally {
    busy = false;
  }
}

/**
 * Removes every share link of a folder or file (live or expired), after a confirm. The publisher
 * then takes it off R2 on its next run. Returns true when links were removed.
 */
export async function removeShareLinks(path, name) {
  if (busy) return false;
  busy = true;
  try {
    const shares = await getSharesFor(path);
    if (!shares.length) {
      showToast(`No share link for ${name}`);
      return false;
    }
    const n = shares.length;
    const portfolio = shares.some(isPortfolio) ? ' This includes its portfolio link.' : '';
    if (!window.confirm(`Remove ${n === 1 ? 'the share link' : `all ${n} share links`} for “${name}”?

Anyone with ${n === 1 ? 'the link' : 'these links'} loses access.${portfolio} This can’t be undone.`)) {
      return false;
    }
    for (const share of shares) await deleteShare(share.hash);
    showToast(n === 1 ? 'Share link removed' : `${n} share links removed`);
    return true;
  } catch (err) {
    showToast(err.status === 401 ? 'Your login ran out. Reload the page to log in again.' : `Couldn’t remove the link for ${name}`);
    return false;
  } finally {
    busy = false;
  }
}

async function copyAgain(url) {
  try {
    await navigator.clipboard.writeText(url);
    showToast('Link copied');
  } catch {
    window.prompt('Copy this link:', url); // last resort, works everywhere
  }
}

// ---- Prepare previews -------------------------------------------------------------------------
// Asks FileBrowser for the grid preview (640 px) of every photo and video in a folder and all its
// subfolders, with HEAD requests: FileBrowser makes and caches each preview, so clients don't wait
// for it later. Previews already cached cost almost nothing. Runs in this page: leaving the
// gallery or reloading stops it (moving between folders doesn't).

const PARALLEL = 3;
let preparing = false;

const isMedia = (f) => !f.hidden && ((f.type?.startsWith('image/') && f.hasPreview) || f.type?.startsWith('video/'));

export async function preparePreviews(folderPath, name) {
  if (preparing) { showToast('Already preparing previews'); return; }
  preparing = true;
  const admin = CONFIG.adminSlug;
  let folders = 0;
  let done = 0;
  let failed = 0;
  const files = [];
  try {
    // 1. Find everything (one listing per folder).
    const queue = [folderPath];
    while (queue.length) {
      const path = queue.shift();
      const listing = await getListing(admin, path);
      folders++;
      for (const f of listing.files || []) if (isMedia(f)) files.push(path + f.name);
      for (const d of listing.folders || []) if (!d.hidden) queue.push(`${path}${d.name}/`);
      showToast(`Looking through ${name}… ${files.length} found`);
    }
    // 2. Ask for each preview, a few at a time.
    let next = 0;
    const worker = async () => {
      while (next < files.length) {
        const path = files[next++];
        try {
          const res = await fetch(previewUrl(admin, path, CONFIG.gridSize), { method: 'HEAD', credentials: 'same-origin', cache: 'no-store' });
          if (!res.ok) failed++;
        } catch { failed++; }
        done++;
        showToast(`Preparing previews… ${done} / ${files.length}`);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    const where = `${folders} folder${folders === 1 ? '' : 's'}`;
    showToast(failed
      ? `Previews ready: ${done - failed} of ${files.length} in ${where} (${failed} failed)`
      : `Previews ready: ${files.length} in ${where}`);
  } catch (err) {
    showToast(err.status === 401 ? 'Your login ran out. Reload the page to log in again.' : 'Couldn’t prepare previews');
  } finally {
    preparing = false;
  }
}
