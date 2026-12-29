# First run

A new install starts with a full-screen setup flow (`src/renderer/onboarding.js`) followed by an optional four-stop tour of the Board (`src/renderer/tour.js`). The Activity screen is switched off for now.

## How first run works

On startup, `src/renderer/renderer.js` checks `state.settings.setupStep`. When it is less than `6`, `window.onboarding.run()` opens a modal dialog over the app window:

1. An intro sequence shows three loading dots (`1400 ms`), then the OnTheSamePage logo and wordmark (`1500 ms`).
2. **Welcome**: offers **Get started**, **Sync with my other computer** and **Skip setup**. Choosing **Skip setup** sets `setupStep` to `6` and opens the Board.
   - **Sync with my other computer** (`join`) takes a setup code copied from **Settings > Devices** on a computer that already syncs. The app checks the repo, saves the token, turns sync on and goes straight to the Board, skipping steps 3 and 4.
3. **Connect** (`connect`): lists connectors from `window.connectorCatalog` in three groups (`Course sites`, `Calendars`, `Chat`). Selecting **Add** on a course site opens `window.signinPanel` inside the step; selecting **Add** on Apple Calendar or a cloud connector opens its setup dialog. Choosing **Continue** or **Skip for now** moves to preferences.
4. **Preferences** (`prefs`): lets the user toggle **Notify me before work is due** (turning it on sends a test notification to trigger the operating system permission prompt), toggle **Open at login**, and choose **Theme** (`System`, `Light`, `Dark`). Choosing **Finish** sets `setupStep` to `6`.
5. When setup finishes, the mock Board window on the right expands to fill the screen, switches to the real Board, removes the overlay, and calls `window.tour.offer()`.

## `setupStep` values

`validateSettings` in `src/config.cjs` accepts integers `0` through `6` for `setupStep` and defaults any missing or out-of-range value to `6`.

| Value | Meaning |
|---|---|
| `0` | Welcome step (initial state for a new install). |
| `1` | Connect step (`connect`). |
| `2` | Preferences step (`prefs`). |
| `3`–`5` | Legacy intermediate values; `sequence()` clamps them to the preferences step on resume. |
| `6` | Setup complete (`DONE`). Onboarding does not open automatically. |

Each step transition saves `setupStep` only if the saved value is not `6` and the new step index is greater than the saved value.

## `tourState` values

`validateSettings` in `src/config.cjs` accepts `'unseen'`, `'done'`, or `'skipped'` for `tourState`, and defaults any missing or invalid value to `'done'`.

| Value | Meaning |
|---|---|
| `'unseen'` | The tour opt-in dialog has not been answered yet. `window.tour.offer()` shows the dialog. |
| `'done'` | The user chose **Take the tour**. `window.tour.offer()` does not show again. |
| `'skipped'` | The user chose **Not now**, closed the opt-in dialog, or pressed `Esc`. `window.tour.offer()` does not show again. |

## How existing installs skip onboarding

In `src/storage.cjs`, `SettingsStore.load()` seeds `setupStep: 0` and `tourState: 'unseen'` only when `settings.json` does not exist (`ENOENT`). When an existing `settings.json` is loaded without `setupStep` or `tourState`, `validateSettings` fills in `setupStep: 6` and `tourState: 'done'`. Because `renderer.js` runs onboarding only when `setupStep < 6` and `tour.offer()` runs only when `tourState === 'unseen'`, existing installs go straight to the Board without seeing onboarding or the tour prompt.

## Resume setup and Replay the tour

- **Resume setup**: on the Board, `#board-setup` is shown whenever `setupStep < 6` or no course site (`avenue`, `childsmath`, `loncapa`) is enabled on a computer that does not sync. While `setupStep < 6`, the button reads **Resume setup**; clicking it calls `window.onboarding.run()`, which opens at the step matching `setupStep` (`welcome` for `0`, `connect` for `1`, `prefs` for `2`–`5`).
- **Replay the tour**: in **Settings > General > Product tour**, clicking **Replay the tour** calls `window.tour.replay()` (an alias for `start()`). It switches to the Board if another page is active and opens the four-stop coach-mark tour (Board header, a ticket, the **Add** button, and **Settings**) regardless of `tourState`, without modifying `tourState`. Dismissing the tour or the opt-in dialog also displays a completion popover with a **Replay** button.

## Reduced-motion behaviour

- `src/renderer/motion.css` disables animations on `.up`, `.screen-in`, `.screen-out`, `.shake`, `.pop`, `.dots i`, and `.skeleton`, and disables transitions on `.spring` and `.switch span::after` under `@media (prefers-reduced-motion: reduce)`.
- `src/renderer/onboarding.js` checks `prefers-reduced-motion: reduce` and clamps all `wait()` timers (intro dots, logo, screen exit, connector loading, window grow, and leave) to at most `30 ms`.
- `src/renderer/signin-panel.js` skips the `260 ms` `.screen-out` exit delay and renders the next sign-in screen immediately when `prefers-reduced-motion: reduce` matches.

## Keyboard path

### Onboarding

- While onboarding is open, `.app` has the `inert` attribute so background controls are removed from the tab order and unreachable by shortcuts.
- Each step's `<h1>` has `tabIndex = -1` and receives focus (`preventScroll: true`) when the step is displayed.
- `Tab` moves through the active step's controls in DOM order:
  - **Welcome**: **Get started**, **Sync with my other computer**, then **Skip setup**.
  - **Sync with my other computer**: the setup code field, **Connect**, then **Back**. `Enter` in the field connects.
  - **Connect**: each unconnected connector's **Add** button in catalogue order (`Course sites`, `Calendars`, `Chat`), then **Continue** and **Skip for now**.
  - **Sign-in**: **Back**, then the `signinPanel` controls (its `<h1>` has `tabIndex = -1` and receives focus on each sign-in step).
  - **Preferences**: **Notify me before work is due** switch, **Open at login** switch, **Theme** buttons (`System`, `Light`, `Dark`), **Finish**, and **Back**.
- Onboarding itself does not bind `Esc` to close. Inside the in-app sign-in panel, pressing `Esc` cancels the sign-in attempt and returns to the `connect` step.

### Tour

- **Opt-in dialog** (`tour-offer`): opens as a modal `<dialog>` with **Take the tour** focused (`autofocus`). `Tab` and `Shift+Tab` wrap across the visible buttons (**Close**, **Take the tour**, **Not now**). Pressing `Esc` dismisses the dialog as **Not now**, saves `tourState: 'skipped'`, and shows the completion popover.
- **Coach marks** (`tour-coach`): opens as a modal `<dialog>` with **Next** (or **Done** on the last stop) focused (`autofocus`). `Tab` and `Shift+Tab` wrap across the visible buttons (**Skip**, **Back** when not on the first stop, and **Next**/**Done**). `ArrowRight` and `ArrowDown` advance to the next stop (except on the last stop); `ArrowLeft` and `ArrowUp` move to the previous stop. Pressing `Esc` or selecting **Skip** ends the tour, shows the completion popover, and returns focus to the previously focused visible control or the active `.rail-nav` item.
