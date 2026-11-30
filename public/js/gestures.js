// Right-click and long-press, as one "menu" gesture.
//
// Desktop browsers fire "contextmenu" on right-click. Android also fires it on long-press, but iOS
// never does, so for touch we time the press ourselves and ignore the browser's own event.

const LONG_PRESS_MS = 450;
const MOVE_TOLERANCE = 10; // px a finger may drift before a press counts as a scroll or swipe

/**
 * el: the element to watch.
 * onMenu(x, y, event): called on right-click or long-press.
 * filter(target): optional; only react when it returns true (e.g. only on the photo itself).
 * Returns { wasLongPress() }: true once for the tap that ends a long-press, so it can be ignored.
 */
export function watchMenuGesture(el, onMenu, filter = () => true) {
  let timer = null;
  let start = null;
  let fired = false;
  let lastPointer = 'mouse';
  const cancel = () => { clearTimeout(timer); timer = null; };

  el.addEventListener('pointerdown', (e) => {
    lastPointer = e.pointerType;
    if (e.pointerType !== 'touch' || !e.isPrimary || !filter(e.target)) return;
    fired = false;
    start = { x: e.clientX, y: e.clientY };
    cancel();
    timer = setTimeout(() => {
      fired = true;
      navigator.vibrate?.(10);
      onMenu(start.x, start.y, e);
    }, LONG_PRESS_MS);
  });
  el.addEventListener('pointermove', (e) => {
    if (timer && Math.hypot(e.clientX - start.x, e.clientY - start.y) > MOVE_TOLERANCE) cancel();
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(type, cancel);

  el.addEventListener('contextmenu', (e) => {
    if (!filter(e.target)) return;
    e.preventDefault();
    if (lastPointer === 'touch') return; // a long-press: our timer has handled it
    onMenu(e.clientX, e.clientY, e);
  });

  return {
    wasLongPress: () => { const f = fired; fired = false; return f; },
  };
}
