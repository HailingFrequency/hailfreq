// Keep mandatory checks in the two jobs already protected on master.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const workflow = name => yaml.load(fs.readFileSync(
  path.resolve(__dirname, `../../.github/workflows/${name}.yml`), 'utf8'));

test('the protected jobs run the security gates without bypasses', () => {
  const ci = workflow('ci');
  assert.deepEqual(ci.on.pull_request, { branches: ['master'] });
  for (const [name, command] of Object.entries({
    lint: 'bash scripts/security/scan.sh fast',
    test: 'bash scripts/security/regressions.sh',
  })) {
    const job = ci.jobs[name];
    const step = job.steps.find(s => s.run === command);
    assert.ok(step, `missing ${command} from ${name}`);
    for (const entry of [job, step]) {
      assert.equal(entry.if, undefined);
      assert.equal(entry['continue-on-error'], undefined);
    }
  }
});

test('deep checks run independently on a schedule or by hand, never with write permissions', () => {
  const audit = workflow('security');
  assert.deepEqual(Object.keys(audit.on).sort(), ['schedule', 'workflow_dispatch']);
  assert.ok(audit.on.schedule[0].cron);
  const checks = audit.jobs.scan;
  assert.equal(checks.strategy['fail-fast'], false);
  assert.deepEqual(checks.strategy.matrix.tool.sort(),
    ['checkov', 'osv', 'scorecard', 'semgrep', 'trivy', 'trivy-image']);
  assert.equal(checks.steps.at(-1).run, 'bash scripts/security/scan.sh "$TOOL"');
  for (const wf of [audit, workflow('ci')]) {
    assert.deepEqual(wf.permissions, {});
    for (const job of Object.values(wf.jobs)) {
      assert.deepEqual(job.permissions, { contents: 'read' });
      assert.equal(job['continue-on-error'], undefined);
      for (const step of job.steps) {
        assert.equal(step['continue-on-error'], undefined);
        if (step.uses) assert.match(step.uses, /@[a-f0-9]{40}$/);
        if (step.uses?.startsWith('actions/checkout@')) assert.equal(step.with['persist-credentials'], false);
      }
    }
  }
});
