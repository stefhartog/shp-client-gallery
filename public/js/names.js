// Folder names as clients see them. Shoot folders start with the date, "2025_03_12_Anna_Studio":
// show that as "Anna Studio" with "12 March 2025" next to it. Names without a date at the
// start only get their underscores turned into spaces.

const DATED = /^(\d{4})_(\d{2})_(\d{2})(?:[_ -]+(.*))?$/;

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

const tidy = (text) => text.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();

/** "2025_03_12_Anna_Studio" → { title: "Anna Studio", date: "12 March 2025" }. */
export function splitFolderName(name) {
  const m = DATED.exec(name || '');
  if (m) {
    const [, y, mo, d, rest] = m;
    const when = new Date(Number(y), Number(mo) - 1, Number(d));
    // Only a real date counts ("2025_13_45" is just a name).
    if (when.getMonth() === Number(mo) - 1 && when.getDate() === Number(d)) {
      return { title: tidy(rest || '') || dateFormat.format(when), date: rest ? dateFormat.format(when) : null };
    }
  }
  return { title: tidy(name || ''), date: null };
}
