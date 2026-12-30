// Only in a disposable npm ci install. The pinned builder has no custom
// AppRun option and its default launcher can silently disable sandboxing.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
assert.equal(process.platform, 'linux');
assert.equal(process.env.CI, 'true', 'Use only with a clean, disposable CI install');
const launcher = fs.readFileSync(path.join(__dirname, 'AppRun'), 'utf8');
assert(!launcher.includes('--no-sandbox'));
const edits = [
  ['appImageUtil', '4d3b63afc9939ace718e0b3537e2b1508c15fde7fd030206cbe207bcb6a8f030',
    'const appRunContent = generateAppRunScript(finalConfig);', `const appRunContent = ${JSON.stringify(launcher)};`],
  ['AppImageTarget', 'e681ec08f713e76e84c8001a2e3ba8cb8c5d67ea72fe2a66b6eb32be79446fea',
    '["--no-sandbox"]', '[]'],
];
const checked = edits.map(([name, hash, before, after]) => {
  const file = require.resolve(`app-builder-lib/out/targets/appimage/${name}.js`);
  const content = fs.readFileSync(file, 'utf8');
  assert.equal(createHash('sha256').update(content).digest('hex'), hash, `Review newer builder template ${name}`);
  assert.equal(content.split(before).length, 2);
  return [file, content.replace(before, () => after)];
});
for (const [file, body] of checked) fs.writeFileSync(file, body);
