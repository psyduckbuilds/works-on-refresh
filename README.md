# works-on-refresh

**"It works when I refresh."** An agent skill that finds the bugs your visitors get when they click, and you miss because you hit refresh.

![A visitor clicks a link and half the page stays blank. A refresh shows it all. works-on-refresh reports the text that stays invisible after the click.](media/demo.gif)

Click from one page to another and a reveal animation never runs, the theme is left over from the last page, or the scroll lands halfway down. Refresh, and it's all fine. Most page checkers load the URL directly too, so they pass it.

This skill opens every page both ways in a real browser, by clicking and by direct load, and reports what differs. The direct visit is the answer key, so there is nothing to set up or describe.

## Install

```sh
npx skills add psyduckbuilds/works-on-refresh
```

Then ask your agent to run `/works-on-refresh` on a URL or a local project. It needs Node 20+ and [Playwright](https://playwright.dev) with Chromium; the skill tells the agent how to install them outside your project.

## What it reports

```
FAIL  Click vs refresh (2 checked)
      x / -> /work: text stays invisible after the click, but shows on refresh: "River loop", "6 km along the water.", "Old quarry" and 3 more
```

After each click it compares:

- text that is missing or stuck invisible
- theme and background colour
- tab title, page height and scroll position
- new JavaScript errors
- a transition overlay that never leaves
- the Back button

Two direct visits have to agree first, so clocks, counters and random content aren't reported. A difference only counts if it shows up again on a second try.

It also runs six smaller checks: hash links that land in the wrong place, colours that don't match the section while scrolling, first-frame flicker, pages that crash when storage is blocked, animations that delay the largest element on a phone, and text that never appears.

## Without an agent

Run it from a folder that has Playwright:

```sh
node path/to/works-on-refresh/skills/works-on-refresh/scripts/audit.mjs https://example.com
```

It exits with 0 when everything passes, 1 when a check fails and 2 when the audit couldn't finish. `--only nav` runs click vs refresh alone. The other options are in [SKILL.md](skills/works-on-refresh/SKILL.md).

## Try it on a broken site

```sh
node demo/serve.mjs
```

Then audit `http://127.0.0.1:4500`. The demo sets up its reveal animation once, on first load, a common cause of this bug.

## Good to know

- It clicks every internal link it finds, including sign-out links. Don't point it at a logged-in area.
- It clicks on desktop only, and only real links (`<a href>`), not buttons that navigate.
- It compares text, not images.
- It takes a few minutes: about five for a six-page site.

## Not what you need?

For easing, timing and jank, use [MotionLint](https://github.com/bobaba99/motionlint) or [MotionScore](https://motion.dev/docs/motionscore). They judge how motion feels; this checks that the page still works after a click.

## License

MIT
