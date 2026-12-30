# Make a Hailing Frequency theme

Open the bottom-left personal gear → Account → **Open Theme Studio**. Start with a built-in palette, give your copy a distinctive name, change one control at a time and watch the preview. Try both a small and large window. Check selected channels, unread text, input fields, settings dialogs and keyboard focus. Apply a personal theme to this account on this server, or switch back to Dark. Export a copy before experimenting further.

On a supporting server, save a community profile in **Community setup** first. The owner can then use **Server settings → Theme Studio**. Publishing offers a theme to enrolled members. It does not force a different appearance or send anything to a public gallery. Members can opt in under the personal Theme selector. Remove a shared theme in Community setup; personal copies are independent.

## Starter gallery

Import [Northern Lights](northern-lights.hftheme), [Reading Room](reading-room.hftheme) or [Signal Violet](signal-violet.hftheme). These are original color sets with no logos, remote fonts or guild assets. To share privately, export the file and send it through a trusted channel. No plugin, web account or public upload is needed.

## File format, version 1

A `.hftheme` is UTF-8 JSON up to 4 KiB, not a program or a ZIP archive. Copy a starter file, keep every key, and edit only the values. `version` must be 1. Use a short plain-text `name` (up to 48 UTF-16 units), `font` (`sans`, `mono` or `display`), an integer `radius` from 0 to 16, and `colors` with these six-digit `#RRGGBB` values:

| Color | Use |
|---|---|
| frame | Outer rail |
| bg | Main canvas |
| panel | Sidebar and panels |
| field | Inputs and controls |
| line | Borders |
| text | Main content |
| sub | Secondary labels |
| accent | Primary action fill and emphasis |
| soft | Selected background |
| ink | Text over accent |

Keep text readable on every surface. Aim for at least 4.5:1 for body text and 3:1 for control outlines. Check accent against both ink and selection backgrounds. Warnings, mute controls and security state should not depend on color alone. Reset to a built-in theme if a design is uncomfortable.

Version 1 does not accept CSS, scripts, arbitrary fonts, image URLs or embedded art. A guild can recreate its palette without redistributing its private assets. Sharing a theme does not give anyone access to a server.
