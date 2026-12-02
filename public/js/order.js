// The order of photos and videos in a folder, when Stef hasn't arranged it himself (arrange.js).

export const sortByName = (a, b) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

const numberOf = (name) => {
  const m = /^(\D*)(\d{4,5})(?!\d)/.exec(name);
  return m && Number(m[2]) <= 9999 ? { prefix: m[1].toLowerCase(), n: Number(m[2]) } : null;
};

/**
 * Puts some of the items in another order and leaves the rest where they are: the chosen ones are
 * sorted among the places they already have.
 */
function reorder(items, chosen, compare) {
  const places = items.map((item, i) => i).filter((i) => chosen(items[i]));
  const sorted = places.map((i) => items[i]).sort(compare);
  const out = [...items];
  places.forEach((place, i) => { out[place] = sorted[i]; });
  return out;
}

/**
 * Cameras number up to 9999 and start again at 0001. By name, the end of such a shoot would come
 * first. A folder with numbers near both ends and a big hole in between had a restart: the low
 * numbers then go after the high ones. items: sorted by name.
 */
export function fixCounter(items) {
  const groups = new Map(); // per prefix ("SHP"): its numbers, low to high
  for (const item of items) {
    const num = numberOf(item.name);
    if (num) groups.set(num.prefix, [...(groups.get(num.prefix) || []), num.n]);
  }
  let out = items;
  for (const [prefix, list] of groups) {
    const numbers = [...list].sort((a, b) => a - b);
    let hole = 0;
    let lastLow = 0; // the highest number before the biggest hole
    for (let i = 1; i < numbers.length; i++) {
      if (numbers[i] - numbers[i - 1] > hole) {
        hole = numbers[i] - numbers[i - 1];
        lastLow = numbers[i - 1];
      }
    }
    if (hole < 5000 || numbers[0] > 1000 || numbers.at(-1) < 9000) continue;
    const isLow = (item) => numberOf(item.name).n <= lastLow;
    out = reorder(out, (item) => numberOf(item.name)?.prefix === prefix, (a, b) => isLow(a) - isLow(b));
  }
  return out;
}

/**
 * By the date taken, where it's known. takenOf(item): text that sorts in time order, or undefined
 * (videos, and photos whose date was left out on export). Those keep the place their name gives them.
 * items: in the order to fall back on, which also decides between photos of the same moment.
 */
export function byDateTaken(items, takenOf) {
  return reorder(items, takenOf, (a, b) => {
    const [x, y] = [takenOf(a), takenOf(b)];
    return x < y ? -1 : x > y ? 1 : 0;
  });
}
