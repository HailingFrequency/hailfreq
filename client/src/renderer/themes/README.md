# How to create a theme

In the [v0.4.0-alpha.3 Lounge](../../../radio/matrix/README.md), use the bottom-left gear → **Personal settings → Account → Open Theme Studio**. The chat in the preview is a local example, not a connection to a room. Clicking a starter or importing a file changes the draft only.

## Make Coast

1. Pick **Harbor**, choose **Duplicate** and name the copy **Coast**. Other starting points include Ember (charcoal and coral), Grove (green with monospaced text) and Iris (violet with rounded corners).
2. Set **Accent** to `#ffd486`, **Typography** to **Display** and **Corner radius** to 12 px. Notice the selected channel, author name and Send button. Display changes headings while leaving body text in Sans.
3. Check the chat, selection and button contrast readings. Try lowering the contrast of **Button text** by setting it to the same color as Accent. The footer explains what to fix; restore `#092331` to continue. **Reset draft** undoes all edits since the starting theme was loaded. Built-in starters never change.
4. Choose **Export** and check your downloads for `theme-Coast.hftheme` before applying. **Apply for me** closes the editor and selects the theme for your account on this server. Choose **Dark** under **Account → Theme** to switch back. Use **Import** to reopen an exported design.
5. The personal editor cannot publish. On a [matching development bridge](../../../../server/bridge/README.md), the community owner must first save a profile under **Server settings → Community setup**. Reopen **Server settings → Theme Studio**, import the exported file and choose **Review publish**. Verify the name and design. **Publish to community** replaces the shared theme, not members’ personal preferences. Members can opt in under **Account → Theme**. Keep private details out of the theme name. If publication cannot be confirmed, export your draft and check the latest server settings before trying again.

## Portable file

Save only the following JSON as `Coast.hftheme` (UTF-8, at most 4 KiB). This is the same recipe as above.

```json
{
  "version": 1,
  "name": "Coast",
  "colors": {
    "frame": "#0a1017",
    "bg": "#121c27",
    "panel": "#101923",
    "field": "#1c2937",
    "line": "#354658",
    "text": "#eff5fc",
    "sub": "#adbdcd",
    "accent": "#ffd486",
    "soft": "#133745",
    "ink": "#092331"
  },
  "font": "display",
  "radius": 12
}
```

Use all and only these fields, once each. The name must start with a letter or number, have no trailing spaces and fit in 48 UTF-16 units. Letters, combining marks, numbers, spaces and `&'!_-` are allowed. Font choices are `sans`, `mono` and `display`; the radius is a whole number from 0 to 16. All colors are opaque `#RRGGBB` values. No scripts, stylesheets, links, pictures, font files or other attachments are accepted.

Keep surfaces dark. Text (`text`), captions (`sub`), accents and the fixed transmit, warning and mute samples need at least **4.5:1** contrast against each of frame, chat (`bg`), panels, fields and selection (`soft`). Button text (`ink`) needs the same contrast against the accent. The border (`line`) is decorative. These checks use relative sRGB luminance, not hue; they do not certify every possible screen or state. Check a few real controls after applying your own theme.