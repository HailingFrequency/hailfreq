// Test driver only; not bundled in the client. All credentials stay inside the sandbox.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { setTimeout as delay } from "node:timers/promises";

const synapse = process.env.LAB_SYNAPSE;
assert.match(synapse, /^http:\/\/127\.0\.0\.1:\d+$/);
const nonce = randomUUID();

// Normal TLS validation, with the throwaway CA trusted only by the temporary profiles.
export function trust(home) {
  const db = `${home}/.pki/nssdb`;
  mkdirSync(db, { recursive: true, mode: 0o700 });
  const run = (...args) =>
    execFileSync("certutil", ["-d", `sql:${db}`, ...args], { stdio: "ignore" });
  run("-N", "--empty-password");
  run("-A", "-t", "C,,", "-n", "Lab", "-i", "/tls/root.crt");
}

// Separate TLS listeners for attribution, forwarding unchanged to the SAME Synapse.
// Browser requests, including startup requests before a CDP attach, are counted here.
export async function front() {
  const fresh = () => ({
    attempts: 0,
    login: 0,
    signed: 0,
    backup: 0,
    secret: 0,
    sync: 0,
    whoami: 0,
    encrypted: 0,
    clearMessages: 0,
  });
  let current = fresh();
  const server = https.createServer(
    {
      cert: readFileSync("/tls/server.crt"),
      key: readFileSync("/tls/server.key"),
    },
    (req, res) => {
      // Capture the generation at request time. A delayed pre-exit long poll
      // must not count toward the restarted client's initial sync.
      const counts = current;
      const path = req.url.split("?")[0];
      // The radio lab is a native Matrix deployment without the signup module.
      // Simulate a gateway that returns a plain 404 without CORS on preflight.
      if (process.env.LAB_RADIO === "1" && path === "/_hailfreq/registration") {
        if (req.method === "OPTIONS") {
          counts.legacyOptions = (counts.legacyOptions ?? 0) + 1;
          return res.writeHead(404).end();
        }
        // Some file-origin Electron builds skip preflight. Exercise the same
        // opaque fetch failure instead of returning a readable 404 there.
        counts.legacyDrop = (counts.legacyDrop ?? 0) + 1;
        return res.destroy();
      }
      const station =
        process.env.LAB_RADIO === "1" &&
        ["/lk-auth/station", "/lk-auth/token"].includes(path);
      if (
        !station &&
        path !== "/_hailfreq/registration" &&
        !path.startsWith("/_matrix/") &&
        path !== "/.well-known/matrix/client"
      )
        return res.writeHead(404).end();
      if (req.method === "POST" && path.endsWith("/login")) counts.attempts++;
      const upstream = http.request(
        station ? "http://127.0.0.1:8088" : synapse,
        {
          method: req.method,
          path: station ? path.slice("/lk-auth".length) : req.url,
          headers: req.headers,
        },
        (reply) => {
          const status = reply.statusCode;
          if (status === 200) {
            if (
              req.method === "PUT" &&
              path.includes("/send/m.room.encrypted/")
            )
              counts.encrypted++;
            if (req.method === "PUT" && path.includes("/send/m.room.message/"))
              counts.clearMessages++;
            if (req.method === "POST" && path.endsWith("/login"))
              counts.login++;
            if (
              req.method === "POST" &&
              path.endsWith("/keys/device_signing/upload")
            )
              counts.signed++;
            if (req.method === "POST" && path.endsWith("/room_keys/version"))
              counts.backup++;
            if (
              req.method === "PUT" &&
              path.endsWith("/account_data/m.secret_storage.default_key")
            )
              counts.secret++;
            if (req.method === "GET" && path.endsWith("/sync")) {
              reply.once("end", () => {
                if (reply.complete) counts.sync++;
              });
            }
            if (req.method === "GET" && path.endsWith("/account/whoami"))
              counts.whoami++;
          }
          res.writeHead(status, reply.headers);
          reply.pipe(res);
        },
      );
      upstream.on("error", () => res.destroy());
      res.on("close", () => upstream.destroy());
      req.pipe(upstream);
    },
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    server,
    url: `https://127.0.0.1:${server.address().port}`,
    get counts() {
      return current;
    },
    restart() {
      current = fresh();
    },
  };
}

export async function snapshot({ name, page, profile }, bridge) {
  const user = `@${name}:hf.test`;
  await page
    .getByRole("button", { name: `Account · ${user}`, exact: true })
    .waitFor();
  const { servers } = JSON.parse(readFileSync(`${profile}/settings.json`));
  assert.equal(servers.length, 1);
  const { id, serverUrl, userId } = servers[0];
  assert.equal(userId, user);
  assert.equal(serverUrl, bridge.url);
  assert.match(id, /^[0-9a-f-]{36}$/);
  const file = `${profile}/credentials/${id}`;
  assert(!existsSync(file + ".json"));
  const info = statSync(file + ".enc");
  assert(info.size > 0 && (info.mode & 0o777) === 0o600);
  // Return only an opaque per-run comparison, not credentials or device keys.
  const identity = await page.evaluate(
    async ({ id, user, nonce, url }) => {
      const record = await window.hailfreq.invoke("tokens:load", {
        serverId: id,
      });
      if (
        record?.setupPending !== false ||
        record.lastLoginMethod !== "local" ||
        record.userId !== user ||
        record.homeserverUrl !== url ||
        !record.deviceId ||
        !record.accessToken ||
        !record.localDevice?.fingerprint ||
        !record.localDevice.key
      )
        return null;
      const stores = (await indexedDB.databases()).map((db) => db.name);
      if (
        !["::matrix-sdk-crypto", "::matrix-sdk-crypto-meta"].every((suffix) =>
          stores.some(
            (name) => name.startsWith("hf-v1-") && name.endsWith(suffix),
          ),
        )
      )
        return null;
      const data = [
        nonce,
        user,
        record.deviceId,
        record.localDevice.fingerprint,
        record.localDevice.key,
        record.accessToken,
      ];
      return [
        ...new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(JSON.stringify(data)),
          ),
        ),
      ];
    },
    { id, user, nonce, url: bridge.url },
  );
  assert(identity);
  for (let i = 0; i < 100 && !bridge.counts.sync; i++) await delay(100);
  assert(bridge.counts.sync > 0);
  return { id, identity };
}

