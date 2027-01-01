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

test('only explicit master dispatch can promote the tested server pair', () => {
  assert.deepEqual(Object.keys(auth.on).sort(), ['pull_request', 'push', 'schedule', 'workflow_dispatch']);
  assert.deepEqual(auth.on.push.branches, ['master']);
  assert.equal(auth.on.push.tags, undefined);
  assert.equal(auth.on.workflow_dispatch.inputs.publish.default, false);
  assert.deepEqual(desktop.on.push.tags, ['v*']);
  assert.deepEqual(auth.permissions, {});
  const {verify, promote, draft} = auth.jobs;
  assert.deepEqual(verify.permissions, {contents:'read'});
  assert.deepEqual(promote.permissions, {contents:'read', actions:'read', packages:'write'});
  assert.deepEqual(draft.permissions, {contents:'write'});
  assert.deepEqual(promote.needs, ['verify', 'availability']);
  const availability = auth.jobs.availability;
  assert.equal(availability.needs, 'verify');
  assert.equal(availability.if, promote.if);
  assert.deepEqual(availability.permissions, {contents:'write'});
  assert.equal(availability.steps.length, 1);
  assert.equal(availability.steps[0].uses, undefined);
  assert.deepEqual(draft.steps[0], availability.steps[0]);
  assert.match(availability.steps[0].run, /gh api --paginate .*releases/);
  assert.doesNotMatch(availability.steps[0].run, /checkout|gh release create|--method|--field/);
  assert.equal(draft.needs, 'promote');
  assert.equal(promote.environment, 'server-release');
  assert.equal(promote.if, "github.event_name == 'workflow_dispatch' && inputs.publish && github.ref == 'refs/heads/master' && github.repository == 'HailingFrequency/hailfreq'");
  for (const job of Object.values(auth.jobs)) {
    assert.equal(job['continue-on-error'], undefined);
    for (const s of job.steps) {
      assert.equal(s['continue-on-error'], undefined);
      if (s.uses) assert.match(s.uses, /@[a-f0-9]{40}$/);
      if (s.uses?.startsWith('actions/checkout@')) assert.equal(s.with['persist-credentials'], false);
    }
  }
  assert.doesNotMatch(JSON.stringify(verify), /secrets\.|login-action|docker push/);
  const steps = job => job.steps.map(s => s.run || s.uses).join('\n');
  assert.match(steps(verify), /pipeline.py build[^]*pipeline.py verify[^]*actions\/upload-artifact/);
  assert.match(steps(promote), /sha256sum --strict -c[^]*docker\/login-action[^]*pipeline.py promote/);
  assert.doesNotMatch(steps(promote), /docker build|pipeline.py build|--clobber/);
  assert.match(steps(promote), /RELEASE_ENABLED[^]*ci\.yml[^]*docker\/login-action/);
  assert.match(steps(draft), /gh release view/);
  assert.match(steps(draft), /gh release create[^]*--draft[^]*--latest=false/);
});

test('server tag preflight rejects only the exact ref across pages and propagates API failures', () => {
  const { spawnSync } = require('node:child_process');
  const run = auth.jobs.promote.steps.find(s => s.run?.includes('/git/matching-refs/tags/')).run;
  const check = run.replace(/\\\n\s*/g, ' ').split('\n').find(line => line.includes('/git/matching-refs/tags/'));
  assert.match(run, /^set -euo pipefail\n/);
  // Run only the workflow's tag check. Supply REST pages on stdin instead of calling GitHub.
  const script = `set -euo pipefail
    gh() {
      [[ $* == "api --paginate $repo/git/matching-refs/tags/server-v$VERSION" ]] || return 2
      cat
      return "$API_STATUS"
    }
    ${check}`;
  const preflight = (pages, apiStatus = 0) => {
    const result = spawnSync('bash', ['--noprofile', '--norc', '-c', script], {
      env: { PATH: process.env.PATH, repo: 'repos/example/test', VERSION: '1.2.3', API_STATUS: String(apiStatus) },
      input: pages.map(page => JSON.stringify(page)).join('\n'), encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.stderr, '');
    return result.status;
  };
  const rc = { ref: 'refs/tags/server-v1.2.3-rc.1' };
  const longer = { ref: 'refs/tags/server-v1.2.30' };
  const exact = { ref: 'refs/tags/server-v1.2.3' };
  assert.equal(preflight([[rc]]), 0, 'a release candidate must not block the stable tag');
  assert.equal(preflight([[longer]]), 0, 'a longer patch number must not block the stable tag');
  assert.equal(preflight([[rc], [longer]]), 0);
  assert.equal(preflight([[]]), 0);
  assert.equal(preflight([[exact]]), 1);
  assert.equal(preflight([[exact], [longer]]), 1);
  assert.equal(preflight([[rc], [exact, longer]]), 1);
  assert.equal(preflight([]), 1, 'no API response is not an empty page');
  assert.equal(preflight([[rc]], 42), 42, 'a failed next page must stop promotion');
});

test('server draft preflight denies exact draft and published collisions and invalid pages', () => {
  const { spawnSync } = require('node:child_process');
  const check = auth.jobs.availability.steps[0].run;
  const pages = input => spawnSync('bash', ['--noprofile', '--norc', '-c',
    `gh() { [[ $* == "api --paginate repos/example/test/releases" ]] || return 2; cat; }\n${check}`], {
    env: { PATH: process.env.PATH, GITHUB_REPOSITORY: 'example/test', VERSION: '1.2.3' },
    input: input.map(page => JSON.stringify(page)).join('\n'), encoding: 'utf8',
  }).status;
  const rc = {tag_name: 'server-v1.2.3-rc.1', draft: true};
  assert.equal(pages([[], [rc]]), 0);
  for (const draft of [false, true]) {
    assert.equal(pages([[rc], [{tag_name: 'server-v1.2.3', draft}]]), 1);
  }
  assert.equal(pages([]), 1);
  assert.equal(pages([[{}]]), 1);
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
