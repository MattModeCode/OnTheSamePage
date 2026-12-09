# OnTheSamePage

Connect McMaster’s D2L Brightspace, Child’s Math and LON-CAPA to see deadlines, announcements and published progress on one board. Choose the Brightspace courses to follow during setup or in Settings > Connectors. Follow selected Teams channels via your school account, and publish deadline changes to connected calendars.

The optional computer link is available with `OTS_LINK=1`. Document and lecture downloading are disabled. Previously saved files stay in place.

## Install

Download the zip for your computer from the [latest release](../../releases/latest). OnTheSamePage is not code-signed with a paid certificate, so each system asks you to confirm once.

### Mac (macOS 14 or newer)

1. Download `OnTheSamePage-darwin-arm64.zip` (Apple silicon) or `OnTheSamePage-darwin-x64.zip` (Intel), unzip it and drag `OnTheSamePage.app` to Applications.
2. Open it. macOS says it cannot verify the app. Open System Settings > Privacy & Security, scroll to the message about OnTheSamePage and choose **Open Anyway**.
3. Allow Calendar access when asked. An update from a new download asks for the Calendar permission again.

### Windows (64-bit)

1. Download `OnTheSamePage-win32-x64.zip` and unzip it somewhere permanent, such as `%LOCALAPPDATA%\Programs\OnTheSamePage`.
2. Run `OnTheSamePage.exe`. If SmartScreen blocks it, choose **More info** then **Run anyway**.

### Build it yourself

```bash
npm install
npm run install:app          # Mac: builds and installs /Applications/OnTheSamePage.app
npm run package -- --platform win32   # Windows: run on Windows, writes release/OnTheSamePage-win32-x64.zip
```

On a Mac the build is signed with an Apple Development or Developer ID identity if one is in your keychain (`OTS_SIGN_IDENTITY` picks another), which keeps the Calendar permission across rebuilds; otherwise it is signed ad hoc. Pushing a `v*` tag runs `.github/workflows/release.yml`, which builds all three downloads.

First run:
1. A full-screen setup flow opens on a new install with three steps: welcome, connecting course apps and calendars, and preferences (due-date notifications, **Open at login**, and **Theme**). You can skip setup and resume it later from **Resume setup** on the Board.
2. After setup finishes, a dialog offers a short tour of the Board (**Take the tour** or **Not now**). You can replay the tour any time from **Settings > General > Product tour** (**Replay the tour**).
3. **Settings > General** turns on **Open at login** by default; **Keep this computer awake** is available on Windows and Linux.

## Link the two computers (hidden)

The link shares the board between two computers through a private GitHub repo. It is hidden from Settings and starts only with `OTS_LINK=1`. Create a private repo for the data, a fine-grained token with Contents: Read and write on that repo only, then set the repo, computer name and token (the controls are still in the page, kept hidden). Each computer writes only its own file, `devices/<id>.json`: cards, notices, sync health, the sign-in banner and requests such as "sync now". Passwords, the token and calendar event ids never leave the computer. A card you finish stays finished everywhere: each field keeps who changed it and when, and a site's default never overrides something you did.

## Connector configuration

Open **Settings > Connectors** to manage connected course apps, calendars and chat. Available connectors are listed in three groups: **Course sites**, **Calendars** and **Chat**. Select **Add** beside a connector to set it up, or **Manage** to change followed courses, followed Teams, or the calendar where deadlines are published, or to disconnect.

Google Calendar and Outlook begin publishing to the OnTheSamePage calendar after sign-in. You can change the destination under **Manage**. Apple Calendar uses macOS Calendar permission, or an Apple app-specific password for iCloud. Publish to a new OnTheSamePage calendar or a writable calendar you already use. The app keeps access tokens and app-specific passwords in operating-system secure storage.

Builds with Google or Microsoft connectors enabled need the desktop OAuth registrations below. Set the values when launching from source or when packaging. Packaged builds include the desktop client configuration. Account credentials arrive only through provider sign-in.

