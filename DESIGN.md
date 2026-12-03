---
name: OnTheSamePage
description: A deadline board read like a printed planning wall; colour only where time presses.
colors:
  ground: "#EFEEE5"
  surface: "#FFFFFF"
  sunken: "#E7E6DC"
  edge: "#E2E1D8"
  edge-strong: "#CFCEC3"
  ink: "#1C1C1C"
  ink-soft: "#3A3A37"
  muted: "#5F5E57"
  on-ink: "#F7F6F0"
  due-grey-bg: "#E6E5DC"
  due-grey-fg: "#33332F"
  due-yellow-bg: "#F5DE6E"
  due-yellow-fg: "#3A2F00"
  due-orange-bg: "#F2A257"
  due-orange-fg: "#3A1C00"
  due-red-bg: "#D93A3F"
  due-red-fg: "#FFFFFF"
  overdue-ticket: "#FADCD9"
  overdue-edge: "#EBA9A3"
  overdue-pill-bg: "#1C1C1C"
  overdue-pill-fg: "#FFFFFF"
  overdue-fg: "#5A1512"
  src-avenue: "#5E8F6B"
  src-childsmath: "#3F6FC4"
  src-loncapa: "#7C5CCB"
  src-ai: "#B8613D"
  src-manual: "#8C8B84"
  src-echo: "#2F8C8C"
  alert-bg: "#1C1C1C"
  alert-fg: "#F7F6F0"
  error: "#A3221E"
  ground-dark: "#0F0F10"
  surface-dark: "#161617"
  sunken-dark: "#1D1D1F"
  edge-dark: "#262628"
  edge-strong-dark: "#36363A"
  ink-dark: "#EDEDE8"
  ink-soft-dark: "#D2D2CC"
  muted-dark: "#A2A19A"
  on-ink-dark: "#111112"
  due-grey-bg-dark: "#2A2A2D"
  due-grey-fg-dark: "#DADAD4"
  due-yellow-bg-dark: "#D4AF37"
  due-yellow-fg-dark: "#1F1800"
  due-orange-bg-dark: "#E07B32"
  due-orange-fg-dark: "#1F0D00"
  due-red-bg-dark: "#C7343A"
  due-red-fg-dark: "#FFFFFF"
  overdue-ticket-dark: "#2C1515"
  overdue-edge-dark: "#5A2626"
  overdue-pill-bg-dark: "#0F0F10"
  overdue-pill-fg-dark: "#FFC9C4"
  overdue-fg-dark: "#FFC9C4"
  src-avenue-dark: "#86B893"
  src-childsmath-dark: "#7EA4EE"
  src-loncapa-dark: "#A88DF0"
  src-ai-dark: "#E18D66"
  src-manual-dark: "#8F8E88"
  src-echo-dark: "#5CC2C2"
  alert-bg-dark: "#F2F1EC"
  alert-fg-dark: "#141415"
  error-dark: "#FF9B94"
typography:
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 650
    letterSpacing: "-0.02em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "14.5px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.005em"
  section:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 650
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "tnum"
  body-small:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 550
  nav:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Text\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 500
rounded:
  control: "8px"
  field: "9px"
  tile: "10px"
  card: "12px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  column-gap: "18px"
  page-y: "22px"
  page-x: "28px"
  rail: "76px"