export async function first(station, bridge, sponsor) {
  const { name, page } = station;
  let stage = "registration";
  let network = "none";
  page.on("requestfailed", (request) => {
    const code = request.failure()?.errorText;
    if (/^net::ERR_[A-Z_]+$/.test(code)) network = code;
  });
  try {
    const password =
      sponsor === true ? readFileSync("/tls/seed", "utf8") : randomUUID();
    if (!sponsor) {
      const r = await fetch(`${synapse}/_matrix/client/v3/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "error",
        body: JSON.stringify({
          username: name,
          password,
          inhibit_login: true,
          auth: { type: "m.login.dummy" },
        }),
      });
      assert(r.ok);
      const registered = await r.json();
      assert(
        registered.user_id === `@${name}:hf.test` &&
          !registered.access_token &&
          !registered.device_id,
      );
    }
    stage = "server discovery";
    let invitation;
    if (sponsor && sponsor !== true) {
      stage = "generate one-use invitation";
      await sponsor
        .getByRole("button", { name: /Registration requests/ })
        .click();
      await sponsor
        .getByRole("button", { name: "Invite links", exact: true })
        .click({ timeout: 5000 });
      await sponsor
        .getByRole("button", { name: "Generate invitation", exact: true })
        .click();
      const link = await sponsor
        .getByLabel("Invitation link", { exact: true })
        .inputValue();
      assert(
        new URL(link).pathname === "/invite" &&
          new URL(link).hash.startsWith("#HF2-"),
      );
      invitation = new URL(link).hash.slice(1);
      await sponsor.getByRole("button", { name: "Close", exact: true }).click();
    }
    // Profiles use separate, trusted TLS ports for the same isolated server.
    await page
      .getByLabel("Server URL")
      .fill(invitation ? `${bridge.url}/invite#${invitation}` : bridge.url);
    await page.getByRole("button", { name: "Add server" }).click();
    if (sponsor && sponsor !== true) {
      const button = (p, name) => p.getByRole("button", { name, exact: true });
      stage = "confirm invite origin";
      await page
        .getByText("Invited by @alpha:hf.test", { exact: true })
        .first()
        .waitFor();
      assert(
        !readFileSync(`${station.profile}/settings.json`, "utf8").includes(
          invitation,
        ),
      );
      await button(page, "Use invitation").click();
      stage = "denied application";
      await page
        .getByRole("dialog")
        .getByLabel("Username", { exact: true })
        .fill("DecLined");
      await page.getByText("Login ID: declined", { exact: true }).waitFor({ timeout: 4000 });
      await page.getByText("Display name: DecLined", { exact: true }).waitFor({ timeout: 4000 });
      console.log("PASS: mixed-case signup previews separate login and display names");
      await button(page, "Submit request").click();
      await page.getByText("Awaiting approval", { exact: true }).waitFor();
      await sponsor
        .getByRole("button", { name: /Registration requests/ })
        .click();
      await sponsor
        .getByText(/Invited by @alpha:hf.test/)
        .first()
        .waitFor();
      await button(sponsor, "Deny").click();
      await button(sponsor, "Confirm denial").click();
      await sponsor
        .getByText("No pending requests.", { exact: true })
        .waitFor();
      await button(sponsor, "Close").click();
      await button(page, "Check status").click();
      await page.getByText("Request denied", { exact: true }).waitFor();
      await button(page, "Back to sign in").click();
      console.log(
        "PASS: admin generated share link, applicant preview, origin-only storage and denial",
      );
      stage = "cancel pending invitation preview";
      await sponsor
        .getByRole("button", { name: /Registration requests/ })
        .click();
      await button(sponsor, "Invite links").click();
      await button(sponsor, "Generate invitation").click();
      const spare = await sponsor
        .getByLabel("Invitation code", { exact: true })
        .inputValue();
      await button(sponsor, "Close").click();
      await button(page, "I have an invitation").click();
      await page
        .getByLabel("Invitation link or code", { exact: true })
        .fill(spare);
      await page.route("**/_hailfreq/registration", async (route) => {
        if (route.request().method() === "POST") await delay(600);
        await route.continue().catch(() => {});
      });
      await button(page, "Preview invitation").click();
      await button(page, "Checking…").waitFor();
      await button(page, "Cancel invitation").click();
      await delay(1100);
      await page.unroute("**/_hailfreq/registration");
      assert.equal(await button(page, "Use invitation").count(), 0);
      console.log("PASS: canceled preview did not restore an invite");
      stage = "application";
      await button(page, "Request an account").click({ timeout: 7000 });
      const endpoint = "**/_hailfreq/registration";
      await page.route(endpoint, async (route) => {
        if (
          route.request().method() === "POST" &&
          ["status", "apply"].includes(route.request().postDataJSON().action)
        )
          await delay(550);
        await route.continue();
      });
      await page
        .getByRole("dialog")
        .getByLabel("Username", { exact: true })
        .fill(name);
      await page.getByLabel("Message to administrators").fill("Voice check");
      await button(page, "Submit request").click();
      await page.getByText("Awaiting approval", { exact: true }).waitFor();
      stage = "unsaved code";
      const inert = await page.evaluate(
        () => !!document.querySelector("dialog:modal .reg-card"),
      );
      await page.keyboard.press("Escape");
      assert(await button(page, "Back to sign in").isDisabled());
      const code = await page
        .getByLabel("Your private request code")
        .inputValue();
      await page.getByText("I saved the code and can return later.").click();
      await button(page, "Back to sign in").click();
      await button(page, "Request an account").click();
      await button(page, "I have a request code").click();
      const field = page.getByLabel("Private request code", { exact: true });
      await field.fill(code);
      await button(page, "Check status").click();
      await page.getByText("Working…", { exact: true }).waitFor();
      const locked = await field.isDisabled();
      console.log(
        `Application: navigation blocked=${inert} receipt locked=${locked}`,
      );
      assert(inert && locked);
      await page.getByText("Awaiting approval", { exact: true }).waitFor();
      assert(
        (await page.getByLabel("Your private request code").inputValue()) ===
          code,
      );
      await page.unroute(endpoint);
      console.log(
        "PASS: denied, protected unsaved receipt and resumed delayed status",
      );
      stage = "queue";
      await sponsor
        .getByRole("button", { name: /Registration requests/ })
        .click();
      await button(sponsor, "Refresh").click();
      await sponsor.getByText("Voice check", { exact: true }).waitFor();
      const ref = await page.getByText(/^Reference: [a-f0-9]{10}$/).innerText();
      await sponsor.getByText(ref, { exact: true }).waitFor();
      await button(sponsor, "Approve").click();
      await button(sponsor, "Confirm approval").click();
      await sponsor
        .getByText("No pending requests.", { exact: true })
        .waitFor();
      stage = "activate";
      await button(page, "Check status").click();
      await page.getByLabel("New password", { exact: true }).fill(password);
      await page.getByLabel("Confirm password", { exact: true }).fill(password);
      await button(page, "Create account").click();
      await button(page, "Continue to sign in").click();
      // This time deliberately carry the spare preview through sign-in, without redeeming it.
      stage = "pending invitation";
      await button(page, "I have an invitation").click();
      await page
        .getByLabel("Invitation link or code", { exact: true })
        .fill(spare);
      await button(page, "Preview invitation").click();
      await button(page, "Use invitation").waitFor();
      console.log(
        "PASS: packaged applicant, server administrator approval and activation",
      );
    }
    await page.getByLabel("Username").fill(name);
    stage = "password login";
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    stage = "recovery screen";
    const saved = page.getByRole("heading", { name: "Save your Recovery Key" });
    await saved
      .or(page.getByRole("heading", { name: "Encryption setup failed" }))
      .waitFor({ timeout: 25000 });
    assert(await saved.isVisible());
    // Disposable account: confirm without reading, copying or recording the recovery key.
    stage = "encryption confirmation";
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Continue to Hailfreq" }).click();
    // Home first renders before loading audio preferences; wait for the real wizard.
    stage = "audio wizard";
    if (sponsor === true) {
      const next = page.getByRole("button", { name: /^Next/ });
      await next.click();
      await page.getByRole("heading", {name:/Step 2/}).waitFor();
      await next.click();
      await page.getByRole("radio", {name:"Toggle to talk"}).check();
      await page.getByRole("button", {name:"Capture PTT shortcut"}).click();
      await page.keyboard.press("Control+Shift+V");
      await page.getByRole("button", {name:"Finish",exact:true}).click();
      await page.waitForFunction(()=>{
        const v=JSON.parse(localStorage.getItem("hf.audio.voice.v1") || "null");
        return v?.mode==="toggle" && v.key==="Ctrl+Shift+V";
      });
      console.log("PASS: first-run mic mode and PTT chord saved");
    } else await page.getByRole("button", { name: "Skip setup", exact: true }).click();
    stage = "home and persistence";
    const result = await snapshot(station, bridge);
    const { login, signed, secret, backup } = bridge.counts;
    assert(
      bridge.counts.attempts === 1 && login === 1 && signed && secret && backup,
    );
    console.log(
      `${name}: password login, cross-signing, secret storage, backup, home and sync passed`,
    );
    return result;
  } catch (err) {
    const line = err.stack?.match(/login\.mjs:(\d+):/)?.[1];
    const hint = await page
      .evaluate(() => {
        const text = document.body.innerText;
        return (
          [
            "Encryption setup failed",
            "Failed to fetch",
            "Failed to load",
            "Setting up encryption keys",
            "Unlock your OS keyring",
            "Local encryption store unavailable",
            "Matrix well-known discovery failed",
            "WebAssembly",
            "M_FORBIDDEN",
            "M_UNAUTHORIZED",
            "M_LIMIT_EXCEEDED",
            "M_UNKNOWN",
            "Sign in",
            "Welcome to Hailfreq",
            "Log out",
            "Saved device unavailable",
          ].find((s) => text.includes(s)) ?? "other"
        );
      })
      .catch(() => "closed");
    console.log(
      `FAIL: ${name} stage=${stage} line=${line} UI=${hint} transport=${network}`,
      bridge.counts,
    );
    throw Error();
  }
}

const hub = (page) =>
  page.getByRole("dialog", { name: "Server settings", exact: true });
const railMessages = (page) =>
  page
    .locator(".hf-servers")
    .getByRole("button", { name: "Messages", exact: true });

async function fromSettings(page, name) {
  await page.locator("button.hf-server-settings").click({ timeout: 6000 });
  await hub(page)
    .getByRole("button", { name, exact: true })
    .click({ timeout: 6000 });
}

async function panesCheck(page) {
  const previous = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
  }));
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click({ timeout: 3000 });
  const rooms = page.locator(".hf-rooms");
  const width = (element) => element.evaluate((el) => el.offsetWidth);
  const main = page.locator(".hf-lounge > .ops-main");
  const divider = page.getByRole("separator", { name: "Channel list width" });
  const input = page.getByLabel("Message input for general");
  await input.fill("draft during resize");
  await page.setViewportSize({ width: 1536, height: 760 });
  await divider.waitFor({ timeout: 3500 });
  assert.equal(await width(rooms), 320);
  const dragRight = async () => {
    const box = await divider.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 50);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 100, box.y + 50);
    await page.mouse.up();
  };
  await dragRight();
  assert.equal(await width(rooms), 420);
  await divider.press("ArrowLeft");
  assert.equal(await width(rooms), 410);
  await divider.dblclick();
  assert.equal(await width(rooms), 320);
  await divider.press("End");
  assert.equal(await width(rooms), 520);
  const context = page.locator(".hf-context");
  await click("Room members");
  assert.equal(await context.getByText("All room members").count(), 0);
  assert(await context.getByText("View calendar").isVisible());
  await context
    .getByRole("button", { name: "Operations", exact: true })
    .click();
  assert.equal(await context.getByText("View calendar").count(), 0);
  const original = await width(main);
  await click("Hide details");
  assert((await width(main)) > original + 200);
  await click("Members");
  await page.getByRole("dialog", { name: "Room members" }).waitFor();
  await page.keyboard.press("Escape");
  await click("Show details");
  await click("Room members");
  assert(await context.getByText("All room members").isVisible());
  assert.equal(await context.getByText("View calendar").count(), 0);
  await context
    .getByRole("button", { name: "Operations", exact: true })
    .click();
  const expectPaneWidth = async (expected) => {
    await page
      .waitForFunction(
        (px) => document.querySelector(".hf-rooms")?.offsetWidth === px,
        expected,
        { timeout: 2000 },
      )
      .catch(async (err) => {
        const actual = await page.evaluate(
          () => document.querySelector(".hf-rooms")?.offsetWidth,
        );
        console.log(`FAIL: channel width expected=${expected} actual=${actual}`);
        throw err;
      });
  };
  await page.setViewportSize({ width: 810, height: 700 });
  await expectPaneWidth(340);
  assert(await main.evaluate((el) => el.clientWidth >= 420));
  await divider.press("ArrowRight");
  assert.equal(await width(rooms), 340);
  await dragRight();
  assert.equal(await width(rooms), 340);
  await page.setViewportSize({ width: 1536, height: 760 });
  await expectPaneWidth(520);
  await divider.dblclick();
  await divider.press("ArrowRight");
  assert.equal(await input.inputValue(), "draft during resize");
  await input.fill("");
  await page.setViewportSize(previous);
  console.log(
    "PASS: resize, keyboard, reset, window bounds, folds, full details toggle and draft",
  );
}

