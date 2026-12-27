# The website

The website is a folder on the NAS, shown through a **portfolio link** (`docs/SPEC.md`, "Portfolio").
What turns a portfolio into a website is a file called `page.md` in its top folder.

```
Website/
  page.md                 landing page: title, intro, Instagram, Patreon
  Lanzarote 2027/         a trip: wide card on top
    page.md
    photos…
  Portfolio/              wide card, like a trip but without dates
    page.md               (only a Summary line, or nothing at all)
    Fitness/  Beach/      genres: ordinary cards, no page.md needed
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

**A video** in the folder plays at the top of the page, in the place of the cover. The card still shows a
photo, so give the folder a cover.

**A cover that isn't on the page:** save a photo in the folder as `.cover.jpg`. Starting with a dot
makes it hidden: it's not among the photos, only on the card, at the top of the page and in the
picture when its link is shared. It goes before **Use as album cover**; delete it to go back. For the
wide cards a 16:9 picture fits exactly, on every screen (1600 × 900 is plenty). Hidden files
don't show in FileBrowser's list unless its settings show them.

## Which card a subfolder gets

| Subfolder has | Card |
|---|---|
| a `page.md` with a `When:` line | wide, on top, with the dates. Several trips: the nearest first (by `Until`) |
| a `page.md` and photos or subfolders | wide too, without dates, below the trips (the portfolio) |
| photos or subfolders | the usual stack |
| only a `page.md` | a line of text with an arrow, at the bottom |

Once the `Until` date has passed, the card is gone. The page still opens for who has its link, with
"This trip is over" at the top and no button.

The **menu** in the top bar (☰) lists *Home* and the same pages as the cards on the landing page, in the
same order. There's nothing to keep up to date.

**A page only for who has the link:** put `Hidden: yes` at the top of its `page.md`. It gets no card and no
place in the menu, and search engines are asked to leave it out, but its address works as usual. Take the
line out and it's a normal page again. It isn't secret: anyone with the address can open it.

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
  - `Hidden`: `yes` for a page without a card or a place in the menu.
  - `Button`: the text on the button to Instagram, at the very bottom of the page. A trip has one anyway
    ("Ask for a spot").
  - On the landing page only: `Instagram` and `Patreon` (your name there). They're used by the
    buttons below and by the one on a trip.
- **Every other line** at the top (`When`, `Where`, `Price`, anything) is a fact in the list under the title. The folder's
  cover comes below that list.
- `# Title` is optional; without it, the folder's name is used. On the landing page it's the big line.
- `[photos]` on its own line puts the text after it below the photos. Without it, all text comes first.
  With a number, `[photos 5]`, only the first 5 photos go there and the rest come below all the text.
  Which ones are first: **Arrange** in the folder.
- `[instagram]` or `[patreon]` on its own line shows that button there, on any page; `[contact]` shows
  both next to each other. Now only used on *Rates and contact*.

## How it works

`js/site.js` reads the texts and draws the cards and pages, `js/page.js` turns the text into elements
(only what's listed above; anything else, also HTML, is shown as plain text), and `css/site.css` is the
look. The photos, lightbox and previews on R2 are the gallery's own.

## On Cloudflare

The website can also run entirely on Cloudflare, at its own address and without the server at home:

```
Website folder → publisher → R2: website/site.json + website/previews/…
                                      ↓
GitHub (public/) → Cloudflare Worker "shp-website" → visitor
```

- **The publisher** writes everything the pages need (texts, photos, covers, order) to one file,
  `site.json`, with its own copies of the photos next to it. Any change in the folder shows up after its
  next run; only while it's uploading a big new gallery it can take longer.
- **The Worker** (`deploy/website-worker.js`, settings in `wrangler.jsonc`) serves `public/`, the same
  files as the gallery, marked as the website. Cloudflare puts a new version live by itself on every push
  to `main`.
- **Moved pages:** an address that's gone leads to the page that replaced it (`OLD_PAGES` in
  `wrangler.jsonc`), or to the one folder with the same name elsewhere: `/Beach` to `/Portfolio/Beach`
  after Beach was moved into Portfolio.
- **Pages whose `Until` date has passed aren't there at all**, with everything in them: fine for templates
  and drafts. An old link to one says the page isn't here anymore.
- **The share stays needed:** the publisher reads the folder through the portfolio link. If that link is
  deleted, the last version of the website stays up and the log says so. To take the website down, remove
  the address from the Worker.
- **Videos:** copied to R2 as they are (nothing makes them smaller), so export them for the web: mp4, H.264,
  1080p, about 2000 Kb/s, "Network Optimization" on in DaVinci Resolve. Over 500 MB or not an mp4: left out,
  and the log says so.
- The link `files.stefhartog.com/gallery/<hash>` keeps working as a preview: it shows changes right away.

### When a link is shared

On Cloudflare, every page has its own title, text and picture for WhatsApp, Instagram and the like:

- **Picture:** the page's cover (`.cover.jpg`, else **Use as album cover**), else its first photo. The home page and pages
  without photos, such as the rates, get the logo (`public/assets/share-logo.png`; a new logo needs a new file
  name, or apps keep the old one). The publisher makes a wide version of the photos
  (1200 × 630) that keeps heads whole (`SHARE_CROP` in `publish.py`).
- **Text:** the title, with the dates of a trip and the `Summary` line. On the home page, the first line.

Another cover is a new picture with a new address, so it can't be mixed up with the old one. But apps remember
what a *link* looked like: messages already sent don't change, and a link shared recently can keep the old
picture for a while. Facebook's Sharing Debugger (developers.facebook.com/tools/debug) makes Facebook
and Instagram look again; for WhatsApp, share the link with `?2` behind it.

### Setting it up, at a test address

1. Put the new `publish.py` on the server and restart `shp-publisher`. The log says
   `website: updated (6 pages, 16 photos; …)`, and https://dl.stefhartog.com/website/site.json opens.
2. Cloudflare dashboard → **Workers & Pages** → **Create application** → GitHub → allow access to only the
   repository `shp-client-gallery` and pick it.
3. Name: `shp-website` (it must be the same as in `wrangler.jsonc`). Build command: empty. Deploy command:
   `npx wrangler deploy`. Production branch: `main`. **Save and Deploy**.
4. Open the address it gives, `https://shp-website.<account>.workers.dev`. Search engines are kept out there.

### Its real address

1. Fill it in at `SITE_HOST` in `wrangler.jsonc`, without `www`, and push. Search engines are let in only there.
   `OLD_PAGES` in the same file says where the old website's addresses lead; capitals don't matter.
2. In the domain's **DNS** → **Records**, take a screenshot. Then delete only the old website's records: type
   A, AAAA or CNAME, named `stefhartog.com` (or `@`) and `www`. **Leave MX and TXT (email), `files` and `dl`
   alone.**
3. Right after: **Workers & Pages** → `shp-website` → **Settings** → **Domains & Routes** → **Add** → **Custom
   Domain** → `stefhartog.com`. Then the same for `www.stefhartog.com`, which leads to the first.
   Cloudflare makes the DNS records and the certificate, which can take a few minutes.
4. To go back: remove both custom domains and put the old records back. So keep the old website for a while.

### Trying it on this PC

`python dev/devserver.py --website` shows it at http://localhost:8080/, with the pages from R2.

Free plan (checked December 2026): 100,000 Worker requests a day, and a visit takes about two. Scripts,
styles and photos don't count.
