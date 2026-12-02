# The website

The website is a folder on the NAS, shown through a **portfolio link** (`docs/SPEC.md`, "Portfolio").
What turns a portfolio into a website is a file called `page.md` in its top folder.

```
Website/
  page.md                 landing page: title, intro, Instagram, Patreon
  Lanzarote 2027/         a trip: wide card on top
    page.md
    photos…
  Fitness/  Beach/        genres: ordinary cards, no page.md needed
  Rates and contact/
    page.md               only text: a line with an arrow
```

## Setting it up

1. Make the folder in FileBrowser and put the texts and photos in.
2. In `/gallery/admin`, right-click it → **Portfolio link**. That link is the website.

Texts show up as soon as someone opens or refreshes the page. New photos work right away too, from the
NAS at first; within about a minute the publisher starts putting them on R2.

After that it's all in the folder: a new subfolder is a new card, and removing one removes its card.
Covers and order work as everywhere: **Use as album cover** on a photo, **Arrange** in the folder.

## Which card a subfolder gets

| Subfolder has | Card |
|---|---|
| a `page.md` with a `When:` line | wide, on top, with the dates. Several trips: the nearest first (by `Until`) |
| photos or subfolders | the usual stack |
| only a `page.md` | a line of text with an arrow, at the bottom |

Once the `Until` date has passed, the card is gone. The page still opens for who has its link, with
"This trip is over" at the top and no button.

The **menu** in the top bar (☰) lists *Home* and the same pages as the cards on the landing page, in the
same order. There's nothing to keep up to date.

## page.md

Edit it in FileBrowser. Facts and settings come first, one per line, then the text:

```
When: 1–5 March 2027
Where: Lanzarote, Canary Islands
Price: €699 excl. VAT
Summary: Four days of shooting from a private villa.
Button: Ask for a spot
Until: 1 March 2027

# Lanzarote 2027

## The idea

Text. An empty line starts a new paragraph. **Bold**, *italic*, [a link](https://example.com).

- a list
- another point

[photos]

## Good to know

### What's included?

This folds open when someone taps the question.
```

- **Settings**, which aren't shown as facts:
  - `Summary`: one sentence, on the card and under the title.
  - `Until`: the last day to show the card: `1 March 2027` or `2027-03-01`.
  - `Button`: the text on the button to Instagram, at the very bottom of the page. A trip has one anyway
    ("Ask for a spot").
  - On the landing page only: `Instagram` and `Patreon` (your name there). They're used by the
    buttons below and by the one on a trip.
- **Every other line** at the top (`When`, `Where`, `Price`, anything) is a fact in the list under the title. The folder's
  cover comes below that list.
- `# Title` is optional; without it, the folder's name is used. On the landing page it's the big line.
- `[photos]` on its own line puts the text after it below the photos. Without it, all text comes first.
- `[instagram]` or `[patreon]` on its own line shows that button there, on any page; `[contact]` shows
  both next to each other. Now only used on *Rates and contact*.

## How it works

`js/site.js` reads the texts and draws the cards and pages, `js/page.js` turns the text into elements
(only what's listed above; anything else, also HTML, is shown as plain text), and `css/site.css` is the
look. The photos, lightbox and previews on R2 are the gallery's own.

## Before it goes public

An address of its own, letting search engines in (`robots` in `index.html`), a title and photo when a
link is shared in WhatsApp or on Instagram, and hosting on Cloudflare so it stays up when the server is
off.