async function checkRail(page) {
  const size = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
  }));
  const messages = railMessages(page);
  for (const width of [390, 760, 1024, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    const dock = page.locator(".hf-account");
    assert(
      await dock.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const left = document
          .querySelector(".hf-rooms")
          .getBoundingClientRect();
        const main = document
          .querySelector(".hf-lounge > .ops-main")
          .getBoundingClientRect();
        const servers = document
          .querySelector(".hf-servers")
          .getBoundingClientRect();
        return (
          r.left === 0 &&
          r.bottom === innerHeight &&
          servers.bottom <= r.top &&
          (innerWidth <= 760
            ? main.bottom <= r.top
            : Math.abs(r.right - left.right) < 2 && main.bottom === innerHeight)
        );
      }),
    );
    assert(
      await messages.evaluate((el) => {
        const rail = el.closest(".hf-servers");
        const server = rail.querySelector('button[draggable="true"]');
        const r = el.getBoundingClientRect();
        return (
          rail.querySelector("button") === el &&
          r.left >= 0 &&
          r.top >= 0 &&
          r.bottom <= server.getBoundingClientRect().top &&
          el.contains(
            document.elementFromPoint(
              r.left + r.width / 2,
              r.top + r.height / 2,
            ),
          )
        );
      }),
      `Messages unreachable at ${width}`,
    );
    await messages.press(width === 390 ? "Space" : "Enter");
    const inbox = page.getByRole("dialog", { name: "Private messages" });
    await inbox.getByRole("button", { name: "+ New conversation" }).waitFor();
    await page.keyboard.press("Escape");
    await inbox.waitFor({ state: "detached" });
    assert(await messages.evaluate((el) => document.activeElement === el));
  }
  await page.setViewportSize(size);
  console.log(
    "PASS: keyboard Messages above first server, focus return at 390, 760, 1024 and 1280",
  );
}

// Exercise actual dialog styles in Electron, including both CSS and Tailwind controls.
async function setTheme(page, value) {
  const gear = page.getByRole("button", {
    name: "Personal settings",
    exact: true,
  });
  assert.equal(
    await page.locator('.hf-header select[aria-label="Theme"]').count(),
    0,
  );
  await gear.click({ timeout: 5000 });
  const settings = page.getByRole("dialog", { name: "Personal settings" });
  await settings.getByLabel("Theme", { exact: true }).selectOption(value);
  await settings.getByRole("button", { name: "Close settings" }).click();
  await settings.waitFor({ state: "detached" });
}
async function checkCommunityTheme(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const badge = page.locator(".reg-badge");
  const surface = (element) =>
    element.evaluate((el) => getComputedStyle(el).backgroundColor);
  const original = await surface(badge);
  await setTheme(page, "rpk");
  const colors = await page.locator(".hf-shell").evaluate((shell) => {
    const probe = document.createElement("div");
    shell.append(probe);
    const values = ["panel", "field", "soft", "accent"].map((key) => {
      probe.style.backgroundColor = `var(--hf-${key})`;
      return getComputedStyle(probe).backgroundColor;
    });
    probe.remove();
    return values;
  });
  const [panel, field, soft, accent] = colors;
  assert.notEqual(soft, original);
  assert.equal(await surface(badge), soft);
  assert.equal(await surface(railMessages(page)), field);
  const serverIcon = page.locator('.hf-servers button[draggable="true"]').first();
  const railPanel = page.locator('.hf-server-options > .fixed > div');
  await serverIcon.click({button: 'right'});
  assert.equal(await surface(railPanel), panel);
  assert.equal(await railPanel.locator('h2').evaluate(el => getComputedStyle(el).color), accent);
  await button('Rename…').click();
  assert.equal(await surface(page.getByLabel('Server name')), field);
  await button('Cancel').click();
  await button('Star Citizen integration…').click();
  assert.equal(await surface(page.getByPlaceholder('RSI handle')), field);
  assert.equal(await surface(button('Save')), accent);
  await button('Cancel').click();
  console.log('PASS: RPK rail context menu, rename and Ship Link colors');
  for (const [name, close] of [
    ["Community invitations", "Close"],
    ["Server members", "Close members"],
    ["Choose a community owner", "Close roles"],
    ["My hangar", "Close hangar"],
    ["Fleet organizations", "Close organizations"],
    ["Operations calendar", "Close calendar"],
  ]) {
    console.log(`RPK: ${name}`);
    if (
      [
        "Community invitations",
        "Server members",
        "Choose a community owner",
      ].includes(name)
    ) {
      await fromSettings(page, name);
    } else {
      await button(name).click({ timeout: 6000 });
    }
    const dialog = page.locator("dialog[open]");
    assert.equal(await surface(dialog), panel, name);
    if (name === "Community invitations") {
      assert.equal(
        await surface(dialog.getByLabel("Invitation link or code")),
        field,
      );
    } else if (name === "My hangar") {
      assert.equal(await surface(button("Add ship")), accent);
      const sample = {
        entity_type: "ship",
        manufacturer_name: "Roberts Space Industries",
        name: "Galaxy",
        ship_code: "RSI_Galaxy",
        pledge_id: "lab-ignored-12345",
      };
      const file = {
        name: "shiplist.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify([sample, sample])),
      };
      const load = async () => {
        await button("Import from HangarXPLOR").click();
        await dialog.getByText("Download JSON", { exact: true }).waitFor();
        await dialog.locator('input[type="file"]').setInputFiles(file);
        await dialog.getByText(/2 recognized · 0 unknown/).waitFor();
      };
      await load();
      await button("Clear selection").click();
      assert(await button("Import 0 ships").isDisabled());
      await button("Select all new").click();
      await button("Import 2 ships").click();
      await dialog.getByText(/Imported 2 ships/).waitFor();
      await load();
      await dialog
        .getByText("All recognized ships are already saved.")
        .waitFor();
      await button("Cancel").click();
      assert(
        await page.evaluate(
          () => !JSON.stringify(localStorage).includes("lab-ignored-12345"),
        ),
      );
      console.log(
        "PASS: local HangarXPLOR selection, two hulls, no duplicate re-import or pledge ID storage",
      );
    } else if (name === "Operations calendar") {
      assert.equal(
        await surface(dialog.locator(".bg-brand-400").first()),
        accent,
      );
    } else if (name === "Choose a community owner") {
      await page
        .getByLabel("Owner account", { exact: true })
        .waitFor({ timeout: 6000 });
    }
    await dialog
      .getByRole("button", { name: close, exact: true })
      .click({ timeout: 6000 });
    await dialog.waitFor({ state: "detached", timeout: 3000 });
  }
  await setTheme(page, "default");
  assert.equal(await surface(badge), original);
  console.log(
    "PASS: RPK dialog surfaces, controls, owner setup shortcut and Dark reset",
  );
  return panel;
}

