// Run from a full source checkout with node --test client/scripts/release-policy.test.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const yaml = require('js-yaml');
const pkg = require('../package.json');
const workflows = name => yaml.load(fs.readFileSync(join(__dirname, '../../.github/workflows', `${name}.yml`), 'utf8'));
const desktop = workflows('release-client');
const auth = workflows('publish-livekit-auth');
const compose = workflows('attach-compose-to-release');

test('desktop tags and workflow-only commits cannot trigger the server publisher', () => {
  assert.deepEqual(auth.on.push.tags, ['kit-v*']);
  assert.deepEqual(auth.on.push.paths, ['server/livekit-auth/**']);
  assert.deepEqual(desktop.on.push.tags, ['v*']);
});

test('only a published kit can attach Compose', () => {
  assert.deepEqual(compose.on.release.types, ['published']);
  assert.equal(compose.jobs['attach-compose'].if, "startsWith(github.event.release.tag_name, 'kit-v')");
});

test('manual runs never publish, even from a tag; upload is draft-only and non-destructive', () => {
  const job = desktop.jobs.publish;
  assert.equal(job.if, "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')");
  const command = job.steps.map(s => s.run).join('\n');
  for (const flag of ['--verify-tag','--draft','--prerelease','--latest=false','SHA256SUMS.txt']) assert.ok(command.includes(flag));
  assert.doesNotMatch(command, /--clobber/);
  for (const target of ['linux','windows']) assert.match(pkg.scripts[`dist:${target}`], /--publish never/);
  assert.match(pkg.scripts['dist:windows'], /windows-version\.cjs/);
});

test('version must match tag; numbered previews are never stable; manual runs stay build-only', () => {
  const { plan } = require('./release-plan.cjs');
  for (const v of ['1.2.3-alpha.2','1.2.3-beta.3','1.2.3-rc.1']) assert.equal(plan('push',`refs/tags/v${v}`,v), 'preview');
  assert.equal(plan('push','refs/tags/v1.2.3','1.2.3'), 'stable');
  for (const name of ['refs/heads/master','refs/tags/v1.2.3']) assert.equal(plan('workflow_dispatch',name,'1.2.3'), 'build');
  for (const name of ['refs/tags/kit-v1.2.3','refs/tags/v1.2.30','refs/heads/v1.2.3','refs/tags/v1.2.3-alpha.2'])
    assert.throws(() => plan('push',name,'1.2.3'));
  for (const v of ['1.2.3-preview','latest','v1.2.3','1.2.3\n','1.2.3-rc.01','1.2.65536','0.1.2+foo'])
    assert.throws(() => plan('push',`refs/tags/v${v}`,v));
  assert.throws(() => plan('release','refs/tags/v1.2.3','1.2.3'));
});
test('the portable stamping replaces stale metadata and rejects a renamed wrong product', async t => {
  const { NtExecutable, NtExecutableResource, Resource } = require('resedit');
  const { verify } = require('./windows-version.cjs');
  const dir = fs.mkdtempSync(join(require('node:os').tmpdir(), 'metadata-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'Hailfreq.exe');
  const fixture = name => {
    const pe = NtExecutable.createEmpty(false);
    const rc = NtExecutableResource.from(pe);
    const info = Resource.VersionInfo.createEmpty();
    info.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: name, FileVersion: '0.0.0', ProductVersion: '0.0.0.0' });
    info.outputToResourceEntries(rc.entries);
    rc.outputResource(pe);
    fs.writeFileSync(file, Buffer.from(pe.generate()));
  };
  fixture('Hailfreq');
  assert.throws(() => verify(file), /Wrong Windows file version/);
  const { stampPortable } = require('./windows-version.cjs');
  stampPortable(file);
  verify(file);
  fixture('Different');
  assert.throws(() => stampPortable(file));
});

test('the native Linux job uses the reviewed launcher instead of an automatic sandbox opt-out', () => {
  const steps = desktop.jobs.build.steps;
  const index = steps.findIndex(s => s.run?.includes('prepare-appimage.cjs'));
  assert(index > 0 && index < steps.findIndex(s => s.run?.includes('matrix.dist_script')));
  assert.equal(steps[index].if, "matrix.target == 'linux'");
  assert.doesNotMatch(fs.readFileSync(join(__dirname, 'AppRun'), 'utf8'), /--no-sandbox/);
});
