import { existsSync } from "node:fs";
import { build } from "esbuild";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";
import { presets } from "../../src/renderer/themes";

// Use the same cached, sandboxed Chromium as the server rail check.
const executablePath = process.env.HF_RAIL_CHROMIUM ?? chromium.executablePath();
const offline = it.runIf(!!process.env.HF_RAIL_CHROMIUM || existsSync(executablePath));
async function studio(check: (page: Page) => Promise<void>, publisher = false) {
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import "./src/renderer/components/community.css";
      import { createRoot } from "react-dom/client";
      import { ThemeStudio, presets, themeStyle } from "./src/renderer/themes";
      const root = createRoot(document.body);
      const apply = theme => document.body.dataset.applied = JSON.stringify(theme);
      const publish = async theme => {
        const count = Number(document.body.dataset.attempts || 0) + 1;
        document.body.dataset.attempts = String(count);
        if (count === 1) throw new Error('private error details');
        await new Promise(resolve => window.finish = resolve);
        document.body.dataset.shared = JSON.stringify(theme);
      };
      root.render(<div className="hf-root" style={themeStyle(presets[1])}>
        <div className="hf-server-options" id="rail"><div className="bg-slate-900"><button className="bg-brand-500">Rail action</button></div></div>
        <main className="hf-shell" data-skin="custom" style={themeStyle(presets[1])}>
        <div className="hf-server-options"><section className="bg-slate-900"><input className="bg-slate-800" />
          <button className="bg-brand-500">Action</button></section></div>
        <div className="cc-entry" />
        <div className="hf-console" data-tx="true"><span className="hf-transmit">Live</span>
          <span className="hf-tool" data-muted="true">Muted</span></div>
        <ThemeStudio onApply={apply} onClose={() => root.unmount()} onPublish={${publisher} ? publish : undefined} />
      </main></div>);
    ` },
    loader: { ".woff2": "empty", ".webp": "empty" }, jsx: "automatic", bundle: true, write: false, outdir: "out",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const browser = await chromium.launch({ executablePath, chromiumSandbox: true });
  try {
    const page = await browser.newPage({ offline: true });
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", req => { if (!req.url().startsWith("blob:")) errors.push(req.url()); });
    page.setDefaultTimeout(2500);
    await page.addStyleTag({ content: outputFiles.find(f => f.path.endsWith(".css"))!.text });
    await page.addScriptTag({ content: outputFiles.find(f => f.path.endsWith(".js"))!.text });
    await page.getByRole("dialog", { name: "Theme Studio" }).waitFor();
    await check(page);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

offline("edits an isolated copy, previews safely, resets and applies only by request", async () => {
  await studio(async page => {
    expect(await page.getByRole("button", { name: /publish/i }).count()).toBe(0);
    await page.getByText("How to create a theme").click();
    await page.getByText(/4 KiB/).first().waitFor();
    await button(page, "Grove").click();
    await button(page, "Duplicate").click();
    expect(await page.getByLabel("Theme name").inputValue()).toBe("Grove copy");
    const hex = page.getByLabel("Accent hex");
    await hex.fill("#ffe8aa99");
    expect(await button(page, "Apply for me").isDisabled()).toBe(true);
    await hex.fill("url(x)");
    const preview = page.getByRole("region", { name: "Live preview" });
    expect(await preview.getAttribute("style")).not.toContain("url(");
    expect(await button(page, "Apply for me").isDisabled()).toBe(true);
    await hex.fill(presets[2].colors.bg);
    expect(await button(page, "Export").isDisabled()).toBe(true);
    await hex.fill("#ffe8aa");
    expect(await preview.evaluate(el => getComputedStyle(el).getPropertyValue("--hf-accent"))).toBe("#ffe8aa");
    await button(page, "Reset draft").click();
    expect(await hex.inputValue()).toBe(presets[2].colors.accent);
    expect(await page.locator("body").getAttribute("data-applied")).toBeNull();
    await page.getByLabel("Typography").selectOption("sans");
    await page.getByLabel("Corner radius").press("End");
    await button(page, "Apply for me").click();
    expect(JSON.parse((await page.locator("body").getAttribute("data-applied"))!)).toEqual({ ...presets[2], font: "sans", radius: 16 });
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
  });
});
offline("round trips a local download, protects edited drafts and never applies an import", async () => {
  await studio(async page => {
    await button(page, "Iris").click();
    const [download] = await Promise.all([page.waitForEvent("download"), button(page, "Export").click()]);
    expect(download.suggestedFilename()).toMatch(/\.hftheme$/);
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    const buffer = Buffer.concat(chunks);
    expect(JSON.parse(buffer.toString())).toEqual(presets[3]);
    const upload = async (data: Buffer) => {
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button(page, "Import").click()]);
      await chooser.setFiles({ name: "sample.hftheme", mimeType: "application/json", buffer: data });
    };
    const name = page.getByLabel("Theme name");
    await name.fill("Keep me");
    await upload(Buffer.from("{"));
    await page.getByText(/Could not read/).waitFor();
    expect(await name.inputValue()).toBe("Keep me");
    await button(page, "Harbor").click();
    await button(page, "Keep editing").click();
    expect(await name.inputValue()).toBe("Keep me");
    await page.keyboard.press("Escape");
    await button(page, "Keep editing").click();
    await upload(buffer);
    await button(page, "Replace draft").click();
    expect(await name.inputValue()).toBe("Iris");
    expect(await page.locator("body").getAttribute("data-applied")).toBeNull();
  });
});
offline("reviews each community publish, retries without private errors and locks in flight", async () => {
  await studio(async page => {
    const body = page.locator("body");
    await button(page, "Ember").click();
    await button(page, "Review publish").click();
    await page.getByRole("heading", { name: /Ember/ }).waitFor();
    expect(await body.getAttribute("data-attempts")).toBeNull();
    await page.keyboard.press("Escape");
    await page.getByLabel("Theme name").fill("New name");
    await button(page, "Review publish").click();
    await page.getByRole("heading", { name: /New name/ }).waitFor();
    const publish = button(page, "Publish to community");
    await publish.click();
    await page.getByRole("alert").waitFor();
    expect(await body.innerText()).not.toContain("private error details");
    expect(await body.getAttribute("data-attempts")).toBe("1");
    await publish.click();
    await page.keyboard.press("Escape");
    expect(await publish.isDisabled()).toBe(true);
    await page.evaluate(() => (window as Window & { finish?: () => void }).finish!());
    await page.getByText(/Published/).waitFor();
    expect(JSON.parse((await body.getAttribute("data-shared"))!)).toEqual({ ...presets[1], name: "New name" });
    expect(await body.getAttribute("data-applied")).toBeNull();
  }, true);
});
offline("skins host controls and leaves live transmission and mute colors intact", async () => {
  await studio(async page => {
    const css = (selector: string, prop = "background-color") => page.locator(selector).evaluate(
      (el, key) => getComputedStyle(el).getPropertyValue(key), prop);
    expect(await css(".hf-shell", "color")).toBe("rgb(255, 251, 247)");
    expect(await css(".hf-server-options section")).toBe("rgb(27, 28, 31)");
    expect(await css(".hf-server-options input")).toBe("rgb(41, 42, 46)");
    expect(await css("main .hf-server-options button")).toBe("rgb(255, 117, 108)");
    expect(await css("main .hf-server-options button", "border-radius")).toBe("4px");
    expect(await css(".cc-entry", "border-radius")).toBe("4px");
    expect(await css("#rail div")).toBe("rgb(27, 28, 31)");
    expect(await css("#rail button")).toBe("rgb(255, 117, 108)");
    expect(await css(".hf-transmit")).toBe("rgb(100, 223, 188)");
    expect(await css(".hf-tool", "color")).toBe("rgb(255, 163, 159)");
  });
});
offline("keeps the footer and color controls reachable across viewport changes", async () => {
  await studio(async page => {
    for (const [width, height] of [[320, 640], [390, 844], [760, 640], [1024, 768], [1280, 800]]) {
      await page.setViewportSize({ width, height });
      await page.getByLabel("Button text hex").click();
      const clipped = await page.locator("dialog, .ts-body, .ts-pair, .ts-actions, .ts-swatch, .ts-swatch input[type=text]").evaluateAll(els =>
        els.filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.className || el.getAttribute("aria-label")));
      expect(clipped, `${width}px`).toEqual([]);
      if (width === 390) {
        const widths = await page.locator("footer button").evaluateAll(els => els.map(el => el.clientWidth));
        expect(new Set(widths).size).toBe(1);
      }
      const covered = await page.locator("dialog header button, dialog footer button").evaluateAll(els =>
        els.filter(el => {
          const rect = el.getBoundingClientRect();
          return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) !== el;
        }).map(el => el.textContent));
      expect(covered, `${width}px`).toEqual([]);
    }
  }, true);
});