| Setting | Registration |
|---|---|
| `OTS_GOOGLE_CLIENT_ID` and `OTS_GOOGLE_DESKTOP_CLIENT_SECRET` | Google Desktop OAuth client in a project with the Calendar API enabled. Register the consent screen and grant the Calendar scopes used by the app. |
| `OTS_MICROSOFT_CLIENT_ID` | Microsoft Entra public desktop client supporting Microsoft personal and work or school accounts, with delegated `User.Read` and `Calendars.ReadWrite`. |
| `OTS_TEAMS_CLIENT_ID` | Optional separate Entra public desktop client for school and work accounts. Teams uses `User.Read`, `Team.ReadBasic.All`, `Channel.ReadBasic.All` and `ChannelMessage.Read.All`. The school administrator grants Teams message access. |

Configure the Microsoft mobile and desktop redirect as `http://127.0.0.1/oauth/callback`. The desktop app chooses a free loopback port for each attempt. Unconfigured connectors appear as unavailable in the catalogue. Use a calendar dedicated to OnTheSamePage when publishing to multiple devices to make the app's events easy to identify.

## Notifications

Settings > Notifications. During onboarding or on the Board, the app asks once whether you want a notification before work is due; saying yes sends a test notification, which is what makes the system ask for permission. Two reminders by default, 1 day and 2 hours before, each with its own switch and its own time (minutes, hours or days). Only open, dated work that is not yet overdue is notified. After sleep, only the nearest missed reminder shows. A moved due date earns its reminders again, and a restart never repeats one (`reminders-sent.json` in the app data folder). Clicking a notification opens the card. "System notification settings" opens the operating system's own page for this app.

## Activity

Shows new deadlines, due date changes, notices, and tickets checked off or reopened by a course site. Use **Sync now** to check connected course apps.

## Signing in

The app verifies sessions before each sync. Child’s Math and LON-CAPA check their sessions during sync only. Brightspace also checks on wake and periodically (`src/session/probe.cjs`); a page that only looks signed in is not trusted. A lapsed session is signed in again in a hidden window when a password is saved, with the password filled only on Microsoft's or LON-CAPA's own sign-in page. One Microsoft sign-in covers Avenue, Echo360 and Child's Math.

- Selecting **Add** or **Sign in** on a course site opens the in-app sign-in panel, which mirrors the site's own sign-in steps (email, password with optional **Remember password** to save it to Keychain, Microsoft Authenticator approval number or switching verification methods, 6-digit app or SMS code with an optional 30-day trust check, "Stay signed in?", and LON-CAPA login). From Settings, you can also choose **Save password to Keychain** (which includes **Open sign-in window** as a fallback) or, when reconnecting, **Try saved password** or **Manage connection**.
- Automatic sign-in runs between 08:00 and 23:00.
- **Approve on your phone**: the banner shows the number for Microsoft Authenticator, on both computers. Unanswered, it is tried again after 15 minutes, then every 30.
- **Automatic sign-in paused**: the password was refused, or a sign-in stopped after the password went in without reaching the site or a phone prompt (including the app quitting mid-sign-in). Nothing tries that password again on that computer until you update the saved sign-in in Connectors, even unchanged. Each computer keeps its own pause.
- **Sign in** on one computer for a site that is signed out on the other asks that computer to sign in, within the same hours and waits, at most once per 5 minutes per site and 6 times an hour.
- **Show sign-in** reveals the hidden window when a sign-in is waiting on phone approval, and **Open sign-in window** in the Keychain credential dialog opens it directly.

## The board

Columns: Next 7 days (overdue and undated cards stay here), Later and Notices; Done sits behind the header toggle. Each ticket shows the course, title, a due pill, the source and progress. The due pill is grey over 7 days, yellow at 3 to 7, orange at 1 to 3 and red under 24 hours; an overdue ticket turns red.

