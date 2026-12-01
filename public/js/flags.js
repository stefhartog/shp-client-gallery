// Photos the client flagged for editing. Kept on the client's device (localStorage), per share,
// by path inside the share (so the same name in two albums counts separately). Nothing is sent
// anywhere until the client presses "Send to Stef", which shares the file names as text.
import { CONFIG } from './config.js';

const key = (hash) => `flags:${hash}`;

// Read from storage once per share and kept in memory: a big folder checks every photo on each
// change, and reading the stored list each time made that slow with hundreds of photos.
const cache = new Map(); // hash → Set of paths

function load(hash) {
  if (!cache.has(hash)) {
    let set;
    try {
      set = new Set(JSON.parse(localStorage.getItem(key(hash)) || '[]'));
    } catch {
      set = new Set();
    }
    cache.set(hash, set);
  }
  return cache.get(hash);
}

// Another tab of the gallery changed the flags: read them again next time.
window.addEventListener('storage', (e) => {
  if (e.key?.startsWith('flags:')) {
    const hash = e.key.slice('flags:'.length);
    cache.delete(hash);
    window.dispatchEvent(new CustomEvent('flags:change', { detail: { hash } }));
  }
});

function save(hash, set) {
  cache.set(hash, set);
  try {
    if (set.size) localStorage.setItem(key(hash), JSON.stringify([...set]));
    else localStorage.removeItem(key(hash));
  } catch { /* storage full or blocked: the flags still work until the page is closed */ }
  window.dispatchEvent(new CustomEvent('flags:change', { detail: { hash } }));
}

export const isFlagged = (hash, path) => load(hash).has(path);

export function setFlagged(hash, paths, on) {
  const set = load(hash);
  for (const p of [].concat(paths)) {
    if (on) set.add(p);
    else set.delete(p);
  }
  save(hash, set);
}

export const toggleFlag = (hash, path) => {
  const on = !isFlagged(hash, path);
  setFlagged(hash, path, on);
  return on;
};

export const flagCount = (hash) => load(hash).size;

// "SHP04752, SHP04753": what Stef pastes into Lightroom's search bar. Sorted (shooting order),
// without duplicates, and without the extension unless config says otherwise (the export is
// .JPG, the original in Lightroom usually a raw file, so "SHP04752.JPG" might not match).
export function flagList(hash) {
  // A one-file share keeps its file at "/", which has no name; leave that out.
  const names = [...load(hash)].map((path) => path.split('/').filter(Boolean).pop()).filter(Boolean)
    .map((name) => (CONFIG.flagListWithExtension ? name : name.replace(/\.[^.]+$/, '')));
  return [...new Set(names)]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
    .join(', ');
}
