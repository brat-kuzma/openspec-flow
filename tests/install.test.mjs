import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const source = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const installer = path.join(source, 'tools/flow-install.mjs');
const personal = '.qwen/skills/openspec-flow-install/SKILL.md';

function project(t) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flow onboarding ')));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const cwd = path.join(parent, 'target app');
  const home = path.join(parent, 'home');
  for (const dir of [cwd, home]) fs.mkdirSync(dir);
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config') };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial', '--allow-empty');
  const run = (args, failure = false) => {
    const result = spawnSync(process.execPath, [installer, ...args], { cwd, env, encoding: 'utf8' });
    if (result.error) throw result.error;
    assert.equal(result.status, failure ? 1 : 0, result.stderr + result.stdout);
    return failure ? result.stderr : JSON.parse(result.stdout);
  };
  const file = name => path.join(cwd, name);
  const put = (name, value) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), value);
  };
  return { cwd, home, run, git, file, put };
}

test('one-time registration touches only the personal skill and preserves a customized copy', t => {
  const { home, run, git } = project(t);
  const name = path.join(home, personal);
  assert.equal(run(['register']).changed, true);
  const text = fs.readFileSync(name, 'utf8');
  assert.ok(text.includes(JSON.stringify(source)));
  assert.match(text, /^name: openspec-flow-install$/m);
  assert.equal(run(['register']).changed, false);
  fs.appendFileSync(name, 'custom');
  run(['register'], true);
  assert.equal(fs.readFileSync(name, 'utf8'), text + 'custom');
  assert.equal(git('status', '--porcelain'), '');
});

test('plan is read-only, apply copies runtime only, preserves project settings and is repeatable', t => {
  const { cwd, run, git, file, put } = project(t);
  const settings = ['openspec/config.yaml', 'openspec/testing.json', 'openspec/changes/active/design.md',
    'AGENTS.md', 'QWEN.md', '.gitignore', '.qwen/agents/team.md'];
  for (const name of settings) put(name, 'original');
  const status = git('status', '--porcelain', '-uall');
  const plan = run(['plan']);
  assert.deepEqual(plan.conflicts, []);
  assert.equal(plan.components.length, 8);
  assert.equal(plan.total, plan.add);
  assert.equal(git('status', '--porcelain', '-uall'), status);
  assert.equal(run(['apply', plan.version]).added, plan.total);
  for (const name of settings) assert.equal(fs.readFileSync(file(name), 'utf8'), 'original');
  for (const name of ['tools', 'docs', 'tests', 'openspec/extensions', '.agents/skills/openspec-flow-install',
    'openspec/changes/plan-and-verify-delivery']) assert.ok(!fs.existsSync(file(name)));
  for (const item of plan.components) {
    const origin = path.join(source, item.name);
    const files = fs.statSync(origin).isDirectory()
      ? fs.readdirSync(origin, { recursive: true }).filter(f => fs.statSync(path.join(origin, f)).isFile())
      : [''];
    for (const f of files) {
      assert.deepEqual(fs.readFileSync(path.join(file(item.name), f)), fs.readFileSync(path.join(origin, f)));
    }
  }
  for (const args of [['check-diagram-skill'], ['check-ui-skills', 'basic']]) {
    execFileSync(process.execPath, ['openspec/workflow/flow.mjs', ...args], { cwd });
  }
  const again = run(['plan']);
  assert.equal(again.add, 0);
  assert.equal(run(['apply', again.version]).added, 0);
});

test('stale plan and conflicts block the entire transfer, including when a Qwen override exists', t => {
  const { run, file, put } = project(t);
  const plan = run(['plan']);
  const agent = '.qwen/agents/openspec-architect.md';
  put(agent, fs.readFileSync(path.join(source, agent)));
  assert.match(run(['apply', plan.version], true), /План изменился/);
  put(agent, 'custom');
  put('.qwen/skills/impeccable/SKILL.md', 'alternate');
  put('.agents/skills/diagram-design/scripts/legacy.py', 'old');
  const conflicts = run(['plan']);
  assert.deepEqual(conflicts.conflicts.sort(), [agent, '.qwen/skills/impeccable',
    '.agents/skills/diagram-design/scripts/legacy.py'].sort());
  assert.match(run(['apply', conflicts.version], true), /Конфликт/);
  assert.equal(fs.readFileSync(file(agent), 'utf8'), 'custom');
  assert.ok(!fs.existsSync(file('openspec')));
});

test('refuses to follow a redirected destination', t => {
  const { home, file, run } = project(t);
  fs.symlinkSync(home, file('.agents'), 'junction');
  assert.match(run(['plan'], true), /Ссылка/);
  assert.ok(!fs.existsSync(path.join(home, 'skills')));
});