async function checkPrivateMessages(sender, receiver, a, b) {
  const click = async (p, name) => {
    try {
      await p
        .getByRole("button", { name, exact: true })
        .click({ timeout: 7000 });
    } catch {
      console.log(`FAIL: DM control ${name.replace(/@.*/, "account")}`);
      throw Error();
    }
  };
  const open = (p) => railMessages(p).click({ timeout: 7000 });
  const box = (p) => p.getByRole("dialog", { name: "Private messages" });
  const compose = (p) => box(p).getByLabel("Private message", { exact: true });
  const wire = [a.counts.encrypted, b.counts.encrypted];
  const clear = a.counts.clearMessages + b.counts.clearMessages;
  console.log("DM: member actions and explicit request");
  await fromSettings(sender, "Server members");
  const member = sender
    .getByRole("listitem")
    .filter({ hasText: "@bravo:hf.test" });
  await member.click({ button: "right", timeout: 7000 });
  await click(member, "Message @bravo:hf.test");
  await click(box(sender), "Send message request");
  await box(sender)
    .getByText("Waiting for acceptance")
    .waitFor({ timeout: 9000 });
  assert.equal(await compose(sender).count(), 0);
  await railMessages(receiver).locator(".dm-badge").waitFor({ timeout: 9000 });
  await open(receiver);
  await click(box(receiver), "Message requests");
  await click(box(receiver), "Open @alpha:hf.test");
  await click(box(receiver), "Accept request");
  console.log("DM: encrypted exchange");
  await compose(receiver).waitFor({ timeout: 12000 });
  await click(box(receiver), "Close messages");
  await compose(sender).fill("flight check 41", { timeout: 12000 });
  await compose(sender).press("Enter");
  await railMessages(receiver).locator(".dm-badge").waitFor({ timeout: 9000 });
  await open(receiver);
  await click(box(receiver), "Unread");
  await click(box(receiver), "Open @alpha:hf.test");
  await box(receiver)
    .getByText("flight check 41", { exact: true })
    .waitFor({ timeout: 12000 });
  await compose(receiver).fill("return check 42");
  await click(box(receiver), "Send");
  await box(sender)
    .getByText("return check 42", { exact: true })
    .waitFor({ timeout: 12000 });
  assert(a.counts.encrypted > wire[0] && b.counts.encrypted > wire[1]);
  assert.equal(a.counts.clearMessages + b.counts.clearMessages, clear);
  await compose(sender).fill("unsent draft");
  await click(box(sender), "Close messages");
  await click(box(sender), "Keep writing");
  assert.equal(await compose(sender).inputValue(), "unsent draft");
  await compose(sender).fill("");
  await click(box(sender), "+ New conversation");
  await box(sender).getByLabel("Username or full account ID").fill("bravo");
  await box(sender)
    .locator(".dm-card")
    .getByRole("button", { name: /@bravo:hf\.test$/i })
    .first()
    .click({ timeout: 6000 });
  await compose(sender).waitFor({ timeout: 6000 });
  assert.equal(
    await box(sender)
      .getByRole("button", { name: "Send message request" })
      .count(),
    0,
  );
  await click(box(receiver), "Mute");
  await click(box(receiver), "Unmute");
  await click(box(receiver), "Block");
  await click(box(receiver), "Confirm block");
  await box(receiver)
    .getByRole("button", { name: "Unblock" })
    .waitFor({ timeout: 5000 });
  assert.equal(await compose(receiver).count(), 0);
  await click(box(receiver), "Unblock");
  await compose(receiver).waitFor({ timeout: 7000 });
  const size = await receiver.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
  }));
  for (const width of [390, 760, 1024, 1280]) {
    await receiver.setViewportSize({ width, height: 700 });
    await receiver.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => resolve())),
    );
    assert(await compose(receiver).isVisible());
    assert(
      await box(receiver).evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.getBoundingClientRect().right <= innerWidth,
      ),
    );
  }
  await receiver.setViewportSize(size);
  console.log("PASS: private conversation fits 390, 760, 1024 and 1280");
  for (const p of [sender, receiver]) await click(box(p), "Close messages");
  console.log(
    "PASS: private request, bidirectional encrypted text, unread, mute and block",
  );
}