Cards come from Avenue assignment folders, quizzes and the course calendar, Child's Math and LON-CAPA homework, explicit deadlines in Avenue announcements, and the **Add** menu (**Describe it** or **Fill it in**). A card appears once its source publishes it, and a changed due date moves the same card.

Child’s Math and LON-CAPA assignments are checked off once all required work is complete. Avenue assignments are checked off when a submission is confirmed. A source-confirmed change can reopen an automatically checked ticket. You can also check off tickets yourself.

### Apple Calendar (Mac)

New connections publish dated course cards to the OnTheSamePage calendar as 30-minute events ending at the deadline. Existing installations keep their configured course calendars. An existing event on that day with a similar title is adopted instead of duplicated, and its existing details are preserved. Events the app creates carry the note "Added by OnTheSamePage". Running from source, build the helper and give Electron the usage text once:

```bash
npm run build:helper
npm run setup:calendar
```

### Desktop widgets (Mac)

Two widgets show the board on the desktop: **Next due** (small) and the **Next 7 days** list (medium shows 3 cards, large shows 7). Right-click the desktop, choose Edit Widgets and search for OnTheSamePage. The pills use the same colours and wording as the board.

The app writes the next 8 open dated cards to an App Group container every time the board changes and every 15 minutes; the widgets only read that file. `npm run install:app` builds the extension (`scripts/build-widget.cjs`), signs it with your Apple Development identity and embeds it in the app. The App Group id is `<your Team ID>.app.onthesamepage.widgets`, read from the signing certificate at build time. Builds signed ad hoc (`OTS_SIGN_IDENTITY=-`, including the public release zips) skip the widgets.

## Add tickets with AI

Choose **Add > Describe it** on the board, paste or write a list of tasks, choose a model and select **Make tickets**. Check the preview, remove any tickets you don't want and choose **Add**. Dated tickets go to your connected calendars. Choose **Add > Fill it in** to enter a title, course and due date yourself.

Ollama (tested with 0.40) and LM Studio read the list on this computer when their local servers are running. Claude sends the pasted text, course labels and local date and time to Anthropic through Claude Code. ChatGPT sends the same information to OpenAI through the Codex CLI. Sign in to the CLI before choosing it.

### Connect an MCP client

Keep OnTheSamePage running. The MCP server can list, add, update and complete tickets directly. Tickets added this way skip the **Describe it** preview. ChatGPT on the web can't reach this local server. Ollama is not an MCP client. Use **Describe it** with Ollama.

For a packaged app, use the app executable as the command, the path to the script inside `app.asar` as its only argument, and `ELECTRON_RUN_AS_NODE=1` as an environment variable.

| | Command | Argument |
|---|---|---|
| Mac | `/Applications/OnTheSamePage.app/Contents/MacOS/OnTheSamePage` | `/Applications/OnTheSamePage.app/Contents/Resources/app.asar/src/mcp.cjs` |
| Windows | `C:\Users\you\AppData\Local\Programs\OnTheSamePage\OnTheSamePage.exe` | `C:\Users\you\AppData\Local\Programs\OnTheSamePage\resources\app.asar\src\mcp.cjs` |

Use the actual paths on your computer. From source, run `node src/mcp.cjs` from the repo, or give the client the absolute path to `src/mcp.cjs`. Leave out `ELECTRON_RUN_AS_NODE` when using Node.

**Claude Code** and **Codex** can add the server from a terminal. The examples use the Mac package. On Windows, substitute the paths above and keep the quotes.

```sh
claude mcp add onthesamepage -s user -e ELECTRON_RUN_AS_NODE=1 -- "/Applications/OnTheSamePage.app/Contents/MacOS/OnTheSamePage" "/Applications/OnTheSamePage.app/Contents/Resources/app.asar/src/mcp.cjs"
codex mcp add onthesamepage --env ELECTRON_RUN_AS_NODE=1 -- "/Applications/OnTheSamePage.app/Contents/MacOS/OnTheSamePage" "/Applications/OnTheSamePage.app/Contents/Resources/app.asar/src/mcp.cjs"
```