components:
  button-ink:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.on-ink}"
    rounded: "{rounded.pill}"
    padding: "0 14px"
    height: "32px"
  button-ink-hover:
    backgroundColor: "{colors.ink-soft}"
  button-chip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0 12px"
    height: "32px"
  button-chip-pressed:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.on-ink}"
  button-text:
    textColor: "{colors.muted}"
    padding: "0 4px"
    height: "28px"
  button-icon:
    textColor: "{colors.muted}"
    rounded: "{rounded.control}"
    size: "32px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.field}"
    padding: "0 10px"
    height: "34px"
  input-compact:
    rounded: "{rounded.field}"
    width: "72px"
    height: "30px"
  select-quiet:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.pill}"
    padding: "0 12px"
    height: "32px"
  ticket:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "12px 12px 12px 14px"
  ticket-overdue:
    backgroundColor: "{colors.overdue-ticket}"
    textColor: "{colors.overdue-fg}"
  pill:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-soft}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 10px 0 8px"
    height: "24px"
  pill-due-grey:
    backgroundColor: "{colors.due-grey-bg}"
    textColor: "{colors.due-grey-fg}"
  pill-due-yellow:
    backgroundColor: "{colors.due-yellow-bg}"
    textColor: "{colors.due-yellow-fg}"
  pill-due-orange:
    backgroundColor: "{colors.due-orange-bg}"
    textColor: "{colors.due-orange-fg}"
  pill-due-red:
    backgroundColor: "{colors.due-red-bg}"
    textColor: "{colors.due-red-fg}"
  pill-due-overdue:
    backgroundColor: "{colors.overdue-pill-bg}"
    textColor: "{colors.overdue-pill-fg}"
  check-button:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.pill}"
    size: "30px"
  settings-group:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "16px 18px 18px"
  banner:
    backgroundColor: "{colors.alert-bg}"
    textColor: "{colors.alert-fg}"
    rounded: "{rounded.card}"
    padding: "12px 14px"
  toast:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.on-ink}"
    rounded: "{rounded.pill}"
    padding: "10px 16px"
  toast-error:
    backgroundColor: "{colors.due-red-bg}"
    textColor: "{colors.due-red-fg}"
---

# Design System: OnTheSamePage

## Overview

**Creative North Star: "The Printed Planning Wall"**

The window reads like a planning wall pinned with paper tickets: a cream ground, white tickets with hairline edges, ink type, and nothing coloured until a deadline closes in. It is an operating surface opened briefly to scan, so density is moderate, chrome is minimal, and every pixel of colour has to earn itself by meaning time or source. Light and dark themes are both first-class; dark swaps cream paper for near-black slate (`#0F0F10` ground, `#161617` tickets) and keeps every rule intact.

Structure is flat paper on paper. Cards separate from the ground by a hairline edge and a 1px contact shadow, never by lift. Ink is the only "accent": it fills the one primary button in a region, the pressed chip, the selected switch, the toast, and the logo tile. The page carries a title and its tools and nothing else: no subtitles, no descriptions, no stat tiles.

The world explicitly refuses the dashboard-of-cards look, with stat tiles, accent chrome and coloured section headers everywhere.

**Key Characteristics:**
- Cream ground, white tickets, ink type; near-black slate in dark.
- Colour appears only for urgency (the due pill ladder) and source identity (small dots).
- Hairline edges plus a 1px contact shadow; only the toast lifts.
- Full-round pills and buttons against gently curved 12px cards.
- One system sans with tabular numerals; weight, not typeface, carries hierarchy.

## Colors

A paper-and-ink neutral system with one functional colour ladder for time and muted source markers on tickets.

### Primary
- **Ink** (`ink`): all primary type, the filled primary button, pressed chips, checked switches, the toast, the focus ring, the logo tile. In dark it inverts to warm off-white (`ink-dark`) and `on-ink` becomes near-black.

### Secondary: the urgency ladder
- **Plain grey** (`due-grey-bg` / `due-grey-fg`): due more than 7 days out, or no date.
- **Signal yellow** (`due-yellow-bg` / `due-yellow-fg`): due in 3 to 7 days.
- **Warm orange** (`due-orange-bg` / `due-orange-fg`): due in 1 to 3 days.
- **Alarm red** (`due-red-bg` / `due-red-fg`): due in under 24 hours. Red also marks "you must act": the Activity rail badge, the alert ring on a stalled source dot, and the error toast.
- **Overdue set** (`overdue-ticket`, `overdue-edge`, `overdue-fg`, `overdue-pill-bg`, `overdue-pill-fg`): overdue tints the whole ticket a pale (light) or deep (dark) red, recolours its course line and title, outlines its other pills and check button in `overdue-edge`, and turns the due pill dark: ink with white text in light, `#0F0F10` with pale rose text in dark.

### Tertiary: source identity
- **Avenue sage** (`src-avenue`), **Child's Math blue** (`src-childsmath`), **LON-CAPA violet** (`src-loncapa`), **Legacy ticket clay** (`src-ai`), **Manual grey** (`src-manual`), **Echo360 teal** (`src-echo`). Each has a brighter dark-theme twin.

