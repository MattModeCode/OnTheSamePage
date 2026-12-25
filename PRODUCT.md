# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Electron desktop window on macOS and Windows; plain HTML, CSS and JavaScript in `src/renderer/`.

## Users

A McMaster student who wants every deadline from four course sites in one place without visiting them. Uses a Windows PC that stays on and a MacBook that travels.

## Product Purpose

Keeps course apps connected in the background, brings deadlines and announcements onto one board, checks off finished work, and publishes deadlines to connected calendars. Students can see what is due next and what changed at a glance.

## Positioning

A personal deadline board fed directly from the student's own signed-in course sites, kept current on two computers, that checks work off by itself when the site shows it complete or submitted.

## Operating Context

- The window is opened briefly to scan; the engine runs from the menu bar or system tray all day.
- The board is the main surface. Settings are visited rarely. Activity records new deadlines, notices, automatic check-offs and reopened work.
- Sign-in approvals arrive on the student's phone (Microsoft Authenticator).
- Deadlines also land in Apple Calendar on the Mac, which is the student's main calendar.

## Capabilities and Constraints

- Sources: Brightspace (assignments, quizzes, calendar, announcements), Child's Math (assignments with completion counts), LON-CAPA (homework folders), plus cards typed by hand and explicit deadlines in announcements. Echo360 is hidden for now, code kept.
- Board columns: Next 7 days, Later, Notices; Done is a toggle, not a column.
- Auto check-off: Child's Math and LON-CAPA at full completion, Brightspace assignments once submitted; everything else by hand.
- Tickets and notices sync between the student's computers and iPhone through a private GitHub repo they own. Course sites are read on computers only.
- Notifications before work is due are optional.
- Passwords stay in the operating system's secure storage and never leave the computer.

## Brand Commitments

- Name: OnTheSamePage. Logo: "board tick" (two board columns and a check), `assets/logo.svg`.
- Palette set by the user: cream `#EFEEE5`, white surfaces, ink `#1C1C1C`; dark theme near-black from the user's ticket reference.
- Tickets follow the user's reference: small course line, title, rounded pill tags with a coloured dot.
- Urgency is shown by filling the due pill: grey, yellow, orange, red as the deadline nears; overdue tints the whole ticket red.
- Copy: no subheadings, no page descriptions, no filler. Sentence case. Canadian spelling.

## Evidence on Hand

- Real board data: about 50 cards across five courses (`board.db` in the app data folder).
- No users other than the owner; no marketing claims.

## Product Principles

1. The board answers "what is due next" at a glance; everything else is secondary.
2. Nothing asks for attention unless the student must act (an approval, a rejected password).
3. Automatic over manual: sign-in, sync and check-off happen without the student.
4. Quiet surfaces, loud only for urgency.

## Accessibility & Inclusion

Text contrast at least 4.5:1 in both themes (the smoke test audits it); colour is never the only signal (urgency pills carry words such as "Tomorrow" and "Overdue 2 days").
