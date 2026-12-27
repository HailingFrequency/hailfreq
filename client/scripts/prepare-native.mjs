// npm ci --ignore-scripts; explicitly prepare only the helpers used on this target.
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const modules = fileURLToPath(new URL("../node_modules/", import.meta.url));
const target = process.argv[2] || process.platform;
assert(
  ["linux", "win32"].includes(target) && process.arch === "x64",
  "Expected Linux or Windows x64",
);
const base = join(modules, "active-win");
assert.equal(
  JSON.parse(await readFile(join(base, "package.json"), "utf8")).version,
  "8.2.0",
);
const digest = (data) => createHash("sha256").update(data).digest("hex");
if (target === "linux") {
  await chmod(
    join(modules, "node-global-key-listener/bin/X11KeyServer"),
    0o755,
  );
} else {
  const platform = "napi-6-win32-unknown-x64";
  const from = process.env.HAILFREQ_ACTIVE_WIN_ARCHIVE;
  const archive = from
    ? await readFile(from)
    : await (async () => {
        const response = await fetch(
          `https://github.com/sindresorhus/active-win/releases/download/v8.2.0/${platform}.tar.gz`,
          { credentials: "omit", signal: AbortSignal.timeout(45000) },
        );
        assert(
          response.ok &&
            Number(response.headers.get("content-length")) < 8388608,
          "Could not get pinned Windows binding",
        );
        return Buffer.from(await response.arrayBuffer());
      })();
  // This one pinned archive has one regular file. Never trust an archive pathname.
  assert.equal(
    digest(archive),
    "78f430cb449d2646dfe5488369284659d07fc65443d4b5570ca2e8277e047e4d",
  );
  const tar = gunzipSync(archive, { maxOutputLength: 16777216 });
  const size = parseInt(tar.toString("ascii", 124, 136), 8);
  const binding = tar.subarray(512, 512 + size);
  assert.equal(
    digest(binding),
    "034d3fbca65c6d7c001f9f450bc215fd6d1afa3d9e385a04594eaff7602d6ce6",
  );
  const dir = join(base, "lib/binding", platform);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "node-active-win.node"), binding);
}
console.log(`Prepared ${target} x64 helpers`);
