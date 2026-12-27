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
  await page.getByRole("button", { name: "Log out", exact: true }).waitFor();
  await page
    .locator("header")
    .getByText(user, { exact: true })
    .first()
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
        .fill("declined");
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
    await page.getByRole("button", { name: "Skip setup", exact: true }).click();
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

export async function exercise(alpha, bravo, launch) {
  const a = await front();
  const b = await front();
  try {
    const before = await first(alpha, a, true);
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
    await button(bravo.page, "Community invitations").click();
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
    await button(alpha.page, "Community roles").click({ timeout: 6000 });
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
    await button(alpha.page, "Edit roles for @bravo:hf.test").click();
    await alpha.page.getByLabel("Dispatcher", { exact: true }).check();
    await button(alpha.page, "Review changes").click();
    await button(alpha.page, "Confirm changes").click();
    await alpha.page.getByText("Saved.", { exact: true }).waitFor();
    await button(bravo.page, "Community roles").click();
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
    await button(alpha.page, "Server members").click();
    const roster = alpha.page.getByRole("dialog", { name: "Server members" });
    await roster
      .getByRole("listitem")
      .filter({ hasText: "@bravo:hf.test" })
      .getByText("Dispatcher", { exact: true })
      .waitFor();
    await button(alpha.page, "Close members").click();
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
    await button(alpha.page, "Import from Discord").click({ timeout: 9000 });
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
      "PASS: owner sidebar opens focused template field directly, not shown to non-owner",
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
    const tally = (r) => {
      if (
        r.request().method() !== "POST" ||
        !new URL(r.url()).pathname.endsWith("/createRoom")
      )
        return;
      if (r.status() === 200) made++;
      if (r.status() === 429) limited++;
    };
    alpha.page.on("response", tally);
    await button(settings, "Import as new rooms").click();
    await settings
      .getByText("Layout imported.", { exact: true })
      .waitFor({ timeout: 30000 });
    alpha.page.off("response", tally);
    assert.equal(made, 12);
    assert(limited > 0, "Expected a real Synapse createRoom throttle");
    console.log(
      `PASS: imported ${made} rooms after ${limited} actual createRoom rate limits`,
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
    await button(settings, "Discard preview").click();
    await button(settings, "Close channel settings").click();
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
    assert(before.id !== other.id);
    assert(
      await bravo.page.evaluate(
        async (serverId) =>
          (await window.hailfreq.invoke("tokens:load", { serverId })) === null,
        before.id,
      ),
    );
    const ended = once(alpha.child, "exit");
    alpha.child.kill();
    await ended;
    a.restart();
    const reopened = await launch("alpha", true);
    assert.notEqual(reopened.child.pid, alpha.child.pid);
    const after = await snapshot(reopened, a);
    assert.deepEqual(after, before);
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
