// Thin wrapper around FileBrowser's API. Endpoints and behaviour: docs/API.md.
//
// Every call takes a share hash. The special hash CONFIG.adminSlug ("admin") means Stef's own
// FileBrowser login instead of a share: the same requests go to /api/... with source=files, and
// the browser sends his FileBrowser login cookie along. No token is ever stored here.
import { CONFIG, BASE_PATH, IS_WEBSITE } from './config.js';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status; // 0 = network error
  }
}

// Same localStorage key FileBrowser uses, so a client who unlocked the share on FileBrowser's own
// page is not asked again here (and the other way round).
const passKey = (hash) => `sharepass:${hash}`;
export const getPassword = (hash) => localStorage.getItem(passKey(hash)) || '';
export const setPassword = (hash, pw) => localStorage.setItem(passKey(hash), pw);
export const clearPassword = (hash) => localStorage.removeItem(passKey(hash));

export const isAdmin = (hash) => hash === CONFIG.adminSlug;

// A portfolio: a permanent, view-only page. Takes share info or a share object (both have a title).
export const isPortfolio = (share) => share?.title === CONFIG.portfolioShare.title;

// Builds "/public/api/<endpoint>?hash=…&a=1&b=2" (or "/api/<endpoint>?source=files&…" in admin
// mode). Array values become repeated params (file=…&file=…).
function apiUrl(endpoint, params) {
  const { hash, ...rest } = params;
  const admin = isAdmin(hash);
  const query = new URLSearchParams(admin ? { source: CONFIG.adminSource } : { hash });
  for (const [key, value] of Object.entries(rest)) {
    for (const v of [].concat(value)) query.append(key, v);
  }
  return `${admin ? CONFIG.adminApiBase : CONFIG.apiBase}${endpoint}?${query}`;
}

async function getJson(endpoint, params, hash, init = {}) {
  const pw = isAdmin(hash) ? '' : getPassword(hash);
  let res;
  try {
    res = await fetch(apiUrl(endpoint, params), {
      credentials: 'same-origin',
      ...init,
      // The header unlocks password shares. FileBrowser then also sets a cookie, which is what lets
      // plain <img> and <a href> URLs work (they can't send headers).
      headers: { ...(pw ? { 'X-SHARE-PASSWORD': encodeURIComponent(pw) } : {}), ...init.headers },
    });
  } catch {
    throw new ApiError(0, 'Network error');
  }
  let body = null;
  try { body = await res.json(); } catch { /* error pages may not be JSON */ }
  if (!res.ok) throw new ApiError(res.status, body?.message || res.statusText);
  return body;
}

// ---- The website on Cloudflare ----------------------------------------------------------------
// There, everything comes from one file the publisher made (publish_website in publish.py): site.json =
// { folders: { "/Beach/": { name, files, folders, page, cover, order } }, previews }. It's read once
// per visit; a refresh gets the latest. FileBrowser is never asked for anything.

let website = null; // promise of site.json

async function fetchWebsite() {
  let res;
  try {
    res = await fetch(`${BASE_PATH}site.json`, { cache: 'no-cache' });
  } catch {
    throw new ApiError(0, 'Network error');
  }
  if (!res.ok) throw new ApiError(503, 'Website not available');
  return res.json();
}

function loadWebsite() {
  website ||= fetchWebsite().catch((err) => { website = null; throw err; });
  return website;
}

async function websiteFolder(path) {
  const folder = (await loadWebsite()).folders[path];
  if (!folder) throw new ApiError(404, 'No such page');
  return folder;
}

// A video on the website: its copy on R2, as the publisher listed it ("video": "videos/….mp4").
export const websiteVideoUrl = (file) => `${CONFIG.deliveryBase}/${CONFIG.websiteKey}/${file.video}`;

// The same answers FileBrowser gives for a portfolio share.
async function websiteListing(path) {
  const { name, modified, page, files, folders } = await websiteFolder(path);
  return {
    name, modified, type: 'directory', folders,
    files: [...files.map((f) => ({ ...f, hasPreview: true })),
      ...(page === null ? [] : [{ name: 'page.md', type: 'text/markdown' }])],
  };
}

// ---- Shares, folders and files ----------------------------------------------------------------

export const getShareInfo = async (hash) => (IS_WEBSITE
  ? { title: CONFIG.portfolioShare.title, disableDownload: true, hasPassword: false }
  : getJson('/share/info', { hash }, hash));