**Claude Desktop** uses Settings > Developer > Edit Config. **LM Studio** uses Program > Install > Edit mcp.json. Add this entry under `mcpServers`, keeping any entries you already have. This example uses the Windows package. In JSON, double each Windows backslash.

```json
{
  "mcpServers": {
    "onthesamepage": {
      "command": "C:\\Users\\you\\AppData\\Local\\Programs\\OnTheSamePage\\OnTheSamePage.exe",
      "args": ["C:\\Users\\you\\AppData\\Local\\Programs\\OnTheSamePage\\resources\\app.asar\\src\\mcp.cjs"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

**The ChatGPT desktop app** shares `~/.codex/config.toml` with Codex. Use the `codex mcp add` command above or add the following to that file. On Windows, substitute the paths above inside the single quotes.

```toml
[mcp_servers.onthesamepage]
command = '/Applications/OnTheSamePage.app/Contents/MacOS/OnTheSamePage'
args = ['/Applications/OnTheSamePage.app/Contents/Resources/app.asar/src/mcp.cjs']

[mcp_servers.onthesamepage.env]
ELECTRON_RUN_AS_NODE = "1"
```

## Local API and `ots`

The board is served on `127.0.0.1:8770` (`apiPort` in settings). Every request needs `Authorization: Bearer <token>` from `api-token` in the app data folder (`~/Library/Application Support/OnTheSamePage/` on the Mac, `%APPDATA%\OnTheSamePage\` on Windows).

| Request | Effect |
|---|---|
| `GET /status` | Per-source state (`idle`, `running`, `error`, `disabled`, `standby`, `never`), last run times, sign-in state |
| `GET /cards?lane=&status=&course=&since=` | Cards, with progress, submission and who finished them |
| `POST /cards` `{title, course?, dueAt?, kind?}` | Add a card |
| `POST /cards/import` (same fields) | Add a card unless the same one is already on the board (`card` is then `null`) |
| `PATCH /cards/:id` | Change title, course, kind or due date |
| `GET /cards/:id` | One card |
| `POST /cards/:id/done`, `/reopen` | Finish or reopen |
| `GET /notices?status=` | Notices |
| `POST /sync/:source` | Sync now (once per 30 seconds per source) |

A date set through `PATCH` on a site's card holds until the site reports a different one.

`ots` wraps the same API. Run `npm link` once in this folder to put it on your PATH:

```bash
ots status
ots cards --since 2026-11-01T00:00:00Z
ots sync avenue
ots add --title "Lab 5 report" --course "PHYSICS 1D03" --due 2026-11-27T23:59:00-05:00
```

Add `--json` for raw output.

## Development

```bash
npm install
npm start
npm run check
npm test
npm run test:electron
```

`OTS_CAPTURE=<folder>` saves a screenshot of every page during the smoke test. `npm run package -- --platform win32` builds the Windows zip and must run on Windows. CI runs the checks, tests and smoke test on macOS and Windows and uploads the Windows zip.

- `src/session/`: probes, sign-in manager, keep-alive.
- `src/sync/`: one folder per site, the scheduler, deadline mode, path fitting.
- `src/board/`: the board store, auto check-off, calendar sync, the local API.
- `src/replica/`: merge rules, the GitHub remote, the replicator, `/status`.
- `src/widgets/`: the desktop widget snapshot; `helpers/widget/`: the Swift widget and its writer.
- `src/notices/`: course announcements and explicit deadlines. `src/reminders/`: due-date notifications. `src/activity/`: Activity events.
- `src/renderer/`: the window (Board, Activity, Settings). Design rules are in `DESIGN.md`.
- `src/sync/avenue/core.cjs` and `src/sync/echo/core.cjs` are generated from `vendor/` by `npm run build:core`; edit the TypeScript, rebuild, commit both.

The bundled ffmpeg comes from `ffmpeg-static` and is GPL-3.0; its licence ships beside the binary.
