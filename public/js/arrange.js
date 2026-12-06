// Admin, on a computer: put a folder's albums and photos in your own order by dragging them.
// Shown as plain equal tiles (the normal rows would reshuffle with every move). Saving writes a
// small hidden file in the folder (CONFIG.orderFile); the files themselves aren't touched.
import { h } from './dom.js';
import { showToast } from './menu.js';

const DRAG_START = 5; // px before a press counts as a drag
const EDGE = 80;      // px from the top or bottom of the window where dragging scrolls the page

/** items in the order of names; items that aren't in names keep their own order, at the end. */
export function applyOrder(items, names) {
  if (!names?.length) return items;
  const place = new Map(names.map((name, i) => [name, i]));
  const at = (item) => place.get(item.name) ?? Infinity;
  return [...items].sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
}

const sameOrder = (a, b) => a.length === b.length && a.every((name, i) => name === b[i]);

// One group of tiles (the albums, or the photos) that can be dragged among each other.
function tileGroup(items, onChange) {
  const grid = h('div', { class: 'arrange-grid' }, items.map((item) =>
    h('div', { class: 'arrange-tile', tabindex: '0', title: item.name, 'data-name': item.name },
      item.img, item.label ? h('span', { class: 'arrange-label' }, item.label) : null)));

  let drag = null; // { tile, startX, startY, x, y, ghost, frame }

  function moveTo(x, y) {
    const over = document.elementFromPoint(x, y)?.closest('.arrange-tile');
    if (!over || over === drag.tile || over.parentNode !== grid) return;
    // Take over the place of the tile under the pointer; the ones between shift along.
    const before = over.compareDocumentPosition(drag.tile) & Node.DOCUMENT_POSITION_FOLLOWING;
    if (before) over.before(drag.tile); else over.after(drag.tile);
    onChange();
  }

  function step() { // runs while dragging: the copy under the pointer, and scrolling at the edges
    const { ghost, x, y } = drag;
    ghost.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    const bottom = window.innerHeight - EDGE;
    const speed = y < EDGE ? y - EDGE : y > bottom ? y - bottom : 0;
    if (speed) window.scrollBy(0, speed / 4);
    moveTo(x, y);
    drag.frame = requestAnimationFrame(step);
  }

  function end() {
    if (!drag) return;
    cancelAnimationFrame(drag.frame);
    drag.ghost?.remove();
    drag.tile.classList.remove('is-dragging');
    drag = null;
  }

  grid.addEventListener('pointerdown', (e) => {
    const tile = e.target.closest('.arrange-tile');
    if (!tile || e.button !== 0) return;
    end();
    drag = { tile, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY };
    grid.setPointerCapture(e.pointerId); // keep following outside the grid
  });
  grid.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (drag.ghost || Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < DRAG_START) return;
    const size = drag.tile.getBoundingClientRect();
    drag.ghost = drag.tile.cloneNode(true);
    drag.ghost.classList.add('arrange-ghost');
    drag.ghost.style.width = `${size.width}px`;
    document.body.append(drag.ghost);
    drag.tile.classList.add('is-dragging');
    step();
  });
  grid.addEventListener('pointerup', (e) => {
    if (drag?.ghost) moveTo(e.clientX, e.clientY); // a quick flick: don't miss the last bit
    end();
  });
  grid.addEventListener('pointercancel', end);

  // Keyboard, for the tile last clicked: arrows move it one place, Home / End to the front or back.
  grid.addEventListener('keydown', (e) => {
    const tile = e.target.closest('.arrange-tile');
    if (!tile || drag) return;
    const moves = {
      ArrowLeft: () => tile.previousElementSibling?.before(tile),
      ArrowRight: () => tile.nextElementSibling?.after(tile),
      Home: () => grid.prepend(tile),
      End: () => grid.append(tile),
    };
    if (!moves[e.key]) return;
    e.preventDefault();
    moves[e.key]();
    tile.focus();
    tile.scrollIntoView({ block: 'nearest' });
    onChange();
  });

  return {
    grid,
    names: () => [...grid.children].map((tile) => tile.dataset.name),
    sortLike: (names) => {
      const tiles = new Map([...grid.children].map((tile) => [tile.dataset.name, tile]));
      grid.append(...names.map((name) => tiles.get(name)));
      onChange();
    },
    stop: end,
  };
}

/**
 * albums, photos: [{ name, img, label? }] in their current order.
 * byName: { albums, files }: the names in the normal order, to go back to.
 * mount(content, buttons): puts the screen on the page.
 * save(order): stores { albums, files }, or removes the stored order when null.
 * done(order): called when finished; order is undefined when nothing was saved.
 */
export function openArrange({ title, albums, photos, byName, mount, save, done }) {
  const saveBtn = h('button', { type: 'button', class: 'button', onclick: onSave }, 'Save');
  const resetBtn = h('button', { type: 'button', class: 'button secondary', onclick: onReset }, 'Normal order');
  const albumTiles = tileGroup(albums, update);
  const photoTiles = tileGroup(photos, update);
  const current = () => ({ albums: albumTiles.names(), files: photoTiles.names() });
  const same = (a, b) => sameOrder(a.albums, b.albums) && sameOrder(a.files, b.files);
  const start = current();
  let saved; // what was stored, once it is
  let closing = false;
  const session = Date.now(); // tells our history step from one left behind by a reload

  function update() {
    saveBtn.disabled = same(current(), start);
    resetBtn.disabled = same(current(), byName);
  }

  function onReset() {
    albumTiles.sortLike(byName.albums);
    photoTiles.sortLike(byName.files);
  }

  async function onSave() {
    const order = same(current(), byName) ? null : current(); // the normal order needs no file
    saveBtn.disabled = true;
    try {
      await save(order);
    } catch (err) {
      showToast(err.status === 401 ? 'Your login ran out. Reload the page to log in again.' : 'Couldn’t save the order');
      update();
      return;
    }
    saved = order;
    closing = true;
    showToast(order ? 'Order saved' : 'Back to the normal order');
    history.back();
  }

  // The browser's back button leaves this screen, not the folder, and asks before losing changes.
  const changed = () => !closing && !same(current(), start);
  function onPopState() {
    if (history.state?.arrange === session) return; // the help was closed, we're still here
    if (changed() && !window.confirm('Stop without saving the new order?')) {
      history.pushState({ arrange: session }, '');
      return;
    }
    window.removeEventListener('popstate', onPopState);
    window.removeEventListener('beforeunload', onLeave);
    albumTiles.stop();
    photoTiles.stop();
    done(saved);
  }
  const onLeave = (e) => { if (changed()) e.preventDefault(); };
  history.pushState({ arrange: session }, '');
  window.addEventListener('popstate', onPopState);
  window.addEventListener('beforeunload', onLeave);

  mount(
    h('div', { class: 'arrange' },
      h('section', { class: 'hero' },
        h('p', { class: 'admin-tag' }, 'Admin'),
        h('h1', { class: 'title' }, `Arrange ${title}`),
        h('p', { class: 'meta' }, 'Drag into the order you want. Or click one and use the arrow keys, Home and End.')),
      albums.length ? h('h2', { class: 'arrange-heading' }, 'Albums') : null,
      albums.length ? albumTiles.grid : null,
      photos.length && albums.length ? h('h2', { class: 'arrange-heading' }, 'Photos') : null,
      photos.length ? photoTiles.grid : null),
    h('div', { class: 'actions-group' },
      h('button', { type: 'button', class: 'button secondary', onclick: () => history.back() }, 'Cancel'),
      resetBtn, saveBtn));
  update();
}