export const getListing = async (hash, path) => (IS_WEBSITE
  ? websiteListing(path) : getJson('/resources', { hash, path }, hash));
// One file with its metadata (for videos: duration, codecs).
export const getFileInfo = (hash, path) => getJson('/resources', { hash, path, metadata: 'true' }, hash);

// Video playback. FileBrowser refuses inline video from /download and wants /media/stream, which
// needs the viewToken from the folder listing. Supports byte ranges, so video can seek and start
// before it has fully downloaded.
export const streamUrl = (hash, path, viewToken) =>
  apiUrl('/media/stream', { hash, file: path, viewToken });

// Previews are cached by Cloudflare (see docs/DEPLOY.md, "Preview caching"), keyed by the full URL.
// version: the file's "modified" from the listing. A re-exported photo gets a new URL, so no one
// sees the old preview from the cache. FileBrowser ignores the extra parameter.
// Password shares add private=1, and the Cloudflare rule never caches those: a cached copy would
// be served to anyone with the URL, password or not.
const privateShares = new Set();
export const markPrivate = (hash) => privateShares.add(hash);

const versionOf = (modified) => {
  const t = Date.parse(modified || '');
  return Number.isNaN(t) ? null : t.toString(36);
};

// FileBrowser's preview of a file (or a folder's first photo).
export const fbPreviewUrl = (hash, path, size, modified) => {
  const v = versionOf(modified);
  return apiUrl('/resources/preview', {
    hash, path, size, inline: 'true',
    ...(v ? { v } : {}),
    ...(privateShares.has(hash) ? { private: '1' } : {}),
  });
};

// ---- Fast delivery from R2 ------------------------------------------------------------------
// The publisher (publisher/publish.py) copies recent shares' previews to R2 and writes
// <deliveryBase>/<hash>/manifest.json, listing each file with the "modified" value its previews
// were made from. A preview comes from R2 only when that value still matches the listing (so a
// re-exported photo uses FileBrowser until the next publisher run). No manifest: FileBrowser.

const deliveries = new Map(); // hash -> manifest, or null when the share isn't published

export async function loadDelivery(hash) {
  if (!CONFIG.deliveryBase || isAdmin(hash)) return null;
  if (deliveries.has(hash)) return deliveries.get(hash);
  if (IS_WEBSITE) {
    const { previews } = await loadWebsite();
    deliveries.set(hash, { version: 1, previews });
    return deliveries.get(hash);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.deliveryTimeout);
  try {
    const res = await fetch(`${CONFIG.deliveryBase}/${encodeURIComponent(hash)}/manifest.json`, {
      cache: 'no-cache', credentials: 'omit', signal: controller.signal,
    });
    const manifest = res.ok ? await res.json() : null;
    deliveries.set(hash, manifest?.version === 1 ? manifest : null);
  } catch {
    return null; // too slow or offline: FileBrowser this time, try again on the next folder
  } finally {
    clearTimeout(timer);
  }
  return deliveries.get(hash);
}

const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

// Which R2 preview stands in for a FileBrowser size ("large" -> "grid"), or null when this file
// has none (share not on R2, or the file changed since). Manifests from before the publisher made
// its own previews list FileBrowser's names, so those are still used until it redoes the share.
function deliverySize(hash, path, size, modified) {
  const previews = deliveries.get(hash)?.previews;
  if (!modified || previews?.files?.[path] !== modified) return null;
  const own = CONFIG.deliveryPreviews[size];
  if (previews.sizes?.includes(own)) return own;
  return previews.sizes?.includes(size) ? size : null;
}

// The preview to show: from R2 when published and unchanged, otherwise FileBrowser's.
export const previewUrl = (hash, path, size, modified) => {
  const r2 = deliverySize(hash, path, size, modified);
  if (r2) {
    const v = versionOf(modified);
    return `${CONFIG.deliveryBase}/${encodeURIComponent(hash)}/previews/${r2}${encodePath(path)}.jpg${v ? `?v=${v}` : ''}`;
  }
  return fbPreviewUrl(hash, path, size, modified);
};

// The long edge of the lightbox preview previewUrl() gives, so the lightbox shows a 1600 px R2
// preview at its full size (and allows zooming into it).
export const lightboxLongEdge = (hash, path, modified) =>
  CONFIG.deliveryLongEdge[deliverySize(hash, path, CONFIG.lightboxSize, modified)] || CONFIG.lightboxLongEdge;

