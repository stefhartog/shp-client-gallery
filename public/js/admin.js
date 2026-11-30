// Admin mode (/gallery/admin): Stef browsing his own FileBrowser files with his FileBrowser login,
// with "Share link" in the menus. Clients never get here: without that login FileBrowser answers
// every admin request with 401 (see main.js).
import { BASE_PATH } from './config.js';
import { icons } from './dom.js';
import { getSharesFor, createShare } from './api.js';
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
 */
export async function shareLink(path, name, x = window.innerWidth / 2, y = 120) {
  if (busy) return;
  busy = true;
  showToast('Getting link…');
  try {
    let share = (await getSharesFor(path)).find(isLive);
    const isNew = !share;
    if (isNew) share = await createShare(path);
    if (!share?.hash) throw new Error('No hash in the answer');
    const url = galleryLink(share.hash);
    const what = `${isNew ? 'New link' : 'Link'}${share.hasPassword ? ' (with password)' : ''}`;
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
    showToast(err.status === 401 ? 'Log in to FileBrowser first' : `Couldn’t make a link for ${name}`);
    return null;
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