### Neutral
- **Cream ground** (`ground`): window background and the rail.
- **Paper white** (`surface`): tickets, groups, inputs, chips, pills.
- **Sunken cream** (`sunken`): hover fill for rail and icon buttons, count and tag pills.
- **Hairline** (`edge`): card borders, row dividers.
- **Firm hairline** (`edge-strong`): control borders, unchecked switch track, check-button ring, scrollbar thumb.
- **Soft ink** (`ink-soft`): ticket summaries, column headings, field labels, pill text.
- **Muted** (`muted`): course lines, metadata, text buttons, placeholders, timestamps.
- **Alert strip** (`alert-bg` / `alert-fg`): the sign-in banner; ink in light, inverted to off-white in dark.
- **Error** (`error`): error text and failed log rows only.

### Named Rules
**The Time Presses Rule.** Colour appears only where time presses. Every surface, heading, border and control is neutral; hue enters through the due pill ladder, the overdue ticket, and the red "must act" signals. If a new element wants colour and is not about time or source, it gets ink or grey.

**The Ladder Rule.** The due pill fills by time left: grey over 7 days, yellow 3 to 7 days, orange 1 to 3 days, red under 24 hours. Overdue is its own state: the whole ticket tints and the pill goes dark, in both themes. The pill text always says the time in words ("Tomorrow 9:00 AM", "Overdue 2 days"), so colour is never the only signal.

**The Dot-Only Source Rule.** Source colours appear only as small round dots (8px in source pills and beside Settings source rows, 9px in the rail status grid). Never as fills, text, borders or icons.

## Typography

**Body Font:** System UI (`-apple-system`, `Segoe UI Variable Text`, `Segoe UI`, `system-ui`, sans-serif)

**Character:** One native sans so the window feels like part of the desktop; hierarchy comes from weight (400, 500, 550, 600, 650) and a narrow size range. Tabular numerals are on globally so times and counts align.

### Hierarchy
- **Headline** (650, 22px, -0.02em): the page title, one per page.
- **Title** (600, 14.5px, 1.3): ticket titles.
- **Section** (650, 13px for column headings in soft ink; 14px for Settings group headings).
- **Body** (400, 14px, 1.45): default text, row names (500).
- **Body small** (400, 13px): summaries, field labels, notes, log rows, toasts.
- **Label** (550, 12px): pills, course lines (500), counts (600), timestamps.
- **Nav** (500, 11px): rail labels under icons.

### Named Rules
**The No Subtitle Rule.** A page head is the title plus its tools (and a transient status note). No subtitles, page descriptions, kickers or helper paragraphs; sentence case, Canadian spelling.

## Layout

A fixed 76px rail on the left (logo, three icon-over-label nav buttons, source status dots and last sync pinned to the bottom) and a scrolling main area padded 22px top and 28px sides. The page head is a single 36px-tall row: title left, tools pushed right.

The board is three equal columns (Next 7 days, Later, Notices) with an 18px gap, each a heading with a count pill over an 8px-gap stack of tickets. Done replaces the columns with an auto-fill grid of 240px-minimum tickets. Activity and Settings cap at 860px and 760px.

Spacing runs on 4, 8, 12 and 16px, with 18px column gaps and 22/28px page padding. Below 1000px the board drops to two columns with Notices spanning beneath, and page padding tightens to 18px; below 640px everything stacks to one column and Settings labels sit above their fields.

## Elevation & Depth

Flat paper. Depth is a hairline edge plus a 1px contact shadow that makes tickets sit on the wall without floating. Hover strengthens the edge (`edge-strong`), not the shadow.

### Shadow Vocabulary
- **Contact** (`box-shadow: 0 1px 2px rgba(28, 28, 28, 0.07)`; dark `0 1px 2px rgba(0, 0, 0, 0.5)`): tickets, Settings groups, the add form, the selected rail button. The switch knob uses the same 1px contact form.
- **Lift** (`box-shadow: 0 8px 24px -10px rgba(28, 28, 28, 0.35)`; dark `0 10px 28px -10px rgba(0, 0, 0, 0.9)`): the toast only.

### Named Rules
**The Contact Shadow Rule.** Cards are a border plus the 1px contact shadow, nothing more. The toast alone uses the lift shadow, because it is the only thing that floats above the wall.

## Shapes

Gently curved rectangles for containers (12px for tickets, groups, banners, the log; 10px for rail tiles and the logo; 9px for text fields; 8px for icon buttons) set against full-round forms for everything you press or read as a tag: buttons, chips, pills, counts, quiet selects, switches, the round check button, the toast. Borders are always 1px (1.5px on the check ring). The logo is an ink tile with two cream board columns and a tick.

## Components