// When the share link expires, as a Date, or null (never, or not known). FileBrowser's public
// share API doesn't say; the publisher copies it into the manifest. So a share that isn't on R2
// (yet) shows no expiry.
export function shareExpiry(hash) {
  const expire = deliveries.get(hash)?.expire;
  return expire > 0 ? new Date(expire * 1000) : null;
}

// The photos and videos in an album and every album below it, in shooting order, from the
// manifest: [{ path, modified }]. null when the share isn't on R2.
export function albumMedia(hash, folderPath) {
  const files = deliveries.get(hash)?.previews?.files;
  if (!files) return null;
  return Object.keys(files).filter((p) => p.startsWith(folderPath) && !isCoverImage(p)).sort()
    .map((path) => ({ path, modified: files[path] }));
}

// An album's cover as published on R2: { path, modified }, or null when the share isn't on R2 (or
// the photo isn't). chosen: the cover picked in admin mode ("SHP04821.jpg", "Sub/SHP04821.jpg", or
// "Sub/" for that album's own cover). Without one: the album's first photo in shooting order, its
// own photos before those of albums inside it (what FileBrowser's folder preview shows).
export function deliveryCover(hash, folderPath, chosen) {
  const files = deliveries.get(hash)?.previews?.files;
  if (!files) return null;
  if (chosen && !chosen.endsWith('/')) {
    const path = folderPath + chosen;
    return files[path] ? { path, modified: files[path] } : null;
  }
  const base = chosen ? folderPath + chosen : folderPath;
  const photos = Object.keys(files)
    .filter((p) => p.startsWith(base) && !isCoverImage(p) && !/\.(mp4|m4v|mov)$/i.test(p)).sort();
  const own = photos.filter((p) => !p.slice(base.length).includes('/'));
  const path = own[0] || photos[0];
  return path ? { path, modified: files[path] } : null;
}

// The names of the albums inside a published folder that has no photos or videos of its own; []
// for any other folder (so its cover comes from its own photos), or when the share isn't on R2.
export function deliverySubfolders(hash, folderPath) {
  const files = deliveries.get(hash)?.previews?.files || {};
  const inside = Object.keys(files).filter((p) => p.startsWith(folderPath) && !isCoverImage(p))
    .map((p) => p.slice(folderPath.length));
  if (inside.some((p) => !p.includes('/'))) return [];
  return [...new Set(inside.map((p) => p.split('/')[0]))];
}

// Admin: where a share stands on R2, from its settings and its manifest (the publisher writes the
// manifest when a share is completely done, so there's no percentage). { state, text }, state one
// of ready / working / waiting / off; null when it can't be told (R2 unreachable).
export async function deliveryStatus(share) {
  const off = (why) => ({ state: 'off', text: `Not on R2: ${why}` });
  if (share.hasPassword) return off('it has a password');
  const portfolio = isPortfolio(share); // previews only, so no zips to wait for
  if (share.disableDownload && !portfolio) return off('downloads are off');
  if (share.customHash) return off('it has a custom link name');
  if (share.expire && share.expire * 1000 <= Date.now()) return off('the link has expired');
  if (!CONFIG.deliveryBase) return null;
  let manifest = null;
  try {
    const res = await fetch(`${CONFIG.deliveryBase}/${encodeURIComponent(share.hash)}/manifest.json`, {
      cache: 'no-cache', credentials: 'omit',
    });
    if (res.ok) manifest = await res.json();
    else if (res.status !== 404) return null;
  } catch {
    return null;
  }
  if (!manifest) return { state: 'waiting', text: 'Waiting: the publisher hasn’t finished this one yet' };
  if (!manifest.previews?.sizes?.includes(CONFIG.deliveryPreviews[CONFIG.lightboxSize])) {
    return { state: 'working', text: 'Working: old previews, being remade' };
  }
  if (portfolio) return { state: 'ready', text: 'Portfolio ready: previews on R2' };
  if (!manifest.zips) return { state: 'working', text: 'Working: previews ready, zips being built' };
  return { state: 'ready', text: 'Ready: previews and zips on R2' };
}

// When a photo was taken, as text that sorts in time order; undefined when not known.
export const takenAt = (hash, path) => deliveries.get(hash)?.taken?.[path];

