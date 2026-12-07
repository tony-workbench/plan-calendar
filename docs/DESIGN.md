# Planner page design

The look is the **Desert Rose** theme from the `theme-factory` skill in [claude-code-templates](https://github.com/davila7/claude-code-templates) (`cli-tool/components/skills/creative-design/theme-factory/`), applied as given: its four colours and its font pair. Layout and copy follow the `frontend-design` skill; the finished page is checked against the `ui-ux-pro-max` pre-delivery list.

## Brief

- **Subject:** a personal week planner you talk to. One sentence in; Ask puts the time on your week; nothing is added until you tap Add.
- **Audience:** one busy person, on a laptop or a phone.
- **Primary job:** show the week, and show plainly where Ask wants to put something new.
- **Fixed by the brief:** the palette and fonts come from the Desert Rose theme. The Ask window shape (glass, a glow at the bottom, rounded cards) is borrowed in look only from an existing assistant app; no names, code or images.
- **`ui-ux-pro-max` design system** for "personal calendar planner productivity assistant": flat design with micro-interactions, a clear hierarchy with functional colour, light neutral ground with dark text, and an interactive product demo as the landing pattern.

## Plan

**Colour** (Desert Rose)

| Theme colour | Hex | Role here |
|---|---|---|
| Sand | `#E8D5C4` | busy time; the page is a lighter step of it (`#F4EBE3`) |
| Deep Burgundy | `#5D2E46` | all text, today's date, the now line, added blocks, the Ask window glass; a lighter step (`#7A4A5F`) for secondary text |
| Dusty Rose | `#D4A5A5` | what Ask suggests: proposed blocks (tinted), Ask's buttons, your own messages, the glow |
| Clay | `#B87D6D` | the dashed outline of a proposed block, moved blocks on the plan card |

Sand is your week, rose and clay are what Ask suggests, burgundy is what you added. Clay is too light for text on any of the other colours (2.4 to 3.4:1), so it is only used for outlines and fills. In dark mode the page becomes a deep burgundy (`#2F1724`) with sand text, and added blocks turn dusty rose.

**Type:** FreeSans for everything, bold for the title and dates (the theme's pair), falling back to Helvetica and Arial. Scale 12 / 14 / 16 / 20 / 28 / 44 px. Sentence case everywhere, no capitals for labels.

**Layout:** left-aligned. The week is not boxed: it sits on the page with hairlines, as the page's main picture. Ask is the only floating object, docked on the right on a laptop and first on a phone.

```
Planner                                              Times in Europe/London   Start over
Say what you need. Ask finds the time; you tap Add.
      Mon 7   Tue 8   Wed 9   Thu 10  Fri 11  Sat 12  Sun 13      ╭ Ask ───────────────╮
 7 AM ─────────────────────────────────────────────────────       │                    │
      ░░░░░   ░░░░░           ░░░░░                               │  you: find me...   │
10 AM ░░░░░   ░░░░░   ┌┄┄┄┐   ░░░░░   (sand = busy)               │  Ask: here is...   │
      ░░░░░           ┆new┆           (dashed clay = proposed)   │  ┌ plan card ────┐ │
12 PM                 └┄┄┄┘   ████    (burgundy = added)       │  └───────────────┘ │
 ...                                                              │  [ Ask for time  ↑]│
Busy  Proposed  Added  Where it was                               ╰────────────────────╯
```

**Principles**

1. The week is the picture; Ask is the one bold object. Spend colour and glass only there.
2. Colour carries meaning (sand: yours; rose and clay: from Ask; burgundy: added), and every colour also has a shape (dashed, solid, dotted) so it is not the only signal.
3. Corners follow hierarchy: Ask window 24 px, plan card 14 px, calendar blocks 6 px, buttons fully round.
4. Words say what happens: "Start over" (not "Reset"), "Add", "Not now"; facts in plain sentences, not strings joined with dots.
5. Motion only answers an action: a new proposal settles onto the week; nothing moves by itself.
6. One box per answer: your sentence shows once, Ask's words are the first line of its card, and only the current turn stays. The card stands on its own, because in the app the week is the person's own calendar, not this page: each day lists what was already there (quiet, with times) and what Ask adds (marked with a rose line), in time order, and a moved item says its old time once (`was 9:30 - 10:30 AM`). The week on this page is a demo of that calendar.
7. Rest is planned for, not configured or enforced: gaps between events, meals and daytime are kept when there is room and given up last; a row that gives one up (or that the person dragged over something) says so in one word, such as `Lunchtime`, `Back-to-back` or `Overlaps`. The person decides.

## Pre-delivery checks (`ui-ux-pro-max`)

Text contrast at least 4.5:1 (lowest: secondary text on busy time, 4.96:1; white on the Ask glow, 6.2:1), visible keyboard focus, `cursor: pointer` on everything clickable, 44 px touch targets on touch screens, `prefers-reduced-motion` respected, no emoji icons, and screenshots at 375, 768, 1024 and 1440 px in light and dark.
