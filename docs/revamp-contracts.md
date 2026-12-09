# Revamp contracts

Branch `feat/onboarding-revamp`. Design reference: `.design/` (not committed): the approved artboards as `.dc.html` files,
`DESIGN.md` at the repo root for the tokens.

## Hard rules for every task

- **CSP is strict**: `script-src 'self'; style-src 'self'`. No inline `style=""` attributes in HTML, no `<style>` blocks, no inline
  scripts, no `innerHTML` with data. Style with classes; set dynamic values through CSSOM (`el.style.setProperty`) or CSS custom
  properties. Build DOM with `el()` and `icon()` from `tickets.js`.
- Colours and sizes come from the CSS custom properties in `styles.css`. Dark mode follows `prefers-color-scheme` and already works
  through those properties, so never hard-code a hex that has a variable.
- Shared motion and loading classes live in `motion.css`: `.up`, `.screen-in`/`.screen-out`, `.shake`, `.skeleton`, `.dots`,
  `.pop`, `.spring`. The bouncy `.switch` is in `styles.css`. Add to those files, not per screen. Every animation needs the
  reduced-motion fallback (the global rule in `styles.css` already zeroes animation and transition).
- Connector names, groups and logos come from `window.connectorCatalog` (`connector-catalog.js`).
- Every control works from the keyboard, has an accessible name, and a visible focus ring.
- No secret on disk or in logs. No personal data in fixtures or tests.
- `npm test` stays green (517 at the base commit) and `npm run check` passes.
- Each task edits **only its own files** plus the small regions listed below. Everything else, ask the main session.
- Commit on your own branch with the repo's local identity (already set, a no-reply address). No AI attribution lines in commits.

## File ownership

| Task | Owns |
|---|---|
| Sign-in | `src/auth/*`, the sign-in handlers in `src/main.cjs`, the sign-in lines in `src/preload.cjs`, `src/renderer/signin-panel.js/.css`, `test/auth*.test.cjs`, `test/fixtures/session/*` |
| Settings | `src/renderer/settings.js/.css` (new), the settings section of `index.html`, the settings and connector functions in `renderer.js` (move them out into the new file, keep the global names listed below) |
| Tour | `src/renderer/tour.js/.css`, the tour dialog markup in `index.html` |
| Board | `src/renderer/add-menu.js/.css` (new), the board header and ticket lists in `index.html`, skeleton states in `renderer.js` board rendering |
| Onboarding (main session) | `src/renderer/onboarding.js/.css`, `showSetup` and the first-run hooks in `renderer.js` |

## Globals other tasks rely on in `renderer.js` (keep names and signatures)

`state`, `api`, `applySettings(patch)`, `connectConnector(id, { reconnect })`, `availableCloud()`, `cloudConnected(item)`,
`hasMacCalendar()`, `showPage(page)`, `toast(message, kind)`, `report(promise)`.

## Module APIs

- `window.signinPanel.mount(container, { site, onDone, onCancel })`: see `docs/signin-contract.md`.
- `window.tour.offer()`: shows the opt-in dialog when `state.settings.tourState === 'unseen'`, and saves `done` or `skipped`.
  `window.tour.start()` and `window.tour.replay()` run four coach marks (Board header, a ticket, the Add button, Settings). The Activity screen is switched off for now.
  Esc and a visible Skip always end it. Opt-in dialog and the onboarding landing offer are the same dialog.
- `window.connectorCatalog`: `GROUPS`, `NAMES`, `logo(id, size)`, `groupOf(id)`.
- `window.onboarding.run()`: runs when `state.settings.setupStep < 6`. It writes `setupStep: 6` when it finishes, then calls `tour.offer()`.
- Settings `tourState`: `'unseen' | 'done' | 'skipped'`, an existing install reads as `'done'`.
