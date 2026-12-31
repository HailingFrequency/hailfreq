import type { CSSProperties } from "react";

export const labels = {
  frame: "Frame", bg: "Chat", panel: "Panels", field: "Fields", line: "Borders",
  text: "Text", sub: "Captions", accent: "Accent", soft: "Selection", ink: "Button text",
};
type ColorKey = keyof typeof labels;
export const colorKeys = Object.keys(labels) as ColorKey[];
export type ThemeSpec = {
  version: 1;
  name: string;
  colors: Record<ColorKey, string>;
  font: "sans" | "mono" | "display";
  radius: number;
};

export const presets: ThemeSpec[] = [
  {
    version: 1, name: "Harbor", font: "sans", radius: 8,
    colors: {
      frame: "#0a1017", bg: "#121c27", panel: "#101923", field: "#1c2937", line: "#354658",
      text: "#eff5fc", sub: "#adbdcd", accent: "#4fd9ed", soft: "#133745", ink: "#092331",
    },
  },
  {
    version: 1, name: "Ember", font: "display", radius: 4,
    colors: {
      frame: "#0c0d0e", bg: "#151618", panel: "#1b1c1f", field: "#292a2e", line: "#42434a",
      text: "#fffbf7", sub: "#ccc4be", accent: "#ff756c", soft: "#482125", ink: "#1f0606",
    },
  },
  {
    version: 1, name: "Grove", font: "mono", radius: 2,
    colors: {
      frame: "#091410", bg: "#101e1c", panel: "#152823", field: "#1e342e", line: "#415d51",
      text: "#ebfff0", sub: "#b1c9ba", accent: "#aff595", soft: "#28452b", ink: "#142615",
    },
  },
  {
    version: 1, name: "Iris", font: "sans", radius: 14,
    colors: {
      frame: "#150f22", bg: "#20192f", panel: "#28213a", field: "#332846", line: "#534968",
      text: "#fcf7ff", sub: "#d0c1df", accent: "#d3abff", soft: "#473056", ink: "#281333",
    },
  },
];

function exactRecord(input: unknown, keys: string[]): input is Record<string, unknown> {
  return !!input && typeof input === "object" && Object.getPrototypeOf(input) === Object.prototype &&
    Reflect.ownKeys(input).length === keys.length && keys.every(key => {
      const field = Object.getOwnPropertyDescriptor(input, key);
      return field?.enumerable && "value" in field;
    });
}

export const isHex = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

// WCAG relative luminance for an opaque sRGB color.
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const s = parseInt(hex.slice(i, i + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function contrastIssue(c: ThemeSpec["colors"]) {
  const foregrounds = [
    [labels.text, c.text], [labels.sub, c.sub], [labels.accent, c.accent],
    ["Transmit", "#64dfbc"], ["Warning", "#ffcc80"], ["Mute", "#ffa39f"],
  ];
  for (const surface of ["frame", "bg", "panel", "field", "soft"] as const) {
    for (const [title, color] of foregrounds) {
      if (contrast(color, c[surface]) < 4.5)
        return `${title} on ${labels[surface]} needs 4.5:1 contrast. Try darkening ${labels[surface]}.`;
    }
  }
  if (contrast(c.ink, c.accent) < 4.5) return "Button text on Accent needs 4.5:1 contrast.";
}

export function themeIssue(input: unknown): string | undefined {
  if (!exactRecord(input, ["version", "name", "colors", "font", "radius"]) || input.version !== 1)
    return "Expected a version 1 theme with no extra fields.";
  const { name, colors, font, radius } = input;
  if (typeof name !== "string" || name.length > 48 || name !== name.trim() ||
      !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'!_-]*$/u.test(name))
    return "Use 1–48 characters. Start with a letter or number. Use letters, numbers, spaces or &'!_- and no trailing space.";
  if (font !== "sans" && font !== "mono" && font !== "display")
    return "Choose Sans, Mono or Display.";
  if (typeof radius !== "number" || !Number.isInteger(radius) || radius < 0 || radius > 16)
    return "Corner radius must be a whole number from 0 to 16.";
  if (!exactRecord(colors, colorKeys)) return "Include only the ten palette colors.";
  for (const key of colorKeys) {
    if (!isHex(colors[key])) return `${labels[key]} needs six hex digits after #.`;
  }
  return contrastIssue(colors as ThemeSpec["colors"]);
}

export function validTheme(input: unknown): input is ThemeSpec {
  return themeIssue(input) === undefined;
}
const fonts = {
  sans: "HFInter, system-ui, sans-serif",
  mono: 'ui-monospace, "Cascadia Mono", monospace',
  display: 'HFOrbit, "Arial Black", system-ui, sans-serif',
};

// The editor can preview incomplete/low-contrast drafts, never arbitrary CSS.
export function previewStyle({ colors, font, radius }: ThemeSpec): CSSProperties {
  const vars: Record<string, string> = {};
  for (const key of colorKeys) {
    const color = isHex(colors[key]) ? colors[key] : presets[0].colors[key];
    vars[`--hf-${key}`] = vars[`--skin-${key}`] = color;
  }
  vars["--hf-font"] = font === "mono" ? fonts.mono : fonts.sans;
  vars["--hf-heading"] = fonts[font];
  vars["--hf-radius"] = `${radius}px`;
  vars["--skin-backdrop"] = vars["--hf-frame"] + "cf";
  vars["--skin-banner"] = vars["--hf-panel"] + "e6";
  vars["--skin-fade"] = vars["--hf-panel"] + "20";
  return vars as CSSProperties;
}

export function themeStyle(spec: ThemeSpec): CSSProperties {
  return validTheme(spec) ? previewStyle(spec) : {};
}
