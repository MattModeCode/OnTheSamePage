<div align="center">
  <img src="assets/logo.svg" width="96" alt="">
  <h1>OnTheSamePage</h1>
  <p>Track course deadlines and notices on one board and sync due dates to your calendar.</p>
  <p>
    <a href="https://github.com/MattModeCode/OnTheSamePage/actions/workflows/ci.yml"><img alt="Build and test status" src="https://github.com/MattModeCode/OnTheSamePage/actions/workflows/ci.yml/badge.svg?branch=main"></a>
    <a href="https://github.com/MattModeCode/OnTheSamePage/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/MattModeCode/OnTheSamePage"></a>
    <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-blue"></a>
  </p>
  <p>
    <a href="https://github.com/MattModeCode/OnTheSamePage/releases/latest">Download</a> ·
    <a href="#install">Install</a> ·
    <a href="#sync-your-devices">Device sync</a> ·
    <a href="#iphone-app">iPhone</a> ·
    <a href="#privacy">Privacy</a>
  </p>
</div>

![OnTheSamePage course board with upcoming deadlines and notices](assets/readme/board-dark.png)

[Watch the 20-second demo](assets/readme/launch.mp4?raw=true) · [First-run guide](docs/first-run.md) · [Local API](#developer-tools)

## From course sites to calendar

- **Connect your courses.** Add D2L Brightspace at any school, including McMaster’s Avenue to Learn, Child’s Math, LON-CAPA and selected Microsoft Teams channels.
- **Plan your week.** Review **Next 7 days**, **Later** and **Notices**. Add your own tickets and subtasks alongside course work.
- **Track submissions.** Confirmed Brightspace submissions and completed Child’s Math or LON-CAPA work move to **Done** automatically. Use the header toggle to see completed work.
- **Publish deadlines.** Send due dates to Google Calendar, Outlook or Apple Calendar. Enable reminders for one day and two hours before a deadline.

<table>
  <tr>
    <td width="50%" valign="top"><img src="assets/readme/connect-dark.png" alt="Connect your courses setup screen listing course sites, calendars and Microsoft Teams" width="100%"><br><em>Connect course sites, calendars and Microsoft Teams.</em></td>
    <td width="50%" valign="top"><img src="assets/readme/add-menu-dark.png" alt="Board Add menu showing Describe it and Fill it in" width="100%"><br><em>Add cards with Describe it or Fill it in.</em></td>
  </tr>
</table>

## Install

[Download the latest release](https://github.com/MattModeCode/OnTheSamePage/releases/latest) for your computer. Public builds lack a paid signing certificate. Verify the source before approving any operating system prompt.

| Platform | Steps |
|---|---|
| **Mac** (macOS 14 or newer) | Unzip `OnTheSamePage-darwin-arm64.zip` (Apple silicon) or `OnTheSamePage-darwin-x64.zip` (Intel), drag `OnTheSamePage.app` to Applications, choose **Open Anyway** in **System Settings > Privacy & Security**, and allow Calendar access when asked. |
| **Windows** (64-bit) | Unzip `OnTheSamePage-win32-x64.zip` to `%LOCALAPPDATA%\Programs\OnTheSamePage`, run `OnTheSamePage.exe`, and choose **More info** then **Run anyway** if SmartScreen prompts. |

## First run

Setup opens automatically. Connect your course sites and calendars, choose notifications and a theme, then take the tour. **Open at login** is on by default.

Use **Resume setup** on the board to finish later. Manage accounts in **Settings > Connectors** or choose **Replay the tour** under **Settings > General > Product tour**.

<details>
<summary>Board, calendar and reminder settings</summary>

| Feature | Details |
|---|---|
| **Board and colours** | Overdue and undated cards stay in **Next 7 days**, and due pills shift from grey (over 7 days) to yellow (3–7), orange (1–3) and red (under 24 hours) while overdue cards turn red. |
| **Calendar** | Scroll each day’s tickets in **Week**, open a day in **Month**, or select a month in **Year**. **No date** lists unscheduled tickets. Edits and check-offs update the board too. |
| **Look-ahead limit** | **Settings > General > Show work due** keeps work past 1, 2, 3 or 6 months off the board and calendar on that computer. A chip counts what is held back and shows it in one click. Connected calendars still get every deadline. |
| **The Add menu** | Add tickets and subtasks with **Fill it in** or **Describe it**. Use the pencil to edit a ticket. |
| **Saved site logins** | Sign in inside the app (at McMaster, one Microsoft sign-in covers Brightspace, Echo360 and Child's Math) and save credentials with **Remember password**. |
| **Due date reminders** | Notifications in **Settings > Notifications** alert you 1 day and 2 hours before open, dated, non-overdue work is due. |
| **Calendar deadline sync** | Publish deadlines to an `OnTheSamePage` calendar in Google Calendar or Outlook, or to Apple Calendar. Google, Outlook and iCloud can also keep a calendar for each course. |
| **Device sync and iPhone app** | Share one board between Mac, Windows and iPhone through your own private GitHub repo. See [Sync your devices](#sync-your-devices). |
| **Local MCP server** | Connect an MCP client (`src/mcp.cjs`) or query the local API on `127.0.0.1:8770` while the app is running. |

The Activity screen is currently disabled. See the [setup guide](docs/first-run.md) for **Keep this computer awake** on Windows and Linux.

</details>

## Sync your devices

Tickets and notices sync between Mac, Windows and iPhone through a private GitHub repo that you own. A change reaches your other open devices within about 20 seconds; changes made offline are sent later.

1. Create a **private** GitHub repo that holds nothing else, such as `you/onthesamepage-sync`.
2. In **Settings > Devices**, choose **Create a token on GitHub**. Under **Repository access**, pick only that repo. The form opens with **Contents: Read and write** filled in.
3. Enter the repo and token, choose **Check**, then turn on **Sync tickets with my other devices**.
4. On a new computer, skip the rest: choose **Copy setup code** on the first one, then **Sync with my other computer** on the new one's welcome screen and paste it. The code contains your GitHub token, so treat it like a password. On an iPhone or a computer that is already set up, enter the repo and a token instead.

<details>
<summary>What is shared, and how conflicts settle</summary>

- Each device writes only its own `devices/<id>.json`: tickets, notices, sync health, the sign-in banner and requests such as sync now. Passwords and calendar event ids never leave the device, and the GitHub token leaves only in a setup code you copy yourself. The app refuses to write to a public repo.
- A ticket has four parts: its details (title, course and type), due date, status and subtasks. Each part keeps its latest change, so two devices can change different parts at once. If two devices change the same part while offline, such as ticking different subtasks, the later change wins.
- Course sites are read on computers only. The iPhone shows what your computers found.
</details>

## iPhone app

A native app for iOS 17 or newer, installed from a Mac with Xcode. It shows the board and notices, works offline, and lets you add, edit and check off tickets. It has no calendar view and sends no reminders; it syncs while it is open.

1. In Xcode, add your Apple ID under **Settings > Accounts**. A free one works.
2. On the iPhone, turn on **Settings > Privacy & Security > Developer Mode**. Connect it to the Mac and tap **Trust**.
3. Run `npm run install:ios`. The first time, also allow your Apple ID on the iPhone in **Settings > General > VPN & Device Management**.
4. In the app, open **Settings** and enter the same repo and a token.

With a free Apple ID the app stops opening after 7 days (**Settings** shows the date) and a phone can hold 3 such apps. Run `npm run install:ios` again to renew it; tickets and settings stay.

## Privacy

Board data (`board.db`), reminder state (`reminders-sent.json`) and API credentials stay on your computer. If you turn on device sync, tickets and notices are also stored in the private GitHub repo you choose. Passwords, OAuth tokens and app-specific passwords live in operating-system secure storage (Keychain on Mac) and never leave the device. Document and lecture downloading are disabled; previously saved files stay in place.

## Reference

Manage course sites, calendars and Microsoft Teams in **Settings > Connectors**; open the details below for calendar behaviour and OAuth registrations.

<details>
<summary>Connectors, calendar behaviour and OAuth registrations</summary>

- **Settings > Connectors** groups **Course sites**, **Calendars** and **Chat** (**Add** to set up; **Manage** to pick followed courses, followed Teams, the target calendar or disconnect).
- Calendar events start at the ticket time and last 30 minutes. Google Calendar and Outlook publish to an `OnTheSamePage` calendar after sign-in. Apple Calendar uses macOS Calendar permission or an iCloud app-specific password. On macOS, the app can link to a personal event with a similar title and the same start time. It only moves events it created.
- **A calendar for each course** (**Manage** on Google Calendar, Outlook Calendar or an iCloud Apple Calendar) gives each course code its own calendar and moves the app's events there. Tickets without a course code stay in the chosen calendar. Turning it off moves the events back; the app never deletes a calendar.
- **OAuth registrations** (included in packaged builds; required when launching from source or packaging): set Microsoft mobile/desktop redirect to `http://127.0.0.1/oauth/callback` (the app picks a free loopback port per attempt). Unconfigured connectors show as unavailable.

| Setting | Registration |
|---|---|
| `OTS_GOOGLE_CLIENT_ID`, `OTS_GOOGLE_DESKTOP_CLIENT_SECRET` | Google Desktop OAuth client with Calendar API enabled, consent screen and Calendar scopes |
| `OTS_MICROSOFT_CLIENT_ID` | Microsoft Entra public desktop client (personal and work/school) with delegated `User.Read` and `Calendars.ReadWrite` |
| `OTS_TEAMS_CLIENT_ID` | Optional separate Entra public desktop client (school/work) with `User.Read`, `Team.ReadBasic.All`, `Channel.ReadBasic.All`, `ChannelMessage.Read.All` (admin consent required) |
</details>

Sign-in runs inside the app and can save passwords to Keychain; open the details below for the schedule, probes and edge cases.

<details>
<summary>Sign-in panel, automatic schedule, session probes and edge cases</summary>

- **Brightspace at any school**: **Add** first asks for your school's Brightspace address and checks it with that server. McMaster (`avenue.mcmaster.ca`) continues in the panel described below. Every other school opens its own sign-in page in a window, whatever it uses (Microsoft, Okta, Shibboleth, Duo or Brightspace's own form); the window closes once Brightspace confirms the session. The app never sees or saves that password, so when the school ends the session you press **Sign in** again. To change schools, disconnect Brightspace and add it again.
- Selecting **Add** or **Sign in** opens the in-app sign-in panel mirroring the site's prompts: email, password with **Remember password** (saved to Keychain), Microsoft Authenticator **Approve on your phone** numbers, 6-digit app or SMS codes with an optional 30-day trust check, "Stay signed in?" and LON-CAPA login. One McMaster sign-in covers Brightspace, Echo360 and Child's Math. From Settings you can also use **Save password to Keychain** (with **Open sign-in window**), **Try saved password** or **Manage connection**.
- **Automatic sign-in and probes**: Sessions verify before each sync; Brightspace also checks on wake and periodically (`src/session/probe.cjs`). Automatic sign-in runs between 08:00 and 23:00 and fills saved passwords only on Microsoft's or LON-CAPA's own page. Unanswered **Approve on your phone** prompts retry after 15 minutes, then every 30; **Show sign-in** reveals the hidden window. A refused password or interrupted sign-in triggers **Automatic sign-in paused** on that computer until you update the saved sign-in in Connectors. Calling **Sign in** on a linked computer asks the other to sign in (at most once per 5 minutes per site and 6 times an hour). See [docs/signin-contract.md](docs/signin-contract.md).
</details>

Use Settings for due-date notifications and the Add menu for new tickets.

<details>
<summary>Tickets and notification defaults</summary>

- In **Add > Fill it in**, enter the title, course, type and deadline. Choose **Add subtask** for each step.
- In **Add > Describe it**, indent steps under each ticket or type `Lab report Friday with subtasks: Plot results, Write conclusion`. Use **Edit** in the preview to adjust a ticket before adding it. Matching tickets keep their completed steps and gain any new ones.
- Click the menu bar icon (the system tray on Windows) to open **Describe it** on its own, without the board. Click away or press Esc to close it; a half-typed draft stays. Right-click the icon for **Open OnTheSamePage** and **Quit**. If the icon is missing on a Mac, check **System Settings > Menu Bar**. If the switches there do nothing, restart the Mac.
- On the board, choose the pencil to change a ticket or manage its subtasks. Check off steps directly on the ticket. Finishing the checklist leaves the main ticket open. Course sites can still automatically complete the main ticket.
- A manual title, course or type edit survives a site refresh. A manual deadline holds until the site reports a different deadline.
- **Notifications** (**Settings > Notifications**): Enabling notifications sends a test notification to prompt for OS permission. Defaults to 1 day and 2 hours before open, dated, non-overdue work (`reminders-sent.json` in the app data folder prevents repeats across restarts; after sleep only the nearest missed reminder shows; moved due dates re-earn reminders). Clicking a notification opens the card; **System notification settings** opens the OS page.
</details>

## Developer tools

Connect an MCP client (`src/mcp.cjs`) or query `127.0.0.1:8770` while OnTheSamePage is running; open the details below for client setup, local API endpoints and the `ots` CLI.

<details>
<summary>MCP client setup, local API endpoints and ots CLI</summary>

Keep OnTheSamePage running to connect an MCP client (`src/mcp.cjs`) or query the local API on `127.0.0.1:8770` (`apiPort` in settings) with `Authorization: Bearer <token>` from `api-token` in `~/Library/Application Support/OnTheSamePage/` (Mac) or `%APPDATA%\OnTheSamePage\` (Windows). MCP calls list, add, update and complete tickets directly (skipping the **Describe it** preview). ChatGPT on the web cannot reach this local server.

Packaged builds set `ELECTRON_RUN_AS_NODE=1` and pass the app executable and `src/mcp.cjs` inside `app.asar` (from source, use `node src/mcp.cjs` without `ELECTRON_RUN_AS_NODE`):
- **Mac**: `/Applications/OnTheSamePage.app/Contents/MacOS/OnTheSamePage` and `/Applications/OnTheSamePage.app/Contents/Resources/app.asar/src/mcp.cjs`
- **Windows**: `C:\Users\you\AppData\Local\Programs\OnTheSamePage\OnTheSamePage.exe` and `C:\Users\you\AppData\Local\Programs\OnTheSamePage\resources\app.asar\src\mcp.cjs`

Claude Code / Codex (Mac paths; substitute Windows paths above and keep quotes). Codex can drop a server's `env`, so on a Mac the variable goes in the command itself; on Windows use `--env ELECTRON_RUN_AS_NODE=1 --`:
```sh
claude mcp add onthesamepage -s user -e ELECTRON_RUN_AS_NODE=1 -- "/Applications/OnTheSamePage.app/Contents/MacOS/OnTheSamePage" "/Applications/OnTheSamePage.app/Contents/Resources/app.asar/src/mcp.cjs"
codex mcp add onthesamepage -- /usr/bin/env ELECTRON_RUN_AS_NODE=1 "/Applications/OnTheSamePage.app/Contents/MacOS/OnTheSamePage" "/Applications/OnTheSamePage.app/Contents/Resources/app.asar/src/mcp.cjs"
```
Claude Desktop (**Settings > Developer > Edit Config**) / LM Studio (**Program > Install > Edit mcp.json**, Windows paths):
```json
{ "mcpServers": { "onthesamepage": { "command": "C:\\Users\\you\\AppData\\Local\\Programs\\OnTheSamePage\\OnTheSamePage.exe", "args": ["C:\\Users\\you\\AppData\\Local\\Programs\\OnTheSamePage\\resources\\app.asar\\src\\mcp.cjs"], "env": { "ELECTRON_RUN_AS_NODE": "1" } } } }
```
ChatGPT desktop app (`~/.codex/config.toml`, shared with Codex; Mac paths):
```toml
[mcp_servers.onthesamepage]
command = '/usr/bin/env'
args = ['ELECTRON_RUN_AS_NODE=1', '/Applications/OnTheSamePage.app/Contents/MacOS/OnTheSamePage', '/Applications/OnTheSamePage.app/Contents/Resources/app.asar/src/mcp.cjs']
```
Tickets accept up to 50 subtasks as an array of `{title, done?}` objects. A PATCH with `subtasks` replaces the list. Omit the field to keep the current list.

Local API endpoints: `GET /status`, `GET /notices?status=`, `GET /cards?lane=&status=&course=&since=`, `GET /cards/:id`, `POST /cards` (`{title, course?, dueAt?, kind?, subtasks?}`), `POST /cards/import` (`card: null` if unchanged, `updated: true` if subtasks merged), `PATCH /cards/:id` (patched dates hold until site changes), `POST /cards/:id/done`, `POST /cards/:id/reopen`, `POST /sync/:source` (once per 30 seconds per source). `ots` CLI (`npm link` in the repo folder): `ots status`, `ots cards --since 2026-11-01T00:00:00Z`, `ots sync avenue`, `ots add --title "Lab 5 report" --course "PHYSICS 1D03" --due 2026-11-27T23:59:00-05:00` (`--json` for raw output).
</details>

## Build from source

Use Node.js 22 or later. From the repository root, run the following commands.

```sh
npm install
npm start
```

For connectors that require OAuth, see the [registration instructions](#reference).

Run `npm run install:app` on macOS to install in Applications, or `npm run package -- --platform win32` on Windows to create the release ZIP.

<details>
<summary>Signing, Mac desktop widgets, Apple Calendar helper and development scripts</summary>

- **Mac signing and widgets**: `npm run install:app` signs with an Apple Development or Developer ID identity from your keychain (`OTS_SIGN_IDENTITY` picks another) to keep Calendar permission across rebuilds and embeds desktop widgets (`scripts/build-widget.cjs`, App Group id `<your Team ID>.app.onthesamepage.widgets`). Right-click the desktop, choose **Edit Widgets** and search for OnTheSamePage for **Next due** (small) and **Next 7 days** (medium shows 3 cards, large shows 7); the app writes the next 8 open dated cards on every board change and every 15 minutes. Ad-hoc builds (`OTS_SIGN_IDENTITY=-`, including public release zips) skip widgets. Pushing a `v*` tag runs `.github/workflows/release.yml` to build all three zips.
- **Running from source**: `npm start`, `npm run check`, `npm test`, `npm run test:electron` (`OTS_CAPTURE=<folder>` saves screenshots during the smoke test). On Mac from source, run `npm run build:helper` and `npm run setup:calendar` once for Apple Calendar. `src/sync/avenue/core.cjs` and `src/sync/echo/core.cjs` are generated from `vendor/` by `npm run build:core` (edit the TypeScript, rebuild, commit both). `npm run build:core` also bundles `src/mobile/` with the shared sync code into `ios/OnTheSamePage/core.js`, which the iPhone app runs. `npm run test:ios` tests that app in a simulator.
- **Layout**: `src/session/` (probes, sign-in, keep-alive), `src/sync/` (sites, scheduler, deadline mode), `src/board/` (board store, auto check-off, calendar sync, local API), `src/replica/` (merge rules, GitHub remote), `src/mobile/` and `ios/` (iPhone app), `src/widgets/` and `helpers/widget/`, `src/notices/`, `src/reminders/`, `src/activity/`, `src/renderer/` (design rules in `DESIGN.md`).
</details>

## Licence

MIT ([LICENSE](LICENSE)). Bundled `ffmpeg` comes from `ffmpeg-static` and is GPL-3.0; its licence ships beside the binary.

Music in the video is an excerpt from “Happy Beats / Business Moves Vol. 1” by [Sascha Ende](https://ende.app/en), trimmed and faded under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