// "Download all" from R2: the zips of this folder and of every folder below it (one zip per folder,
// each file in exactly one zip), as [{ url, name, size, files, folder, part, parts }] in folder
// order. null when the share has no zips on R2 (yet): then FileBrowser's zip as before.
export function deliveryZips(hash, folderPath) {
  const zips = deliveries.get(hash)?.zips;
  if (!zips) return null;
  const list = Object.keys(zips).sort()
    .filter((folder) => folder.startsWith(folderPath))
    .flatMap((folder) => zips[folder].map((z) => ({
      ...z, folder, url: `${CONFIG.deliveryBase}/${encodeURIComponent(hash)}/${encodePath(z.key)}`,
    })));
  return list.length ? list : null;
}

// One folder as it is now: { check: folderCheck of its own files (null without files), subs: names of
// the folders in it }. Remembered for a few minutes, so a check done when the page opened is ready
// when the client taps a download. listing: the folder's, if it was just loaded.
const FOLDER_STATE_MS = 5 * 60 * 1000;
const folderStates = new Map(); // hash + path -> { at, state: promise }
function folderState(hash, path, listing) {
  const key = hash + path;
  const known = folderStates.get(key);
  if (!listing && known && Date.now() - known.at < FOLDER_STATE_MS) return known.state;
  const state = Promise.resolve(listing || getListing(hash, path)).then((l) => {
    const files = (l.files || []).filter((f) => !f.hidden);
    return {
      check: files.length ? folderCheck(files) : null,
      subs: (l.folders || []).filter((d) => !d.hidden).map((d) => d.name),
    };
  });
  folderStates.set(key, { at: Date.now(), state });
  state.catch(() => folderStates.delete(key)); // a bad connection: ask again next time
  return state;
}

// { folder: check } of a folder and everything below it. All folders of a level are asked for at
// once: one by one took a second or more with ten folders, and far longer on a phone.
async function folderChecks(hash, path, listing) {
  const { check, subs } = await folderState(hash, path, listing);
  const below = await Promise.all(subs.map((name) => folderChecks(hash, `${path}${name}/`, null)));
  return Object.assign(check ? { [path]: check } : {}, ...below);
}

// The R2 zips, but only if they still match the folders: if files were added, removed or
// re-exported since the zips were built (say, while the publisher wasn't running), null, so the
// download uses FileBrowser's zip, which is always current. Called ahead of time when a page with a
// zip button opens, and again on the tap (then it's usually ready at once). listing: the one of
// folderPath itself, if already loaded.
export async function checkedDeliveryZips(hash, folderPath, listing) {
  const zips = deliveryZips(hash, folderPath);
  const expected = deliveries.get(hash)?.zipChecks;
  if (!zips || !expected) return zips; // a manifest from before zipChecks: trust it
  try {
    const actual = await folderChecks(hash, folderPath, listing);
    const want = Object.keys(expected).filter((folder) => folder.startsWith(folderPath));
    const same = want.length === Object.keys(actual).length
      && want.every((folder) => actual[folder] === expected[folder]);
    return same ? zips : null;
  } catch {
    return null; // can't check: FileBrowser's zip is the safe choice
  }
}

// "<count>-<hash>" of one folder's own files. Must stay identical to folder_check() in
// publisher/publish.py: per file a 32-bit FNV-1a of "name\nsize\nmodified" (UTF-8), added up.
const utf8 = new TextEncoder();
function folderCheck(files) {
  let total = 0;
  for (const f of files) {
    let h = 0x811c9dc5;
    for (const b of utf8.encode(`${f.name}\n${Math.trunc(f.size || 0)}\n${f.modified || ''}`)) {
      h = Math.imul(h ^ b, 0x01000193) >>> 0;
    }
    total = (total + h) >>> 0;
  }
  return `${files.length}-${total.toString(16).padStart(8, '0')}`;
}

export const downloadUrl =(hash, path) => apiUrl('/resources/download', { hash, file: path });

// paths: one folder ("/Album/") or a list of files. FileBrowser zips them all into one download.
export const zipUrl = (hash, paths) =>
  apiUrl('/resources/download', { hash, file: paths, algo: 'zip' });

// The folder's cover: its own hidden cover image (CONFIG.coverImage) if it has one, else the photo
// chosen in admin mode (CONFIG.coverFile), else null. Hidden files aren't in listings, so both are
// asked for by name.
export async function getCover(hash, folderPath) {
  if (IS_WEBSITE) return (await websiteFolder(folderPath).catch(() => ({}))).cover || null;
  const image = getJson('/resources', { hash, path: folderPath + CONFIG.coverImage }, hash)
    .then(() => CONFIG.coverImage, () => null);
  const chosen = getJson('/resources', { hash, path: folderPath + CONFIG.coverFile, content: 'true' }, hash)
    .then((file) => JSON.parse(file.content || '{}').cover || null)
    .catch(() => null); // no cover file (404), or unreadable: use FileBrowser's own cover
  return (await image) || chosen;
}

