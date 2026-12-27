---
name: works-on-refresh
description: Finds bugs that show up when a visitor clicks to a page but vanish on refresh. Opens every page of a site both ways in a real browser, by clicking and by direct load, and reports what differs - text stuck invisible, wrong theme or background, stale title, wrong height, wrong scroll position, new errors, a stuck transition overlay, a broken Back button. Also checks hash links, colours while scrolling, first-frame flicker, blocked storage, hidden LCP elements and text that never appears. Works on any site with links, including Next.js, Astro, SvelteKit, GSAP, Lenis, Motion and View Transitions. Use before deploying, after changing routing, page transitions or scroll animation, or when someone says "it works when I refresh", "it breaks when I navigate" or "the animation only runs once". Gives no design score.
---

# /works-on-refresh

Most page checkers load a URL directly, and so do developers when they hit refresh. Visitors click.
This skill opens each page both ways and reports every difference, so nobody has to describe what
"correct" looks like: the direct visit is the answer key.

Two direct visits have to agree before anything is held against the click, so clocks, counters and
random content are not reported. A failed link is tried a second time on its own, and only what
fails twice counts.

## Run

1. **Target.** Use the URL given. For a local project, build it and serve the production output;
   a dev server skews the flicker and LCP checks.
2. **Playwright.** The script loads Playwright from the current folder. If the project has it, run
   from there. If not, don't add it to the project:
   `mkdir -p ~/.cache/works-on-refresh && cd ~/.cache/works-on-refresh && npm init -y >/dev/null && npm i -D playwright && npx playwright install chromium`
3. **Audit.** It takes several minutes, so run it in the background. `$SKILL` is this folder.

```bash
node $SKILL/scripts/audit.mjs <url> --out <scratch folder>
```

| Option | Use |
|---|---|
| `--only nav,hash,colour,flicker,storage,lcp,hidden` | Run some checks only. `--only nav` is click vs refresh alone |
| `--header <css>` | The header was not found, or the wrong element was |
| `--ignore <css>` | Components that keep their own colours or hide text on purpose |
| `--max 12`, `--links 40` | Page and link limits. Don't raise them on a site the user doesn't own |

Exit code 0 is all pass, 1 is a failed check, 2 is an audit that could not finish.

The audit clicks links and nothing else. A link that changes something, such as a sign-out link,
will be clicked too, so don't point it at a logged-in or live admin area.

## The checks

| Check | Fails when |
|---|---|
| **Click vs refresh** | After a click, the page differs from a direct visit, an overlay stays up, or Back breaks |
| Hash landing | `/#section` from another page doesn't land on the section |
| Colour sweep | While scrolling, the header or page theme doesn't match the section there, or text nearly vanishes into its background |
| First-frame flicker | The h1 flashes before it animates in, or bits of it peek out of a mask |
| Storage blocked | The page throws or loses its h1 when `localStorage` is blocked |
| LCP cause | LCP on a throttled phone is over 2.5 s and the element was in the page but hidden |
| Hidden after scroll | Text that was scrolled into view never became visible |

## Report

- **Confirm each failure before reporting it.** Reproduce it with a screenshot: click through, then
  refresh, and compare. If it is a false alarm, say so and rerun with `--ignore`; don't change the
  site to satisfy the script.
- Lead with click vs refresh, then the other results, then each confirmed bug with its cause and fix.
- `SKIP` means nothing was tested, and `PART` that most of it couldn't be. Neither is a pass. Pass on the `-` notes that mean something
  went unchecked: links not clicked, pages past the limit, no header found.
- Fix only if asked. Then re-run the affected checks.

Common causes:
- **Text invisible after a click:** the reveal ran once on first load and never for the new page. Set it up again per route, and clean it up on leave (`useGSAP` or `gsap.context`).
- **Wrong page height:** a ScrollTrigger pin from the old page was not reverted, or `ScrollTrigger.refresh()` ran before the new page's images and fonts.
- **Wrong scroll or hash landing with Lenis:** it still has the old page's height. Call `lenis.resize()` before `scrollTo`.
- **Wrong theme:** it is set on load, not on route change.
- **Slow LCP:** a reveal animation on the first phone screen. Don't hide that element.
- **Peeking text:** the split line is taller than its mask. Hide the line until the reveal starts.

## Limits

Links are clicked on desktop only, and controls that navigate without an `<a href>` are not tried.
Text is compared, images are not. Colour is not judged over images, canvas or gradients. Flicker
covers the h1 only. Themes are read from `data-theme`; other sites get just the background and
contrast checks.

After editing the script, run `node $SKILL/scripts/test.mjs` from a folder with Playwright: a healthy
fixture must pass 7/7 and a broken one must fail 7/7.
