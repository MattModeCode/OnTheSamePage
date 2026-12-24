# Sign-in contract (main process <-> renderer)

Mirrors the site's own sign-in pages in the app. Today `src/auth/signin.cjs` signs in on its own from the saved
password and only shows the Microsoft approval number. This adds an interactive run beside it. The automatic
run, its Keychain password, `flows.cjs`'s one-submission-per-attempt rule and `MICROSOFT_REJECT_MS` stay as they are.

## Channels (preload names in brackets)

| Direction | Channel | Payload |
|---|---|---|
| renderer -> main | `app:signin-open` [`signInOpen(site)`] | `{ site }` -> `{ attempt }`. Starts an interactive run in the site's hidden window. One live attempt per site; opening again cancels the old one. For Brightspace at a school other than McMaster it starts nothing and answers `{ ownPages: true }` (see below). |
| renderer -> main | `app:signin-answer` [`signInAnswer(a)`] | `{ site, attempt, stepId, ...answer }`. An answer for any step but the current `stepId` is ignored. |
| renderer -> main | `app:signin-cancel` [`signInCancel(site, attempt)`] | Ends the attempt. Emits `cancelled`. Without an `attempt`, closes the site's own sign-in window. |
| renderer -> main | `connector:school` [`brightspaceSchool(address)`] | An address as typed -> the saved settings. Fails if that server is not Brightspace, or if another school is still connected. |
| main -> renderer | `app:signin-step` [`onSignInStep(cb)`] | `{ site, attempt, stepId, step, ... }` as below. |

## Steps (main -> renderer)

`stepId` rises by one with every step. Every step may carry `title`, `body` and `error`: the site's own text, read
from the live page by `inspectAuthPage`, so the panel says what the site says. The panel has fallback wording for each
step for when the page gave none. All of these are plain strings, capped at 300 characters, never HTML.

| `step` | Extra fields | Answer |
|---|---|---|
| `email` | none | `{ value }` the address, phone or Skype name |
| `password` | `email` (what was accepted) | `{ value }` the password, `{ remember: boolean }` optional |
| `approve` | `number` (may be empty), `canSwitch: boolean` | none. The step ends when the site moves on. `{ switch: true }` asks for `options`. |
| `options` | `options: [{ id, label, hint }]` | `{ choice: id }` |
| `code` | `kind: 'app' or 'sms'`, `hint` (for example the phone's last digits) | `{ value, trust: boolean }` six digits |
| `stay` | none | `{ value: 'yes' or 'no', hide: boolean }` |
| `loncapa` | `username` (saved, may be empty) | `{ username, password, remember }` |
| `done` | none | none. Terminal. |
| `failed` | `message`, `recoverable: boolean` | none. Terminal. |
| `cancelled` | none | none. Terminal. |

A rejected password ends the attempt with a recoverable `failed` step. A rejected code gets a new step with the error until the attempt reaches the submission limit. The panel shakes the rejected field and keeps the account name available for retry.

## Brightspace at other schools

Only McMaster's Microsoft sign-in is scripted. Every other school has its own (Okta, Shibboleth, Duo, a campus picker), so:

- `src/brightspace.cjs` turns the typed address into a host. The server must answer `/d2l/api/versions/`, after redirects.
- `src/sites.cjs` holds the chosen host. `usesOwnPages(site)` is true for any host but McMaster's. The site's id stays `avenue`.
- The panel calls `api.connect`, which shows the school's page in a window that may load any https page. No script runs in it.
- Only `users/whoami` decides that the person is in. `/d2l/home` answers signed-out visitors too, so its address proves nothing.
- When the session lapses, one hidden window gives a live single sign-on 30 seconds to renew it. After that the site is
  `blocked` until the person presses **Sign in**, so a school that sends a phone approval is not asked again and again.

## Rules that keep the account safe

- One submission per step per attempt. A second answer for a step already answered is dropped.
- A wrong code is retried at most 3 times in one attempt, then `failed` with `recoverable: true`. The site can lock an
  account on repeated tries, so the app never loops on its own.
- A wrong password ends the attempt with `failed` after one try, like the automatic run: the user starts a new attempt.
- The password and code live in main-process memory only until typed into the page. Never written to disk, never in
  `activity.log`, never in a status object sent back to the renderer. `remember: true` hands the password to the
  existing Keychain path (`app:password`) after the site accepts it, not before.
- Attempt timeout is `TIMEOUT_MS` (3 minutes). On timeout: `failed`, `recoverable: true`.
- Typing happens only on the site's own host, using the existing host checks in `fillAndSubmit` and `fillLoncapa`.
- Echo360, Brightspace and Child's Math share one Microsoft session. A finished run for any of them marks the others signed in
  by the existing session check, not by new code.

## Renderer API (`window.signinPanel`)

`signinPanel.mount(container, { site, school, onDone, onCancel })` returns `{ destroy(), cancel() }`. It draws the pages from the
design (boards O7 to O16): email, password, approve number, other ways, code boxes, stay signed in, LON-CAPA's own login.
It shakes the field group on an `error`, moves between pages with the `screen-in` and `screen-out` classes, and calls
`onDone({ site })` on `done`. With `school` (the saved Brightspace host,
or empty) it asks for the school first. It uses only `api.signInOpen/Answer/Cancel/onSignInStep`, `api.brightspaceSchool` and `api.connect`.

Callers: onboarding (connect step), Settings (reconnect and credentials), the board's sign-in banner.

## Tests

Every step has a fixture page under `test/fixtures/session/` (no real names, numbers or tokens) and a test that runs
`SignIn` interactive mode against a scripted page. Push approval and SMS can only be fixture-tested, never live-tested
on demand, so they ship as "fixture-verified, not verified live".

## Implementation notes

- `code` steps also carry `canSwitch: boolean` and accept `{ switch: true }`, matching `approve`.
- `failed` packets for rejected credentials or three wrong codes also carry `field`, `error`, `title`, and (for `password` or `code`) `email` or `kind` so `signinPanel` renders the rejected field with `.shake` and a "Try again" button instead of re-emitting the input step.
- When automatic sign-in pauses because of the saved password, **Update password** on the Board and in Settings opens the credential dialog. The app checks the candidate with the provider before saving it to secure storage.