// A folder's own cover image: published with its previews, but not one of the album's photos.
const isCoverImage = (path) => path.endsWith(`/${CONFIG.coverImage}`);

// A folder's text for the website (its page.md, js/site.js), or null if it has none.
export async function getPage(hash, folderPath) {
  try {
    if (IS_WEBSITE) return (await websiteFolder(folderPath)).page;
    const file = await getJson('/resources', { hash, path: `${folderPath}page.md`, content: 'true' }, hash, { cache: 'no-cache' });
    return typeof file.content === 'string' ? file.content : null;
  } catch {
    return null;
  }
}

// The order chosen in admin mode (CONFIG.orderFile in the folder): { albums, files }, or null.
export async function getOrder(hash, folderPath) {
  try {
    if (IS_WEBSITE) return (await websiteFolder(folderPath)).order;
    const file = await getJson('/resources', { hash, path: folderPath + CONFIG.orderFile, content: 'true' }, hash, { cache: 'no-cache' });
    return JSON.parse(file.content || 'null');
  } catch {
    return null; // none (404), or unreadable: the normal order
  }
}

// ---- Admin mode only: album covers and order ----------------------------------------------------------

async function adminWrite(method, path, body) {
  const url = apiUrl('/resources', { hash: CONFIG.adminSlug, path, ...(method === 'POST' ? { override: 'true' } : {}) });
  let res;
  try {
    res = await fetch(url, { method, credentials: 'same-origin', body });
  } catch {
    throw new ApiError(0, 'Network error');
  }
  if (!res.ok && !(method === 'DELETE' && res.status === 404)) throw new ApiError(res.status, res.statusText);
}

export const setCover = (folderPath, fileName) =>
  adminWrite('POST', folderPath + CONFIG.coverFile, JSON.stringify({ cover: fileName }));
export const clearCover = (folderPath) => adminWrite('DELETE', folderPath + CONFIG.coverFile);
// order: { albums, files }, or null to go back to the normal order.
export const saveOrder = (folderPath, order) => (order
  ? adminWrite('POST', folderPath + CONFIG.orderFile, JSON.stringify(order))
  : adminWrite('DELETE', folderPath + CONFIG.orderFile));

// ---- Admin mode only: share links (needs Stef's FileBrowser login) -------------------------

// Logs in to FileBrowser the way its own login page does: the password in a header (never in the
// address), and FileBrowser answers by setting its login cookie, which every admin request then
// carries. Nothing is kept here. Throws ApiError: 401/403 for a wrong password.
export async function adminLogin(password) {
  const query = new URLSearchParams({ username: CONFIG.adminUser, recaptcha: '' });
  let res;
  try {
    res = await fetch(`${CONFIG.adminApiBase}/auth/login?${query}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Password': encodeURIComponent(password), 'X-Secret': '' },
    });
  } catch {
    throw new ApiError(0, 'Network error');
  }
  if (!res.ok) {
    let message = '';
    try { message = JSON.parse(await res.text()).message || ''; } catch { /* plain text or nothing */ }
    throw new ApiError(res.status, message || res.statusText);
  }
}

const ADMIN = CONFIG.adminSlug;

// Existing share links for a folder or file, newest first.
export async function getSharesFor(path) {
  const shares = await getJson('/share', { hash: ADMIN, path }, ADMIN);
  return (Array.isArray(shares) ? shares : []).reverse();
}

// Deletes one share link. (Built by hand: apiUrl() uses `hash` for "which gallery", but here it's
// the share's own hash.)
export async function deleteShare(shareHash) {
  let res;
  try {
    res = await fetch(`${CONFIG.adminApiBase}/share?hash=${encodeURIComponent(shareHash)}`, {
      method: 'DELETE', credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'Network error');
  }
  if (!res.ok && res.status !== 404) throw new ApiError(res.status, res.statusText);
}

// A new link with exactly the settings FileBrowser's own share form sends (CONFIG.adminShareDefaults).
// overrides: settings that differ (a portfolio link).
export const createShare = (path, overrides = {}) =>
  getJson('/share', { hash: ADMIN }, ADMIN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...CONFIG.adminShareDefaults, ...overrides, path, source: CONFIG.adminSource }),
  });