### Buttons
Quiet and round; ink is spent once per region.
- **Ink button:** full-round, 32px tall (28px small), ink fill, `on-ink` text, 600 weight; hover softens to `ink-soft`, press nudges down 1px. One per region: the header Add, a group's Save.
- **Chip button:** full-round, white with a firm hairline, 500 weight; hover darkens the border to ink; pressed state (the Done toggle) fills ink and inverts its count.
- **Text button:** muted, no chrome, underline fades in on hover. For secondary and destructive actions (Dismiss, Forget, Remove).
- **Icon button:** 32px square, 8px corners, muted, `sunken` fill on hover.
- **Focus:** a 2px ink outline offset 2px on every control.

### Tickets
- White paper, 12px corners, hairline edge, contact shadow; padding 12px with 14px on the left.
- Content order: course line (muted, 12px), title (14.5px/600), then a row of pills; a 30px round check button sits top-right.
- Finished tickets mute and strike their title. Unread notices mark the course line with a 7px ink dot; notices add a summary and a row of chip and text actions.
- Overdue tickets follow the Ladder Rule.

### Pills
- 24px full-round, white with a hairline edge, 12px/550 soft-ink text, led by a small dot (7px on due pills, 8px on source pills).
- Due pills drop the edge and fill with their ladder colour; the dot takes the text colour.
- Source pills carry a source-coloured dot; progress pills ("6/9") carry no dot.

### Inputs / Fields
- 34px tall, 9px corners, white with a firm hairline; placeholder in muted.
- Focus: border goes ink plus a soft 3px ink halo at 14%.
- Quiet select: same field made full-round and 32px, for filters and Settings choices.
- Compact number: 72px wide, 30px tall, right-aligned, with a trailing "min" unit where it is an interval.

### Settings groups
- Settings is a column of white grouped cards (16px 18px 18px padding, 14px between groups), each with a 14px/650 heading.
- Inside, either a label/field grid (labels 130 to 200px wide) or a list of 44px rows divided by hairlines: name on the left, value and compact control on the right edge.
- Right-edge controls stay compact: 72px number inputs, pill selects, 38 by 22px switches. A 38px spacer stands in for a missing switch so columns stay aligned.
- Actions sit in a row below: one ink button, then chip and text buttons.

### Navigation
- The rail: icon over an 11px label, 10px corners; muted at rest, `sunken` on hover, white with the contact shadow when current. A 7px red badge flags Activity.
- Source status: a 2-column grid of 9px dots; off is a hollow ring, idle fades, busy breathes, alert adds a red ring.

### Banner and toast
- **Banner:** appears above the columns only when the student must act (a sign-in approval). A full-width alert strip with an inverted ink button and an MFA number tile; the review variant is white with a firm hairline.
- **Toast:** full-round ink capsule centred at the bottom with the lift shadow; red for errors. Rises in over 260ms.

### Motion
One easing (`cubic-bezier(0.16, 1, 0.3, 1)`); 160ms for control colour, 180 to 220ms for the check button, tickets and switches, 240ms for the add form dropping in. All motion is removed under reduced-motion preferences.

## Do's and Don'ts

### Do:
- **Do** keep every surface neutral and let colour enter only through the urgency ladder, overdue tint, ticket source markers.
- **Do** fill due pills grey over 7 days, yellow 3 to 7, orange 1 to 3, red under 24 hours, and tint the whole ticket with a dark pill when overdue, in both themes.
- **Do** write the time in the pill in words so urgency never depends on colour alone.
- **Do** give cards a 1px hairline edge plus the 1px contact shadow, and show hover by firming the edge.
- **Do** build Settings as grouped cards of rows with compact controls on the right edge (72px number inputs, pill selects, 38px switches).
- **Do** spend ink on one filled button per region; everything else is a chip or a text button.
- **Do** define every colour for both light and dark through the same tokens and keep text contrast at 4.5:1 or better.

### Don't:
- **Don't** use source colours anywhere except as small round dots.
- **Don't** put the lift shadow on anything but the toast, or add hover lift to cards.
- **Don't** add page subtitles, descriptions, kickers, eyebrows or helper paragraphs under titles.
- **Don't** colour headings, borders, nav or section chrome outside the urgency and must-act states; no accent colour beyond ink.
- **Don't** add stat tiles or dashboard summary cards.
- **Don't** stretch Settings inputs full-width where a compact control fits.
