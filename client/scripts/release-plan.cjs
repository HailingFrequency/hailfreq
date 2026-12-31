const assert = require('node:assert/strict');
const fs = require('node:fs');
const { numbers } = require('./windows-version.cjs');

function plan(event, ref, version) {
  numbers(version);
  if (event === 'workflow_dispatch') return 'build';
  assert.equal(event, 'push', 'Unexpected release event');
  assert.equal(ref, `refs/tags/v${version}`, 'Desktop tag must match client/package.json');
  return version.includes('-') ? 'preview' : 'stable';
}

if (require.main === module) {
  const { version } = require('../package.json');
  const lock = require('../package-lock.json');
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].version, version);
  const channel = plan(process.env.GITHUB_EVENT_NAME, process.env.GITHUB_REF, version);
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nchannel=${channel}\n`);
  console.log(`Hailfreq ${version}: ${channel}`);
}
module.exports = { plan };
