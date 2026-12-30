import { existsSync } from "node:fs";
import { build } from "esbuild";
import { chromium } from "playwright";
import postcss from "postcss";
import tailwind from "tailwindcss";
import { expect, it } from "vitest";

// Optional offline computed-style check. HF_RAIL_CHROMIUM may point to a cached headless shell.
const executablePath = process.env.HF_RAIL_CHROMIUM ?? chromium.executablePath();
it.runIf(!!process.env.HF_RAIL_CHROMIUM || existsSync(executablePath))("themes the server icon menu and its forms without changing Dark", async () => {
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import { createRoot } from "react-dom/client";
      import "./src/renderer/index.css";
      import "./src/renderer/components/community.css";
      import { Sidebar } from "./src/renderer/components/Sidebar";
      const entry = { id: "a", label: "Local label", serverUrl: "https://a.invalid", lastLoginMethod: "local" };
      createRoot(document.body).render(<div className="hf-root flex h-full">
        <Sidebar servers={[{entry}]} activeServerId="a" onSaveScIntegration={() => {}} onChangePassword={() => {}} />
        <div><div className="hf-shell" data-skin="default" /></div>
      </div>);
    ` },
    jsx: "automatic", bundle: true, write: false, outdir: "out", loader: { ".woff2": "empty", ".webp": "empty" },
    // This menu styling fixture uses esbuild without Vite's asset plugin.
    // Resolve URL-only worklet assets as inert strings. Media is tested in Electron.
    plugins: [{ name: "url-only", setup(b) {
      b.onLoad({ filter: /\.(wasm|ts|js)$/ }, a =>
        a.suffix.endsWith("url") ? { contents: 'export default "about:blank"', loader: "js" } : undefined);
    } }],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const source = (ext: string) => outputFiles.find(file => file.path.endsWith(ext))!.text;
  const { css } = await postcss([tailwind()]).process(source(".css"), { from: undefined });
  const browser = await chromium.launch({ executablePath, chromiumSandbox: true });
  try {
    const page = await browser.newPage({ offline: true });
    page.setDefaultTimeout(2000);
    await page.addStyleTag({ content: css + "* { transition: none !important }" });
    await page.addScriptTag({ content: source(".js") });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const open = () => page.locator('.hf-servers button[draggable="true"]').click({ button: "right" });
    const panel = page.locator("div.border:has(h2)");
    const tokens = () => page.locator("[data-skin]").evaluate(el => {
      const probe = el.appendChild(document.createElement("span"));
      const resolve = (token: string) => {
        probe.style.backgroundColor = `var(--hf-${token})`;
        return getComputedStyle(probe).backgroundColor;
      };
      const colors = { panel: resolve("panel"), accent: resolve("accent"), field: resolve("field"), line: resolve("line"), soft: resolve("soft") };
      probe.remove();
      return colors;
    });
    const color = (locator: typeof panel, property = "background-color") =>
      locator.evaluate((el, prop) => getComputedStyle(el).getPropertyValue(prop), property);
    for (const skin of ["default", "rpk", "default"]) {
      const rpk = skin === "rpk";
      await page.locator(".hf-shell").evaluate((el, value) => el.setAttribute("data-skin", value), skin);
      const theme = await tokens();
      expect(await color(page.locator('.hf-servers [aria-current="page"]'))).toBe(theme.soft);
      const panelColor = rpk ? theme.panel : "rgb(15, 23, 42)";
      const accent = rpk ? theme.accent : "rgb(34, 211, 238)";
      const field = rpk ? theme.field : "rgb(30, 41, 59)";
      const action = rpk ? accent : "rgb(6, 182, 212)";
      await open();
      expect.soft(await color(panel)).toBe(panelColor);
      expect.soft(await color(page.getByRole("heading", { name: "Local label" }), "color")).toBe(accent);
      await button("Rename…").hover();
      expect.soft(await color(button("Rename…"))).toBe(field);
      await button("Rename…").click();
      await page.mouse.move(5, 5);
      const name = page.getByLabel("Server name");
      expect(await name.inputValue()).toBe("Local label");
      expect.soft(await color(name)).toBe(field);
      expect.soft(await color(name, "border-top-color")).toBe(action);
      expect.soft(await color(button("Save"))).toBe(action);
      await button("Cancel").click();
      await button("Remove from Hailfreq…").click();
      await page.mouse.move(5, 5);
      expect.soft(await color(button("Yes, remove"))).toBe(action);
      await button("Cancel").click();
      await button("Change password…").click();
      expect.soft(await color(page.getByLabel("Current password"))).toBe(field);
      await button("Cancel").click();
      await open();
      await button("Star Citizen integration…").click();
      expect.soft(await color(panel)).toBe(panelColor);
      const handle = page.getByPlaceholder("RSI handle");
      await handle.focus();
      expect.soft(await color(handle)).toBe(field);
      expect.soft(await color(handle, "border-top-color")).toBe(action);
      expect.soft(await color(button("Save"))).toBe(action);
      if (rpk) {
        expect.soft(await color(page.getByLabel("Watch Game.log for this server"), "accent-color")).toBe(accent);
        for (const pilot of ["One", "Two"]) {
          await handle.fill(pilot);
          await button("Add").click();
        }
        expect.soft(await color(panel.locator("ul"))).toBe(field);
        expect.soft(await color(panel.locator("li").last(), "border-top-color")).toBe(theme.line);
      }
      await button("Cancel").click();
    }
    // Administration replaces the shell; the same rail is still available.
    await page.locator(".hf-shell").evaluate(el => {
      el.setAttribute("class", "hf-admin-screen");
      el.setAttribute("data-skin", "rpk");
    });
    await open();
    expect(await color(panel)).toBe((await tokens()).panel);
    await button("Close").click();
  } finally {
    await browser.close();
  }
}, 20000);
