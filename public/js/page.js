// Turns a page.md (docs/WEBSITE.md) into a page. Understands just enough Markdown for this site, and
// builds the elements itself, so a text file can never put code on the page.
import { h } from './dom.js';

// Lines at the top that are settings, not facts to show. Everything else up there is a fact.
const SETTINGS = ['until', 'hidden', 'button', 'summary', 'instagram', 'patreon'];

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// "1 March 2027" or "2027-03-01" -> the end of that day; null when it's something else.
function endOfDay(text) {
  let m = /^(\d{4})-(\d\d?)-(\d\d?)$/.exec(text);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59);
  m = /^(\d\d?)\s+([a-z]{3,})\.?\s+(\d{4})$/i.exec(text);
  const month = m ? MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) : -1;
  return month < 0 ? null : new Date(Number(m[3]), month, Number(m[1]), 23, 59, 59);
}

/**
 * The text of a page.md as { title, settings, facts, body, after, photosFirst, until, isTrip, isOver, isHidden }.
 * title: the "# Title" line, or null. facts: [["When", "1-5 March 2027"], …] in the file's order.
 * body / after: the text above and below the photos ("[photos]" on a line of its own splits it).
 * photosFirst: with "[photos 5]" only the first 5 go there and the rest below all text; else null.
 */
export function parsePage(text) {
  const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').trim().split('\n');
  const settings = {};
  const facts = [];
  while (lines.length) {
    const m = /^([A-Z][A-Za-z ]{0,24}):\s+(.+)$/.exec(lines[0].trim());
    if (!m) break;
    const key = m[1].toLowerCase();
    if (SETTINGS.includes(key)) settings[key] = m[2].trim();
    else facts.push([m[1], m[2].trim()]);
    lines.shift();
  }
  while (lines.length && !lines[0].trim()) lines.shift();
  let title = null;
  if (/^#\s+/.test(lines[0] || '')) title = lines.shift().replace(/^#\s+/, '').trim();
  const marker = /^\s*\[photos(?:\s+(\d+))?\]\s*$/im;
  const [body, count, ...after] = lines.join('\n').split(marker).map((part) => part ?? '');
  const until = settings.until ? endOfDay(settings.until) : null;
  return {
    title, settings, facts, body: body.trim(), after: after.filter((_, i) => i % 2 === 0).join('\n').trim(),
    photosFirst: Number(count) || null,
    isTrip: facts.some(([key]) => key.toLowerCase() === 'when'),
    until, isOver: !!until && until < new Date(),
    isHidden: /^(yes|true|on)$/i.test(settings.hidden || ''), // no card and not in the menu, but the page works
  };
}

// **bold**, *italic* and [text](https://…) inside a line.
function inline(text) {
  const out = [];
  const pattern = /\*\*(.+?)\*\*|\*(\S(?:.*?\S)?)\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let from = 0;
  for (const m of text.matchAll(pattern)) {
    out.push(text.slice(from, m.index));
    if (m[1]) out.push(h('strong', {}, ...inline(m[1])));
    else if (m[2]) out.push(h('em', {}, ...inline(m[2])));
    else out.push(h('a', { href: m[4], target: '_blank', rel: 'noopener' }, m[3]));
    from = m.index + m[0].length;
  }
  out.push(text.slice(from));
  return out.filter((part) => part !== '');
}

/**
 * The text as elements: paragraphs, "- " lists, "## " headings, and "### " headings that fold open
 * (questions). "[instagram]", "[patreon]" or "[contact]" (both) on a line of its own becomes
 * buttons(that word).
 * Returns null for an empty text.
 */
export function renderText(text, buttons = () => null) {
  if (!text) return null;
  const root = h('div', { class: 'page-text' });
  let into = root;      // where the next paragraph goes: the page, or inside an open question
  let paragraph = [];
  let list = null;
  const flush = () => {
    if (paragraph.length) into.append(h('p', {}, ...inline(paragraph.join(' '))));
    paragraph = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const heading = /^(#{2,3})\s+(.+)$/.exec(line);
    const item = /^[-*•]\s+(.+)$/.exec(line);
    if (!item && list && (!line || heading)) list = null;
    const marker = /^\[(instagram|patreon|contact)\]$/i.exec(line);
    if (marker) {
      flush();
      list = null;
      into.append(buttons(marker[1].toLowerCase()) || '');
    } else if (heading) {
      flush();
      into = root;
      if (heading[1].length === 2) root.append(h('h2', {}, ...inline(heading[2])));
      else {
        into = h('div', { class: 'page-answer' });
        root.append(h('details', {}, h('summary', {}, ...inline(heading[2])), into));
      }
    } else if (item) {
      flush();
      if (!list) { list = h('ul'); into.append(list); }
      list.append(h('li', {}, ...inline(item[1])));
    } else if (line && list) {
      list.lastChild.append(' ', ...inline(line)); // a list item that runs on
    } else if (line) {
      paragraph.push(line);
    } else {
      flush();
    }
  }
  flush();
  return root;
}