export async function exercise(alpha, bravo, launch) {
  const a = await front();
  const b = await front();
  try {
    const before = await first(alpha, a, true);
    const logins = a.counts.login;
    await alpha.reopenFromTray();
    assert.deepEqual(await snapshot(alpha, a), before);
    assert.equal(a.counts.login, logins);
    console.log("PASS: tray return kept the same encrypted device without a new login");
    const other = await first(bravo, b, alpha.page);
    assert.equal(
      await bravo.page
        .getByRole("button", { name: /Registration requests/ })
        .count(),
      0,
    );
    const button = (p, n) => p.getByRole("button", { name: n, exact: true });
    await button(alpha.page, "Invite links").click();
    await button(alpha.page, "Generate invitation").click();
    const existingCode = await alpha.page
      .getByLabel("Invitation code", { exact: true })
      .inputValue();
    await button(alpha.page, "Close").click();
    await bravo.page
      .locator(
        'button.hf-server-settings[aria-description="Invitation pending"]',
      )
      .waitFor();
    await fromSettings(bravo.page, "Community invitations");
    await button(bravo.page, "Use a different code").click();
    await bravo.page
      .getByLabel("Invitation link or code", { exact: true })
      .fill(existingCode);
    await button(bravo.page, "Preview invitation").click();
    await button(bravo.page, "Request access").click();
    await bravo.page
      .getByText("Request sent for approval.", { exact: true })
      .waitFor();
    const reference = await bravo.page
      .getByText(/^Reference: [a-f0-9]{10}$/)
      .first()
      .innerText();
    await alpha.page
      .getByRole("button", { name: /Registration requests/ })
      .click();
    await alpha.page.getByText(reference, { exact: true }).waitFor();
    await button(alpha.page, "Approve").click();
    await button(alpha.page, "Confirm approval").click();
    await alpha.page
      .getByText("No pending requests.", { exact: true })
      .waitFor();
    await button(bravo.page, "Refresh").click();
    await bravo.page
      .getByText("Starting roles: Recruit", { exact: true })
      .waitFor();
    await button(bravo.page, "Close").click();
    console.log(
      "PASS: signed-in code redemption and approved Recruit assignment",
    );
    await button(alpha.page, "Close").click();
    await checkRail(bravo.page);
    const rpkPanel = await checkCommunityTheme(alpha.page);
    await alpha.page.locator("button.hf-server-settings").click();
    await button(hub(alpha.page), "Choose a community owner").waitFor({
      timeout: 6000,
    });
    assert.equal(await button(hub(alpha.page), "Channel settings").count(), 0);
    assert.equal(await button(hub(alpha.page), "Community roles").count(), 0);
    await button(hub(alpha.page), "Choose a community owner").click();
    await alpha.page
      .getByLabel("Owner account", { exact: true })
      .fill("@alpha:hf.test");
    await button(alpha.page, "Review owner").click();
    await button(alpha.page, "Confirm owner").click();
    await button(alpha.page, "Create role").waitFor();
    await button(bravo.page, "Create an operation").click();
    await bravo.page
      .getByText("Your role does not allow you to create missions.", {
        exact: true,
      })
      .waitFor({ timeout: 5000 });
    await button(bravo.page, "Cancel").click();
    await button(bravo.page, "Fleet organizations").click();
    await bravo.page
      .getByText("Your role does not allow you to create organizations.", {
        exact: true,
      })
      .waitFor();
    await button(bravo.page, "Close organizations").click();
    await button(alpha.page, "Create role").click();
    await alpha.page
      .getByLabel("Role name", { exact: true })
      .fill("Dispatcher");
    await alpha.page.getByLabel("View role history", { exact: true }).check();
    await alpha.page.getByLabel("Create missions", { exact: true }).check();
    await button(alpha.page, "Save role").click();
    await alpha.page.getByText("Saved.", { exact: true }).waitFor();
    await button(alpha.page, "Members").click();
    const directory = alpha.page.getByRole("dialog", {name:"Community roles"});
    const addDelta = button(directory,"Add to community: @delta:hf.test");
    const editDelta = button(directory,"Edit roles for @delta:hf.test");
    const peopleSearch = directory.getByLabel("Search members",{exact:true});
    await addDelta.waitFor({timeout:6000});
    assert.equal(await editDelta.count(),0);
    await peopleSearch.fill("DELT");
    assert.equal(await button(directory, "Edit roles for @bravo:hf.test").count(),0);
    await addDelta.click();
    await directory.getByText("Add to role directory: @delta:hf.test?",{exact:true}).waitFor();
    await button(directory,"Cancel").click();
    await addDelta.click();
    await button(directory,"Confirm member").click();
    await editDelta.waitFor({timeout:8000});
    assert.equal(await addDelta.count(),0);
    await editDelta.click();
    assert.equal(await directory.getByRole('checkbox',{checked:true}).count(),1);
    assert(await directory.getByRole('checkbox',{name:"@everyone",exact:true}).isChecked());
    await directory.getByRole('checkbox',{name:"Recruit",exact:true}).check();
    await button(directory,"Review changes").click();
    await button(directory,"Confirm changes").click();
    await directory.getByText("Saved.",{exact:true}).waitFor();
    await peopleSearch.fill("");
    console.log("PASS: existing local account visible, searched, canceled then enrolled with no assigned roles, explicit role edit");
    await button(alpha.page, "Edit roles for @bravo:hf.test").click();
    await alpha.page.getByLabel("Dispatcher", { exact: true }).check();
    await button(alpha.page, "Review changes").click();
    await button(alpha.page, "Confirm changes").click();
    await alpha.page.getByText("Saved.", { exact: true }).waitFor();
    await fromSettings(bravo.page, "Community roles");
    await button(bravo.page, "History").click();
    await bravo.page
      .getByText(/\+Dispatcher/)
      .first()
      .waitFor();
    assert.equal(await button(bravo.page, "Create role").count(), 0);
    await button(bravo.page, "Close roles").click();
    await button(alpha.page, "Close roles").click();
    console.log(
      "PASS: owner setup, role editor, cross-client assignment and delegated audit",
    );
    await fromSettings(alpha.page, "Server members");
    const roster = alpha.page.getByRole("dialog", { name: "Server members" });
    await roster
      .getByRole("listitem")
      .filter({ hasText: "@bravo:hf.test" })
      .getByText("Dispatcher", { exact: true })
      .waitFor();
    await button(roster, "Manage members").click();
    await editDelta.waitFor({timeout:7000});
    await peopleSearch.fill("recruit");
    await editDelta.waitFor();
    assert.equal(await addDelta.count(),0);
    await button(directory,"Close roles").click();
    console.log("PASS: owner roster opens role assignments and saved enrollment survives reopening");
    await alpha.page.locator("button.hf-server-settings").click();
    await button(hub(alpha.page), "Permissions").waitFor();
    await button(hub(alpha.page), "Registration requests").waitFor();
    await button(hub(alpha.page), "Import from Discord").waitFor();
    // Channel settings is owner-only. Exercise the actual route after setup.
    await button(hub(alpha.page), "Close").click();
    await setTheme(alpha.page, "rpk");
    await fromSettings(alpha.page, "Channel settings");
    const channels = alpha.page.getByRole("dialog", {
      name: "Channel settings",
    });
    assert.equal(
      await channels.evaluate((el) => getComputedStyle(el).backgroundColor),
      rpkPanel,
    );
    await button(channels, "Close channel settings").click();
    await setTheme(alpha.page, "default");
    await bravo.page.locator("button.hf-server-settings").click();
    await button(hub(bravo.page), "Role history").waitFor();
    assert.equal(
      await button(hub(bravo.page), "Import from Discord").count(),
      0,
    );
    assert.equal(
      await button(hub(bravo.page), "Registration requests").count(),
      0,
    );
    await button(hub(bravo.page), "Close").click();
    console.log(
      "PASS: server settings owner setup, eligible and delegated navigation",
    );
    await checkPrivateMessages(alpha.page, bravo.page, a, b);
    await button(alpha.page, "Set up General").click();
    await button(alpha.page, "Create both channels").click();
    await alpha.page.getByLabel("Message input for general").waitFor();
    await panesCheck(alpha.page);
    await button(alpha.page, "Talk in General Voice").waitFor();
    console.log("PASS: pre-existing General starter net");
    await button(bravo.page, "Create an operation").click();
    await bravo.page
      .getByPlaceholder("Operation Alpha, Exercise Bravo…")
      .fill("Trial mission");
    await bravo.page
      .getByPlaceholder("Objectives, area of operations, notes…")
      .fill("Private exercise");
    const createdRoom = bravo.page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname.endsWith("/createRoom") &&
        r.request().method() === "POST",
      { timeout: 7000 },
    );
    await button(bravo.page, "Create operation").click();
    const result = await createdRoom;
    assert.equal(result.status(), 200);
    await button(bravo.page, "Create operation").waitFor({ state: "hidden" });
    await bravo.page
      .waitForFunction(
        () => document.body.innerText.includes("Trial mission"),
        null,
        { timeout: 7000 },
      )
      .catch(async (e) => {
        console.log(
          `FAIL: mission response=${result.status()} desk=${await bravo.page.getByText("Operation desk", { exact: true }).count()} count=${await bravo.page.getByText("Trial mission", { exact: false }).count()}`,
        );
        throw e;
      });
    await button(alpha.page, "Fleet organizations").click();
    await alpha.page.getByPlaceholder("e.g. Night watch").waitFor();
    await button(alpha.page, "Close organizations").click();
    console.log(
      "PASS: server roster displays rank; mission creation denied then granted to the same account",
    );
    assert.equal(await button(bravo.page, "Import from Discord").count(), 0);
    assert.equal(await button(alpha.page, "Import from Discord").count(), 0);
    await fromSettings(alpha.page, "Import from Discord");
    const settings = alpha.page.getByRole("dialog", {
      name: "Channel settings",
    });
    const templateInput = settings.getByLabel("Discord template link or code", {
      exact: true,
    });
    await templateInput.waitFor();
    assert(await templateInput.evaluate((el) => el === document.activeElement));
    assert(
      await settings.getByLabel("Template JSON", { exact: true }).isHidden(),
    );
    assert(await button(settings, "Preview Discord layout").isDisabled());
    console.log(
      "PASS: owner settings open focused template field; no sidebar shortcut or non-owner control",
    );
    await settings
      .getByText("Import a JSON file or paste JSON", { exact: true })
      .click();
    const input = settings.getByLabel("Template JSON", { exact: true });
    await input.fill(
      JSON.stringify({
        name: "Private test template",
        serialized_source_guild: {
          name: "Voyagers",
          roles: [
            {
              id: 0,
              name: "@everyone",
              permissions: "104324689",
              color: 0,
              hoist: false,
              mentionable: false,
            },
            {
              id: 1,
              name: "Surveyor",
              permissions: "3072",
              color: 4243432,
              hoist: true,
              mentionable: false,
            },
          ],
          channels: [
            {
              id: 2,
              name: "Expedition",
              position: 0,
              type: 4,
              parent_id: null,
              permission_overwrites: [],
            },
            {
              id: 3,
              name: "landing-zone",
              position: 0,
              type: 0,
              parent_id: 2,
              permission_overwrites: [],
            },
            ...Array.from({ length: 8 }, (_, i) => ({
              id: 5 + i,
              name: `desk-${i}`,
              position: 1 + i,
              type: 0,
              parent_id: 2,
              permission_overwrites: [],
            })),
            {
              id: 13,
              name: "Flight deck",
              position: 1,
              type: 4,
              parent_id: null,
              permission_overwrites: [],
            },
            {
              id: 4,
              name: "Scout radio",
              position: 1,
              type: 2,
              parent_id: 13,
              permission_overwrites: [],
            },
          ],
        },
      }),
    );
    await button(settings, "Preview layout").click();
    await settings.getByText("Surveyor", { exact: true }).first().waitFor();
    await settings.getByText("landing-zone", { exact: true }).first().waitFor();
    assert.equal(await button(alpha.page, "landing-zone").count(), 0);
    await settings
      .getByLabel("I reviewed the layout and warnings", { exact: true })
      .check();
    let made = 0,
      limited = 0;
    let direct = 0;
    const tally = (r) => {
      if (r.request().method() !== "POST") return;
      const path = new URL(r.url()).pathname;
      if (path.endsWith("/createRoom")) direct++;
      if (
        path !== "/_hailfreq/registration" ||
        r.request().postDataJSON().action !== "layoutCreate"
      )
        return;
      if (r.status() === 200) made++;
      if (r.status() === 429) limited++;
    };
    await settings.getByText(/Paced server import/).waitFor({ timeout: 5000 });
    alpha.page.on("response", tally);
    const startImport = performance.now();
    const setupStart = a.counts.encrypted;
    await button(settings, "Import as new rooms").click();
    await settings
      .getByText("Layout imported.", { exact: true })
      .waitFor({ timeout: 30000 });
    alpha.page.off("response", tally);
    assert.equal(made, 12);
    assert.equal(a.counts.encrypted - setupStart, 1, "only Scout radio needed a voice key");
    assert.equal(limited, 0);
    assert.equal(direct, 0);
    console.log(
      `PASS: paced owner import ${made} rooms in ${((performance.now() - startImport) / 1000).toFixed(1)}s, ${limited} rate limits, no direct createRoom`,
    );
    await button(settings, "Export layout").click();
    const backup = await settings
      .getByLabel("Layout backup", { exact: true })
      .inputValue();
    assert(
      backup.includes("landing-zone") &&
        backup.includes("Scout radio") &&
        backup.includes("Surveyor") &&
        !backup.includes("@alpha:hf.test") &&
        !backup.includes("@bravo:hf.test"),
    );
    await settings
      .getByText("Import a JSON file or paste JSON", { exact: true })
      .click();
    await input.fill(backup);
    await button(settings, "Preview layout").click();
    await settings
      .getByText(/Category already exists: Expedition/)
      .first()
      .waitFor();
    assert(await button(settings, "Import as new rooms").isDisabled());
    const reviewBox = settings.getByLabel(
      "I reviewed the layout and warnings",
      { exact: true },
    );
    assert(await reviewBox.isDisabled());
    await button(settings, "Merge missing rooms").click({ timeout: 4000 });
    await settings.getByText(/Everything already exists/).waitFor();
    assert(await reviewBox.isDisabled());
    await button(settings, "Discard preview").click();
    const overlap = JSON.stringify({
      serialized_source_guild: {
        name: "Second template",
        roles: [
          { id: 0, name: "@everyone", permissions: "104324689" },
          { id: 1, name: "SURVEYOR", permissions: "0" },
        ],
        channels: [
          { id: 2, name: "General", type: 4 },
          { id: 3, name: "general", type: 0, parent_id: 2 },
          { id: 4, name: "General Voice", type: 2, parent_id: 2 },
          { id: 5, name: "dispatch", type: 0, parent_id: 2 },
          { id: 6, name: "Expedition", type: 4 },
          { id: 7, name: "landing-zone", type: 0, parent_id: 6 },
          { id: 8, name: "Crew radio", type: 2, parent_id: 6 },
        ].map((c) => ({ ...c, permission_overwrites: [] })),
      },
    });
    const previewOverlap = async (text = overlap) => {
      await settings
        .getByText("Import a JSON file or paste JSON", { exact: true })
        .click();
      await input.fill(text);
      await button(settings, "Preview layout").click();
      await settings
        .getByText("Category already exists: General", { exact: true })
        .first()
        .waitFor();
      await button(settings, "Merge missing rooms").click();
    };
    await previewOverlap();
    await settings
      .locator(".cl-chips")
      .getByText("Surveyor", { exact: true })
      .waitFor();
    await settings.locator(".cl-chips small bdi").first().waitFor();
    assert(
      (await settings.locator(".cl-chips small bdi").first().innerText()).trim()
        .length > 0,
    );
    const manage = settings.getByLabel("Manage the listed existing nets", {
      exact: true,
    });
    assert(await reviewBox.isDisabled());
    await manage.check();
    await reviewBox.check();
    await button(settings, "Import separate copies").click();
    assert(!(await reviewBox.isChecked()));
    await settings.getByText("General (2)", { exact: true }).first().waitFor();
    await button(settings, "Merge missing rooms").click();
    await manage.check();
    await reviewBox.check();
    made = 0;
    alpha.page.on("response", tally);
    await button(settings, "Add missing rooms").click();
    await settings
      .getByText("Layout merged.", { exact: true })
      .waitFor({ timeout: 25000 });
    alpha.page.off("response", tally);
    assert.equal(made, 2);
    assert.equal(a.counts.encrypted - setupStart, 2, "merge prepares only the new independent room");
    await button(settings, "Export layout").click();
    const merged = JSON.parse(
      await settings.getByLabel("Layout backup", { exact: true }).inputValue(),
    );
    assert.equal(merged.roles.filter((r) => r.name === "Surveyor").length, 1);
    assert.equal(merged.categories.length, 3);
    assert.deepEqual(
      merged.categories
        .find((c) => c.name === "General")
        .channels.map((h) => h.name),
      ["general", "dispatch"],
    );
    assert.equal(
      merged.categories.find((c) => c.name === "Expedition").channels.length,
      10,
    );
    await previewOverlap();
    await settings.getByText(/Everything already exists/).waitFor();
    assert(await reviewBox.isDisabled());
    await button(settings, "Discard preview").click();
    // Drop only the final registration POST after a successful Matrix link.
    // The next review must recover that same room, not create another one.
    const interrupted = JSON.parse(overlap);
    interrupted.serialized_source_guild.channels.push({
      id: 9,
      parent_id: 2,
      name: "restored-chat",
      type: 0,
      permission_overwrites: [],
    });
    const interruptedText = JSON.stringify(interrupted);
    let stopped = 0;
    made = 0;
    alpha.page.on("response", tally);
    await previewOverlap(interruptedText);
    await reviewBox.check();
    const registrationPath = "**/_hailfreq/registration";
    await alpha.page.route(registrationPath, async (route) => {
      const request = route.request();
      if (
        request.method() === "POST" &&
        request.postDataJSON().action === "layoutSave"
      ) {
        stopped++;
        return route.abort();
      }
      return route.continue();
    });
    await button(settings, "Add missing rooms").click();
    await settings
      .getByText(/Stopped at Saving channel permissions/)
      .first()
      .waitFor({ timeout: 30000 });
    await alpha.page.unroute(registrationPath);
    assert.equal(stopped, 1);
    assert.equal(made, 1);
    await button(settings, "Refresh for a new review").click();
    const recoverCheck = settings.getByLabel(
      "Recover the listed linked channels with template rules",
      { exact: true },
    );
    await recoverCheck.waitFor({ timeout: 10000 });
    assert(await reviewBox.isDisabled());
    await recoverCheck.check();
    await reviewBox.check();
    await button(settings, "Recover channels and apply merge").click();
    await settings
      .getByText("Layout merged.", { exact: true })
      .waitFor({ timeout: 15000 });
    alpha.page.off("response", tally);
    assert.equal(made, 1);
    await previewOverlap(interruptedText);
    await settings.getByText(/Everything already exists/).waitFor();
    assert(await reviewBox.isDisabled());
    await button(settings, "Discard preview").click();
    console.log(
      "PASS: interrupted final save, explicit recovery, no duplicate creation",
    );
    assert.equal(limited, 0);
    assert.equal(direct, 0);
    await button(settings, "Close channel settings").click();
    await fromSettings(alpha.page, "Voice setup");
    await settings.getByText("Ready", {exact: true}).nth(1).waitFor();
    assert(await button(settings, "Select all needing setup").isDisabled());
    assert.equal(a.counts.encrypted - setupStart, 2, "review never rotates usable keys");
    await button(settings, "Close channel settings").click();
    console.log("PASS: new imported voice and merged call ready, prior rooms not rekeyed");
    await button(alpha.page, "restored-chat").waitFor();
    await button(alpha.page, "Talk in General Voice").waitFor();
    await button(alpha.page, "Talk in Crew radio").waitFor();
    await button(alpha.page, "dispatch").waitFor();
    console.log(
      "PASS: owner merged starter General and managed Expedition, created only two missing rooms; repeat did nothing",
    );
    await button(alpha.page, "landing-zone").waitFor({ timeout: 12000 });
    await button(alpha.page, "Collapse Expedition").click();
    assert.equal(await button(alpha.page, "landing-zone").count(), 0);
    await button(alpha.page, "Expand Expedition").click();
    await button(alpha.page, "landing-zone").waitFor();
    await button(alpha.page, "Talk in Scout radio").waitFor();
    assert.equal(await button(bravo.page, "landing-zone").count(), 0);
    console.log(
      "PASS: Discord preview, private Matrix category, text and separate voice, role, native backup and conflict protection",
    );
    // Use the same two accounts as the Discord merge above. Bravo has a community
    // role but has not been manually invited to any of these categories.
    // A flurry of invite, import and role edits may exhaust the one-minute
    // authenticated snapshot budget. Record statuses only; never bypass it.
    const sidebarCooldown = new Set();
    for (const page of [alpha.page, bravo.page]) {
      page.on("response", res => {
        if (res.status() === 429 && res.request().method() === "POST" &&
            new URL(res.url()).pathname === "/_hailfreq/registration" &&
            ["info", "layoutSidebar"].includes(res.request().postDataJSON().action)) {
          sidebarCooldown.add(page);
          console.log(`PASS: ${page === alpha.page ? "owner" : "member"} sidebar cooldown observed; waiting for normal refresh`);
        }
      });
    }
    async function waitForProfile(page, target) {
      try {
        await target.waitFor({ state: "attached", timeout: 18000 });
      } catch (err) {
        if (!sidebarCooldown.has(page)) {
          console.log(`FAIL: ${page === alpha.page ? "owner" : "member"} missing profile update without cooldown`);
          throw err;
        }
        await target.waitFor({ state: "attached", timeout: 60000 });
      }
    }
    const organize = async () => {
      await alpha.page.locator("button.hf-server-settings").click();
      await button(hub(alpha.page), "Channel settings").click();
      await settings
        .getByRole("region", { name: "Category and channel order" })
        .waitFor({ timeout: 6000 });
    };
    const saveChannelChanges = async (success) => {
      await button(settings, "Preview changes").click({ timeout: 3500 });
      await button(settings, "Save changes").click({ timeout: 3500 });
      await settings
        .getByText(success, { exact: true })
        .waitFor({ timeout: 9000 });
    };
    const categoryOrder = async () =>
      alpha.page
        .locator(".hf-netname button[aria-expanded]")
        .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
    await organize();
    await button(settings, "Category General").click();
    await button(settings, "Move to top").click();
    await button(settings, "Move dispatch up").click();
    await saveChannelChanges("Channel settings saved.");
    await button(settings, "Close channel settings").click();
    assert.equal((await categoryOrder())[0], "Collapse General");
    assert.deepEqual(
      await alpha.page
        .locator(".hf-net")
        .first()
        .locator("button.hf-link")
        .evaluateAll((rows) =>
          rows.slice(0, 2).map((el) => el.getAttribute("aria-label")),
        ),
      ["dispatch", "general"],
    );
    await organize();
    await button(settings, "Category Expedition").click();
    await button(settings, "Move to top").click();
    await saveChannelChanges("Channel settings saved.");
    await button(settings, "Close channel settings").click();
    assert.equal((await categoryOrder())[0], "Collapse Expedition");
    await organize();
    const newcomer = settings.getByRole("region", {name:"New member preview"});
    await newcomer.waitFor({timeout:6000});
    const draft = newcomer.getByRole("button", {name:/^Draft [0-9]+ listings? in Expedition$/});
    await draft.click({timeout:4500});
    assert(await settings.getByLabel("List channel landing-zone",{exact:true}).isChecked());
    await button(settings,"Preview changes").click();
    await settings.getByText(/A preview role does not limit the audience/).waitFor();
    await button(settings,"Discard").click();
    assert(!(await settings.getByLabel("List channel landing-zone",{exact:true}).isChecked()));
    console.log("PASS: newcomer preview drafts a category and discards without publication");
    await settings
      .getByLabel("List channel landing-zone", { exact: true })
      .check();
    assert(
      await settings
        .getByLabel("List category Expedition", { exact: true })
        .isChecked(),
    );
    await saveChannelChanges("Channel access saved.");
    await button(settings, "Close channel settings").click();
    console.log(
      "PASS: owners reordered categories and channels directly, reviewed the changes and listed one room",
    );
    // The mission creation check left Bravo on the Operations desk.
    const back = bravo.page.locator('button[title="Lounge"]');
    if (await back.isVisible()) await back.click();
    const nav = bravo.page.getByRole("complementary", { name: "Community navigation" });
    const availableChat = button(nav, "Join both Expedition / landing-zone");
    await waitForProfile(bravo.page, availableChat);
    assert.equal(await nav.getByText("desk-1", {exact: true}).count(), 0);
    assert.equal(await button(bravo.page, "Set up General").count(), 0);
    assert.equal(await button(bravo.page, "Disconnect from channel").count(), 0);
    console.log("PASS: eligible text appears directly in the sidebar without joining, hidden siblings absent");
    const browser = bravo.page.getByRole("dialog", { name: "Browse channels" });
    await button(bravo.page, "Browse channels").click({ timeout: 10000 });
    await button(browser, "Join both Expedition / landing-zone").waitFor({
      timeout: 6000,
    });
    assert.equal(await browser.getByText("desk-1", { exact: true }).count(), 0);
    assert.equal(await button(bravo.page, "landing-zone").count(), 0);
    await button(browser, "Close").click();
    await availableChat.click();
    await bravo.page.getByLabel("Message input for landing-zone").waitFor({timeout: 12000});
    await availableChat.waitFor({state:"detached"});
    await button(bravo.page, "landing-zone").waitFor({ timeout: 12000 });
    assert.equal(await button(bravo.page, "desk-1").count(), 0);
    await button(bravo.page, "landing-zone").click();
    await button(bravo.page, "Members").click({ timeout: 8000 });
    const memberList = bravo.page.getByRole("dialog", {
      name: "Room members",
      exact: true,
    });
    await memberList.waitFor();
    assert(await railMessages(bravo.page).isDisabled());
    await organize();
    await button(settings, "Archive landing-zone").click();
    await button(settings, "Preview changes").click();
    await settings.getByText(/Archive · Expedition \/ landing-zone/).waitFor();
    await button(settings, "Save changes").click();
    await settings
      .getByText("Channel access saved.", { exact: true })
      .waitFor({ timeout: 15000 });
    await button(settings, "Close channel settings").click();
    await memberList.waitFor({ state: "detached", timeout: 12000 });
    await railMessages(bravo.page).click({ timeout: 4000 });
    await button(bravo.page, "Close messages").click({ timeout: 4000 });
    console.log(
      "PASS: remotely archived open room closes members and restores Messages",
    );
    for (const page of [alpha.page, bravo.page])
      await button(page, "landing-zone").waitFor({
        state: "detached",
        timeout: 12000,
      });
    await organize();
    await button(settings, "Restore landing-zone").click();
    await saveChannelChanges("Channel access saved.");
    assert(
      !(await settings
        .getByLabel("List channel landing-zone", { exact: true })
        .isChecked()),
    );
    await button(settings, "Close channel settings").click();
    await button(alpha.page, "landing-zone").waitFor();
    assert.equal(await button(bravo.page, "landing-zone").count(), 0);
    console.log(
      "PASS: permission-filtered Browse channels, opt-in join, archive removed access, private restore without rejoining",
    );
    // A server role can change without causing a Matrix event. Test a real
    // member in the same session, with no role-bearing request from Bravo.
    await fromSettings(alpha.page, "Permissions");
    await button(settings, "Category Flight deck").click();
    const access = settings.getByRole("region", {name:"Who can view"});
    await access.waitFor({timeout:4000});
    const advanced = settings.getByText("Advanced permissions", {exact:true});
    const subjects = settings.getByLabel("Role or member", {exact:true});
    assert.equal(await subjects.isVisible(),false);
    await advanced.click();
    const surveyor = await subjects.locator("option").filter({hasText: /^Surveyor/}).getAttribute("value");
    assert(surveyor);
    await subjects.selectOption(surveyor);
    await button(settings, "Restrict View to role").click();
    await settings.locator('.le-outcome[data-discovery="Invite-only"]').waitFor({timeout:4000});
    await access.getByText("Surveyor",{exact:true}).first().waitFor();
    await advanced.click();
    await button(access, "Add role or member").click();
    const findSubject = access.getByRole("searchbox");
    await findSubject.fill("dispat");
    await button(access, "Allow View for Dispatcher").click();
    await button(access, "Reset View for Surveyor").waitFor();
    await button(access, "Reset View for Dispatcher").waitFor();
    await button(settings, "Voice Scout radio").click();
    await access.getByText("Dispatcher", {exact:true}).waitFor();
    assert.equal(await button(access, "Add role or member").count(),0);
    await button(settings,"Category Expedition").click();
    assert.equal(await access.getByText("Dispatcher",{exact:true}).count(),0);
    assert.equal(await subjects.isVisible(),false);
    await advanced.click();
    assert.equal(await subjects.inputValue(),"@everyone");
    await button(settings,"Category Flight deck").click();
    await button(access, "Reset View for Dispatcher").click();
    await button(access, "Add role or member").click();
    await findSubject.fill("brav");
    await button(access, "Allow View for @bravo:hf.test").click();
    await button(access, "Reset View for @bravo:hf.test").click();
    await button(access, "Reset View for Surveyor").waitFor();
    console.log("PASS: multi-role access, member exceptions, synced child, room reset and preserved draft");
    await advanced.click();
    assert.equal(await subjects.inputValue(),"@everyone");
    await settings.locator('.le-outcome[data-discovery="Hidden"]').waitFor({timeout:4000});
    await saveChannelChanges("Channel settings saved.");
    await button(settings, "Close channel settings").click();
    await organize();
    await button(settings, "Category Flight deck").click();
    await settings.getByLabel("List channel Scout radio", {exact:true}).check();
    await saveChannelChanges("Channel access saved.");
    await button(settings, "Close channel settings").click();
    const scout = button(nav, "Join both Flight deck / Scout radio");
    const hidden = async () => {
      assert.equal(await nav.getByText("Flight deck", { exact: true }).count(), 0);
      assert.equal(await nav.getByText("Scout radio", { exact: true }).count(), 0);
    };
    const assign = async checked => {
      await fromSettings(alpha.page, "Role assignments");
      await button(alpha.page, "Edit roles for @bravo:hf.test").click();
      const box = alpha.page.getByRole("checkbox",{name:"Surveyor",exact:true});
      assert.equal(await box.isChecked(), !checked);
      await box.setChecked(checked);
      await button(alpha.page, "Review changes").click();
      await button(alpha.page, "Confirm changes").click();
      await alpha.page.getByText("Saved.", {exact:true}).waitFor();
      await button(alpha.page, "Close roles").click();
    };
    const policyCheck = () => bravo.page.waitForResponse(res =>
      res.status() === 200 && res.request().method() === "POST" &&
      new URL(res.url()).pathname === "/_hailfreq/registration" &&
      res.request().postDataJSON().action === "layoutSidebar", {timeout: sidebarCooldown.has(bravo.page) ? 80000 : 18000});
    await policyCheck();
    await hidden();
    await assign(true);
    await waitForProfile(bravo.page, scout);
    assert.equal(await button(nav, "Talk in Scout radio").count(), 0);
    assert.equal(await button(bravo.page, "Disconnect from channel").count(), 0);
    await assign(false);
    await scout.waitFor({state:"detached", timeout: 16000});
    await hidden();
    console.log("PASS: role grant exposed eligible room, role removal hid it without a restart, invitation or join");
    // Browse must also update in-place when the policy revision changes.
    await button(bravo.page, "Browse channels").click();
    await browser.getByText("Expedition", {exact:true}).waitFor({timeout:6000});
    assert.equal(await browser.getByText("Scout radio", {exact:true}).count(), 0);
    await assign(true);
    const joinScout = button(browser, "Join both Flight deck / Scout radio");
    await waitForProfile(bravo.page, joinScout);
    const voiceUpdates = new Set();
    const requestedRooms = new Set();
    const onRequest = req => {
      if (req.method() !== "POST" || new URL(req.url()).pathname !== "/_hailfreq/registration") return;
      const body = req.postDataJSON();
      if (body.action === "layoutRequest") requestedRooms.add(body.roomId);
    };
    let sends = 0;
    const onSetup = response => {
      const match = new URL(response.url()).pathname.match(/\/rooms\/([^/]+)\/send\/m\.room\.encrypted\//);
      if (match && response.status() === 200 && response.request().method() === "PUT") {
        voiceUpdates.add(decodeURIComponent(match[1]));
        sends++;
      }
    };
    alpha.page.on("response", onSetup);
    bravo.page.on("request", onRequest);
    await joinScout.click({timeout:16000});
    await browser.getByText(/Joined Scout radio/).waitFor({timeout:12000});
    await button(browser, "Close").click();
    console.log("PASS: open browser refreshed on role grant and completed explicit join");
    await button(nav, "Talk in Scout radio").waitFor({timeout: 12000});
    assert.equal(await button(bravo.page, "Disconnect from channel").count(), 0);
    for (let i = 0; i < 120 && voiceUpdates.size < 2; i++) await delay(100);
    alpha.page.off("response", onSetup);
    bravo.page.off("request", onRequest);
    console.log(`New join: ${sends} owner encrypted sends across ${voiceUpdates.size} rooms`);
    assert.equal(voiceUpdates.size, 2, "parent and independent call each need fresh encrypted setup");
    assert(requestedRooms.size === 2 && [...requestedRooms].every(id => voiceUpdates.has(id)),
      "encrypted sends must match the exact requested parent and child");
    assert.equal(sends, 2, "one setup per joined call");
    console.log("PASS: owner automatically sent encrypted setup to the selected parent and child without connecting voice");
    await assign(false);
    await button(nav, "Talk in Scout radio").waitFor({state:"detached", timeout: 12000});
    await button(nav, "Collapse Flight deck").waitFor({state:"detached", timeout:12000});
    await hidden();
    console.log("PASS: explicit join did not connect audio; revoking the role evicted a joined member and hid the net");
    // Wait for both clients' layout watchers to observe the latest revocation.
    await fromSettings(alpha.page, "Community setup");
    const setup = alpha.page.getByRole("dialog", { name: "Community setup", exact: true });
    await setup.getByText(/Existing roles detected/).waitFor({ timeout: 6000 });
    await setup.getByLabel("Starter template").selectOption({ label: "Work" });
    await setup.getByLabel("Community name").fill("Studio network");
    await setup.getByLabel("Welcome message").fill("Welcome to the workshop");
    await button(setup, "Review setup").click();
    await button(setup, "Back").click();
    assert.equal(await setup.getByLabel("Community name").inputValue(), "Studio network");
    await button(setup, "Review setup").click();
    await button(setup, "Save community").click();
    await setup.waitFor({ state: "detached", timeout: 6000 });
    for (const page of [alpha.page, bravo.page]) {
      const rooms = page.locator(".hf-rooms");
      await waitForProfile(page, rooms.getByText("Welcome to the workshop", { exact: true }));
      assert.equal(await button(rooms, "My hangar").count(), 0);
      assert.equal(await button(rooms, "Fleet organizations").count(), 0);
      await button(rooms, "Operations calendar").waitFor();
    }
    console.log("PASS: reviewed nongaming template keeps existing roles, updates both clients without a restart");
    await fromSettings(alpha.page, "Theme Studio");
    const studio = alpha.page.getByRole("dialog", { name: "Theme Studio", exact: true });
    await button(studio, "Ember").click();
    await studio.getByLabel("Theme name", { exact: true }).fill("Workshop Ember");
    await button(studio, "Review publish").click();
    await button(studio, "Publish to community").click();
    await studio.getByText(/Published to the community/).waitFor({ timeout: 6000 });
    await studio.getByLabel("Theme name", { exact: true }).fill("Workshop Ember II");
    await button(studio, "Review publish").click();
    await button(studio, "Publish to community").click();
    await studio.getByText(/Published to the community/).waitFor({ timeout: 6000 });
    await button(studio, "Close").click();
    await button(bravo.page, "Personal settings").click();
    const personal = bravo.page.getByRole("dialog", { name: "Personal settings" });
    const themeChoice = personal.getByLabel("Theme", { exact: true });
    await waitForProfile(bravo.page, themeChoice.locator('option[value="community"]').filter({ hasText: "Workshop Ember II" }));
    assert.notEqual(await themeChoice.inputValue(), "community");
    await themeChoice.selectOption("community");
    const workspace = bravo.page.locator('.hf-shell[data-skin="custom"]');
    await workspace.waitFor();
    assert.equal(await workspace.evaluate(el => getComputedStyle(el).getPropertyValue("--hf-accent").trim().toLowerCase()), "#ff756c");
    await button(personal, "Open Theme Studio").click();
    const localStudio = bravo.page.getByRole("dialog", { name: "Theme Studio" });
    await localStudio.waitFor();
    assert.equal(await button(localStudio, "Review publish").count(), 0);
    await button(localStudio, "Harbor").click();
    await button(localStudio, "Apply for me").click();
    assert.equal(await themeChoice.inputValue(), "custom");
    await themeChoice.selectOption("default");
    await button(personal, "Close settings").click();
    console.log("PASS: community publication, member opt-in and private theme application with Dark reset");
    await fromSettings(alpha.page, "Community roles");
    for (const [title, kind] of [["Apprentice", "membership"], ["Regular", "membership"], ["Logistics", "supplementary"], ["Film buff", "vanity"]]) {
      await button(directory, "Create role").click();
      await directory.getByLabel("Role name", { exact: true }).fill(title);
      await directory.getByLabel("Role type", { exact: true }).selectOption(kind);
      if (kind === "vanity") await directory.getByLabel("Let members choose this role").check();
      await button(directory, "Review role").click();
      await button(directory, "Save role").click();
      await directory.getByText("Saved.", { exact: true }).waitFor();
    }
    await button(directory, "Members").click();
    await editDelta.click();
    const level = directory.getByLabel("Membership level", { exact: true });
    await level.selectOption({ label: "Regular" });
    await directory.getByLabel("Logistics", { exact: true }).check();
    await directory.getByText("No change to View permissions.").waitFor();
    await button(directory, "Review changes").click();
    await button(directory, "Confirm changes").click();
    await editDelta.click();
    await level.selectOption({ label: "Apprentice" });
    assert(await directory.getByLabel("Logistics", { exact: true }).isChecked());
    await button(directory, "Review changes").click();
    await button(directory, "Confirm changes").click();
    await editDelta.waitFor();
    await button(directory, "Close roles").click();
    await fromSettings(bravo.page, "My roles");
    const choices = bravo.page.getByRole("dialog", { name: "Community roles" });
    await choices.getByLabel("Film buff", { exact: true }).check();
    assert.equal(await choices.getByLabel("Logistics", { exact: true }).count(), 0);
    await button(choices, "Review changes").click();
    await button(choices, "Confirm changes").click();
    await choices.getByText("Saved.", { exact: true }).waitFor();
    await button(choices, "Close roles").click();
    console.log("PASS: typed roles, preview, membership replacement keeping Logistics and safe self-service");
    // Make a normal independent room through the owner's Create form. No repair
    // screen, invitation, voice connection or microphone action is involved.
    const beforeVoice = a.counts.encrypted;
    await fromSettings(alpha.page, "Channel settings");
    await button(settings, "Create").click();
    await settings.getByLabel("Type", { exact: true }).selectOption("voice");
    await settings.getByLabel("Category", { exact: true }).selectOption({ label: "Expedition" });
    await settings.getByLabel("New room name", { exact: true }).fill("Workshop voice");
    await button(settings, "Review creation").click();
    await button(settings, "Confirm").click();
    await settings.getByText("Private room created. Encrypted voice ready.", { exact: true })
      .waitFor({ timeout: 16000 });
    assert.equal(a.counts.encrypted - beforeVoice, 1);
    await button(settings, "Close channel settings").click();
    await button(alpha.page, "Talk in Workshop voice").waitFor({ timeout: 10000 });
    assert.equal(await button(alpha.page, "Disconnect from channel").count(), 0);
    console.log("PASS: manual voice creation confirms one encrypted key before success, no repair or automatic connection");
    assert(before.id !== other.id);
    assert(
      await bravo.page.evaluate(
        async (serverId) =>
          (await window.hailfreq.invoke("tokens:load", { serverId })) === null,
        before.id,
      ),
    );
    await alpha.page
      .locator(".hf-context")
      .getByRole("button", { name: "Operations", exact: true })
      .click();
    await button(alpha.page, "Hide details").click();
    const ended = once(alpha.child, "exit");
    alpha.child.kill();
    await ended;
    // More than initialSyncLimit. The recipient's previous read marker will
    // not be in the initial page when the same device restarts.
    console.log("DM: building an offline backlog");
    await railMessages(bravo.page).click();
    await button(bravo.page, "Open @alpha:hf.test").click();
    const count = b.counts.encrypted;
    for (let n = 0; n < 12; n++) {
      const body = `offline text ${n}`;
      await bravo.page
        .getByLabel("Private message", { exact: true })
        .fill(body);
      await button(bravo.page, "Send").click();
      await bravo.page
        .locator(".dm-log")
        .getByText(body, { exact: true })
        .waitFor();
    }
    assert.equal(b.counts.encrypted, count + 12);
    a.restart();
    const reopened = await launch("alpha", true);
    assert.notEqual(reopened.child.pid, alpha.child.pid);
    const after = await snapshot(reopened, a);
    assert.deepEqual(after, before);
    assert.equal(
      await reopened.page.locator(".hf-rooms").evaluate((el) => el.offsetWidth),
      330,
    );
    await button(reopened.page, "Show details").click();
    assert.equal(
      await reopened.page
        .locator(".hf-context")
        .getByRole("button", { name: "Operations", exact: true })
        .getAttribute("aria-expanded"),
      "false",
    );
    console.log(
      "PASS: pane width, visibility and operation fold survived restart",
    );
    await railMessages(reopened.page).click({ timeout: 7000 });
    await button(reopened.page, "Open @bravo:hf.test").click({ timeout: 7000 });
    await reopened.page
      .getByText("offline text 11", { exact: true })
      .waitFor({ timeout: 10000 });
    await reopened.page
      .getByText("offline text 0", { exact: true })
      .waitFor({ timeout: 10000 });
    console.log("PASS: private backlog across initial sync boundary");
    await reopened.page
      .getByText("return check 42", { exact: true })
      .waitFor({ timeout: 10000 });
    console.log("PASS: private history after encrypted restart");
    assert(
      a.counts.whoami &&
        !a.counts.attempts &&
        !a.counts.signed &&
        !a.counts.backup &&
        !a.counts.secret,
    );
    assert(bravo.child.exitCode === null && bravo.child.signalCode === null);
    console.log(
      "alpha: restart login attempts=0, fresh whoami and sync succeeded",
    );
    console.log(
      "alpha: cold restart, same device and fingerprint, whoami and sync without login passed",
    );
  } catch (err) {
    const line = err.stack?.match(/login\.mjs:(\d+):/)?.[1];
    console.log(`FAIL: exercise line=${line}`);
    console.log("alpha: request counts", a.counts);
    console.log("bravo: request counts", b.counts);
    throw Error();
  } finally {
    for (const { server } of [a, b]) {
      server.close();
      server.closeAllConnections();
    }
  }
}
