# CLAUDE.md

Guide for working on Arif Hossain's personal website, https://mhossain06.github.io.
Read `memory.md` (decisions and preferences) and `progress.md` (status and open items) before changing anything, and update both when you finish.

## What this is
A plain HTML, CSS and JavaScript site hosted on GitHub Pages. There is no build step and no framework. Whatever is on `main` is live within a minute or two.

## Files
| Path | Purpose |
|---|---|
| `index.html` | Home: banner, result viewer, work areas, career, latest papers |
| `research.html` | 19 projects in three groups |
| `publications.html` | Journals, conferences, talks, posters, theses |
| `gallery.html` | Animations and images in four groups |
| `awards.html` | Awards, grants and scholarships |
| `contact.html` | Email and profile links |
| `css/site.css` | All styles. Colors are variables at the top |
| `js/main.js` | Mobile menu, home page result viewer, key number count-up, footer year |
| `fonts/` | Barlow and Barlow Condensed, self-hosted (license in `OFL.txt`) |
| `img/hero-*.jpg` | One banner image per page |
| `img/share.jpg` | Preview image when the site is shared (1200 x 630) |
| `_config.yml` | Keeps these notes off the published website |

## Shared parts
The header and footer are repeated in all six HTML files. A change to the menu, email or footer links must be made in every file. The current page's menu link carries `aria-current="page"`.

## Common edits
- **Add a paper:** copy an `<article class="pub-item">` in `publications.html` into the right `pub-year-group`, newest year first. Check title, authors, year, volume and DOI against Crossref (`https://api.crossref.org/works/<DOI>`). If it is one of the three newest, update "Latest papers" in `index.html`.
- **Add a project:** copy a `<article class="research-entry">` in `research.html` and give it a unique `id`.
- **Add a gallery item:** copy a `<div class="gallery-card">` in `gallery.html`, with real `alt` text.
- **Add an award:** copy a `<div class="award-card">` in `awards.html`.
- **Change a key number:** edit the text in `.figures` in `index.html`, such as `<strong>1,200+</strong>`. The count-up reads it from there and always adds a `+`.
- **Change the result viewer:** edit the `data-*` values on the buttons in `index.html`. The first button's content is also written out in the `.stage` block below it.

## Style rules
- Navy `--navy`, teal `--teal` and amber `--amber`, taken from the home banner image. Headings in Barlow Condensed, text in Barlow.
- Square corners, no shadows, no scroll animations, except the key numbers on the home page, which count up once when they come into view.
- White or light text on navy; dark text on teal, amber and white. Keep contrast at 4.5:1 or better.
- Show scientific figures whole on white (`object-fit: contain`). Never crop them.
- Keep banner images under about 0.5 MB.

## Before publishing
1. Serve locally with `python3 -m http.server` and check all six pages at about 1366 px and 390 px wide.
2. Check that every internal link and `#anchor` exists, no image is broken and nothing scrolls sideways.
3. Put larger changes on a branch for Arif to review. Merge to `main` only when he approves.
4. Check the live pages after pushing.

## This repository is public
Never commit private, confidential or unpublished information here, including in these notes.
