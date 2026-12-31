# Make a Hailing Frequency theme

Theme Studio is in the **v0.4.0-alpha.3 desktop source**. You don't need community owner rights to make a personal theme.

1. Open the bottom-left personal gear → **Account → Open Theme Studio**. Pick a starter, choose **Duplicate** and give your copy a distinctive name. Try the [Coast walkthrough](../../../client/src/renderer/themes/README.md#make-coast) for an example.
2. Change one control at a time and watch the preview. **Export** any design you want to keep. **Apply for me** replaces the personal theme saved locally for this account on this server.
3. Try small and large windows. Check selected channels, unread text, input fields, settings dialogs and keyboard focus. To switch back, choose **Dark** under **Account → Theme**.

## Share with your community

On the [matching development bridge](../README.md), the owner saves a profile in **Community setup** first. Then open **Server settings → Theme Studio**. To publish a personal design, **Import** the exported file here. Choose **Review publish → Publish to community** to replace the shared theme. Enrolled members can opt in under **Account → Theme**. Anyone already using the community theme will see the update. Nothing goes to a public gallery.

To withdraw it, select **Remove community theme** in **Community setup**, review and save. Personal copies are independent.

## Starter gallery

Import [Northern Lights](northern-lights.hftheme), [Reading Room](reading-room.hftheme) or [Signal Violet](signal-violet.hftheme). These are original color sets with no logos, remote fonts or guild assets. To share privately, export the file and send it through a trusted channel. No plugin, web account or public upload is needed.

## File format, version 1

A `.hftheme` is UTF-8 JSON up to 4 KiB, not a program or a ZIP archive. Copy a starter file, keep every key and edit only the values. `version` must be 1. Start `name` with a letter or number. Use only letters, combining marks, numbers, spaces and `&'!_-`, with no trailing space and at most 48 UTF-16 units. Choose `sans`, `mono` or `display` for `font` and a whole number from 0 to 16 for `radius`. Set all ten `colors` to six-digit `#RRGGBB` values:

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

Theme Studio requires **4.5:1 contrast** for `text`, `sub`, `accent` and the fixed transmit, warning and mute colors against each of `frame`, `bg`, `panel`, `field` and `soft`. It also checks `ink` against `accent`. If you can't apply or export, check the footer for the failing pair. The `line` border is decorative. Warnings, mute controls and security state should not depend on color alone.

Version 1 does not accept CSS, scripts, arbitrary fonts, image URLs or embedded art. A guild can recreate its palette without redistributing its private assets. Sharing a theme does not give anyone access to a server.
