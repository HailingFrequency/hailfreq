import { readFileSync } from "node:fs";
import { readTheme, themeBlob } from "../../src/renderer/themes/files";
import { expect, it } from "vitest";
import { presets, themeStyle, validTheme } from "../../src/renderer/themes";

it("accepts portable starters and admits exactly the v1 data fields", () => {
  expect(presets.length).toBeGreaterThanOrEqual(4);
  for (const preset of presets) expect(validTheme(preset), preset.name).toBe(true);
  const sample = presets[0];
  expect(validTheme({ ...sample, name: "美術部 2", radius: 0 })).toBe(true);
  for (const bad of [null, [], "{}", Object.create(sample), { ...sample, version: 2 },
    { ...sample, css: "x" }, { ...sample, font: ["sans"] }, { ...sample, font: "url(remote)" },
    ...[-1, NaN, 2.5, 17].map(radius => ({ ...sample, radius })),
    ...["", " ", "a".repeat(49), "abc\u202E", "https://example.invalid", "evil.test", "<svg>"].map(name => ({ ...sample, name })),
    ...[null, {}, { ...sample.colors, good: "#ffffff" }, ...["#fff", "#ff000080", "url(x)", ["#000000"]].map(line => ({ ...sample.colors, line }))]
      .map(colors => ({ ...sample, colors })),
    JSON.parse(JSON.stringify(sample).replace('{', '{"__proto__":{},')),
  ]) expect(validTheme(bad)).toBe(false);
});
it("checks readable text on every surface including selections and fixed status colors", () => {
  const sample = presets[0];
  const valid = (changes: Record<string, string>) => validTheme({ ...sample, colors: { ...sample.colors, ...changes } });
  for (const key of ["text", "sub", "accent"]) expect(valid({ [key]: sample.colors.soft })).toBe(false);
  for (const key of ["frame", "bg", "panel", "field", "soft"]) expect(valid({ [key]: sample.colors.text })).toBe(false);
  expect(valid({ ink: sample.colors.accent })).toBe(false);
  expect(valid({ accent: "#ffffff", ink: "#767676" })).toBe(true);
  expect(valid({ accent: "#ffffff", ink: "#777777" })).toBe(false);
  expect(valid({ frame: "#666666", text: "#ffffff", sub: "#ffffff", accent: "#ffffff" })).toBe(false);
});

it("round trips only bounded UTF-8 .hftheme data, with no silent repairs", async () => {
  for (const preset of presets) {
    const file = new File([themeBlob(preset)], "starter.hftheme");
    expect(file.size).toBeLessThanOrEqual(4096);
    expect(await readTheme(file)).toStrictEqual(preset);
  }
  const json = JSON.stringify(presets[0]);
  await expect(readTheme(new File([json], "a.hftheme.js"))).rejects.toThrow(/hftheme/);
  await expect(readTheme(new File([json.padEnd(4097)], "a.hftheme"))).rejects.toThrow(/4 KiB/);
  for (const text of ["{", json.replace('{', '{"version":0,'), json.replace('{', '{"src":"file:secret",'), new Uint8Array([255])])
    await expect(readTheme(new File([text], "a.hftheme"))).rejects.toThrow();
  expect(() => themeBlob({ ...presets[0], name: "../bad" })).toThrow();
});
it("maps both token families without author-controlled properties or status overrides", () => {
  for (const preset of presets) {
    const style = themeStyle(preset);
    for (const [key, color] of Object.entries(preset.colors)) {
      expect(style).toHaveProperty(`--hf-${key}`, color);
      expect(style).toHaveProperty(`--skin-${key}`, color);
    }
    expect(style).toHaveProperty("--hf-radius", `${preset.radius}px`);
    expect(style).not.toHaveProperty("--hf-good");
    expect(style).not.toHaveProperty("--hf-attention");
    expect(JSON.stringify(style)).not.toMatch(/url\(|https?:/i);
  }
  expect(themeStyle({ ...presets[0], colors: { ...presets[0].colors, field: "url(x)" } })).toEqual({});
});
it("imports the worked Coast recipe from the creator guide", async () => {
  const guide = readFileSync(new URL("../../src/renderer/themes/README.md", import.meta.url), "utf8");
  const json = guide.split("```json")[1].split("```")[0];
  expect(await readTheme(new File([json], "Coast.hftheme"))).toStrictEqual({
    ...presets[0], name: "Coast", font: "display", radius: 12,
    colors: { ...presets[0].colors, accent: "#ffd486" },
  });
});
