import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../openspec/workflow/flow.mjs', import.meta.url));
const schema = fileURLToPath(new URL('../openspec/schemas/visual-review/', import.meta.url));
const diagramSkill = fileURLToPath(new URL('../.agents/skills/diagram-design/', import.meta.url));
const change = 'sample';
const decisionTask = '1.2 Obtain developer decision <!-- openspec-flow:architecture-decision -->';
const checks = [{ kind: 'unit', passed: true, evidence: 'node --test: 1 passed' }];
const small = {
  complexity: 'Small',
  diagrams: [],
  tests: ['unit'],
  qaPlan: false,
  qaRecheck: false,
  deploy: false,
  qaRun: false,
};
const finding = {
  location: 'src.txt:1',
  principle: 'Keep domain dependencies inward',
  impact: 'Adapter details now affect the domain',
  recommendation: 'Review the design again',
};

function setup(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-flow-'));
  t.after(() => fs.rmSync(cwd, { force: true, recursive: true }));
  const changeDir = path.join(cwd, 'openspec', 'changes', change);
  fs.mkdirSync(changeDir, { recursive: true });
  fs.cpSync(schema, path.join(cwd, 'openspec/schemas/visual-review'), { recursive: true });
  fs.cpSync(diagramSkill, path.join(cwd, '.agents/skills/diagram-design'), { recursive: true });
  const put = (name, value) => {
    const file = path.join(changeDir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  };
  const get = name => fs.readFileSync(path.join(changeDir, name), 'utf8');
  const remove = name => fs.unlinkSync(path.join(changeDir, name));
  const source = value => fs.writeFileSync(path.join(cwd, 'src.txt'), value);
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
  git('init', '-q');
  git('config', 'user.name', 'Flow Test');
  git('config', 'user.email', 'flow@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  source('Base\n');
  git('add', 'src.txt', 'openspec/schemas', '.agents/skills');
  git('commit', '-qm', 'Base');
  put('.openspec.yaml', 'schema: visual-review\n');
  const call = (action, token, input) => spawnSync(process.execPath, [
    cli, change, action, ...(token ? [token] : []),
  ], { cwd, encoding: 'utf8', input: input === undefined ? undefined : JSON.stringify(input) });
  const run = (action, token, input) => {
    const result = call(action, token, input);
    assert.equal(result.status, 0, result.stderr);
    return action === 'code-snapshot' ? result.stdout.trim() : JSON.parse(result.stdout || '{}');
  };
  const reject = (action, token, input, pattern) => {
    const result = call(action, token, input);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, pattern);
  };
  const status = () => run('status');
  const planning = ({ spec = true } = {}) => {
    put('proposal.md', '## Why\n\nDescribe greeting.\n\n## What Changes\n\n- Add a greeting.\n');
    put('design.md', 'Design\n');
    put('tasks.md', '## 1. Work\n\n- [ ] 1.1 Implement and verify\n- [ ] ' + decisionTask + '\n');
    if (spec) {
      put('specs/greeting/spec.md', '## ADDED Requirements\n\n### Requirement: Greeting\nThe application SHALL return a greeting.\n\n#### Scenario: Request greeting\n- **WHEN** a caller requests a greeting\n- **THEN** the application returns a greeting\n');
    }
  };
  const presentVisual = () => {
    const { visualSource } = run('visual-start');
    put('diagrams/index.html', '<p>' + get('design.md').trim() + '</p>\n');
    return run('visual-present', visualSource).visual;
  };
  const approveVisual = () => run('visual-approve', presentVisual());
  const markImplementation = () => put('tasks.md', get('tasks.md').replace('- [ ] 1.1', '- [x] 1.1'));
  const approveQA = () => {
    put('qa-plan.md', 'QA-01: integration contract\n');
    run('qa-approve', status().qa);
  };
  const makeReport = (findings = []) => run('report', run('code-snapshot'), {
    summary: 'Architecture review <evidence>',
    findings,
    checks,
  }).review.reportSha;
  const editNeighbor = () => {
    const neighbor = path.join(cwd, 'openspec/changes/neighbor');
    fs.mkdirSync(neighbor, { recursive: true });
    fs.writeFileSync(path.join(neighbor, 'design.md'), 'Independent change\n');
  };
  return { cwd, run, reject, status, planning, presentVisual, approveVisual, markImplementation, approveQA, source, put, get, remove, git, makeReport, editNeighbor };
}

test('preflight requires the intact pinned Diagram Design and rejects a different Qwen override', t => {
  const { cwd } = setup(t);
  const preflight = () => spawnSync(process.execPath, [cli, 'check-diagram-skill'], { cwd, encoding: 'utf8' });
  assert.equal(JSON.parse(preflight().stdout).path, '.agents/skills/diagram-design/SKILL.md');

  const override = path.join(cwd, '.qwen/skills/diagram-design');
  fs.mkdirSync(override, { recursive: true });
  const overrideSkill = path.join(override, 'SKILL.md');
  fs.writeFileSync(overrideSkill, 'Different skill\n');
  assert.match(preflight().stderr, /приоритет другой копии/);
  fs.unlinkSync(overrideSkill);
  fs.rmdirSync(override);

  const skill = path.join(cwd, '.agents/skills/diagram-design');
  fs.unlinkSync(path.join(skill, 'references/type-architecture.md'));
  assert.match(preflight().stderr, /изменён или неполон/);
  fs.unlinkSync(path.join(skill, 'SKILL.md'));
  assert.match(preflight().stderr, /Установи комплектный Diagram Design/);
});

test('graphic review needs every freshly generated offline HTML and fingerprints its child pages', t => {
  const f = setup(t);
  f.run('route', undefined, { ...small, diagrams: ['Context', 'Sequence'] });
  f.planning();
  const index = '<nav><a href="views/view-01.html">Context</a><a href="views/view-02.html">Sequence</a></nav>\n';
  f.put('diagrams/index.html', index);
  const example = fs.readFileSync(path.join(diagramSkill, 'assets/example-architecture.html'), 'utf8');
  const offline = example.replace(/<link\b[^>]*(?:fonts\.googleapis\.com|fonts\.gstatic\.com)[^>]*>\s*/gi, '');

  let build = f.run('visual-start');
  assert.equal(f.status().visualViews[1].draft, build.visualViews[1].draft);
  f.put(build.visualViews[0].draft, offline);
  f.reject('visual-present', build.visualSource, undefined, /Sequence/);
  f.put(build.visualViews[1].draft, example);
  f.reject('visual-present', build.visualSource, undefined, /Diagram Design отклонил HTML/);
  f.put(build.visualViews[1].draft, offline);
  f.put('diagrams/index.html', index + '<a href="views/view-03.html">Old view</a>\n');
  f.reject('visual-present', build.visualSource, undefined, /Лишняя ссылка/);
  f.put('diagrams/index.html', index);
  const approved = f.run('visual-present', build.visualSource).visual;
  f.run('visual-approve', approved);
  assert.equal(f.status().stage, 'apply-approval');

  // Keep the index unchanged and replace only one published child on the next build.
  f.put('diagrams/views/view-02.html', offline + '\n');
  assert.equal(f.status().stage, 'visual-review');
  f.reject('apply-start', undefined, undefined, /Текущий шаг: visual-review/);
  build = f.run('visual-start');
  f.put(build.visualViews[0].draft, offline);
  f.put(build.visualViews[1].draft, offline + '\n\n');
  const regenerated = f.run('visual-present', build.visualSource).visual;
  assert.notEqual(regenerated, approved);
  assert.equal(f.get('diagrams/index.html'), index);
  f.run('visual-approve', regenerated);
  f.remove('diagrams/views/view-01.html');
  assert.equal(f.status().stage, 'visual-review');
});

test('Visual Review requires valid native planning or explicit skip_specs', t => {
  const f = setup(t);
  f.run('route', undefined, small);
  f.planning({ spec: false });
  assert.equal(f.status().stage, 'propose');
  f.reject('visual-start', undefined, undefined, /propose/);
  f.put('.openspec.yaml', 'schema: visual-review\nskip_specs: true\n');
  f.approveVisual();
  assert.equal(f.status().stage, 'apply-approval');
  f.put('.openspec.yaml', 'schema: visual-review\n');
  f.put('specs/greeting/spec.md', 'Invalid delta\n');
  assert.equal(f.status().stage, 'propose');
});

test('small change waits for fresh HTML, completed tasks and a developer decision', t => {
  const f = setup(t);
  assert.equal(f.status().stage, 'explore');
  f.run('route', undefined, small);
  assert.equal(f.status().stage, 'propose');
  f.planning();
  const oldVisual = f.presentVisual();
  f.put('design.md', 'Changed design\n');
  f.reject('visual-approve', oldVisual, undefined, /покажи актуальное/);
  const interrupted = f.run('visual-start').visualSource;
  f.put('design.md', 'Changed again during generation\n');
  f.put('diagrams/index.html', '<p>Changed design</p>\n');
  f.reject('visual-present', interrupted, undefined, /Исходники изменились/);
  const { visualSource } = f.run('visual-start');
  f.reject('visual-present', visualSource, undefined, /обнови HTML/i);
  f.put('diagrams/index.html', '<p>Changed again during generation</p>\n');
  const built = f.run('visual-present', visualSource).visual;
  assert.equal(f.status().visual, built);
  f.run('visual-approve', built);
  assert.equal(f.status().stage, 'apply-approval');
  f.run('apply-start', f.status().apply);
  f.source('Implemented\n');
  f.reject('code-snapshot', undefined, undefined, /незакрытые задачи/i);
  f.markImplementation();
  const oldCode = f.run('code-snapshot');
  f.source('Final implementation\n');
  f.reject('report', oldCode, { summary: 'Review', findings: [], checks }, /Код изменился/);
  f.reject('report', f.run('code-snapshot'), { summary: 'Review', findings: [], checks: [] }, /unit/);
  const report = f.makeReport();
  assert.match(f.get('architecture-review/index.html'), /Требуется решение разработчика/);
  assert.match(f.get('architecture-review/index.html'), /&lt;evidence&gt;/);
  assert.equal(f.status().stage, 'architecture-decision');
  f.reject('architecture-decision', 'old-report', { decision: 'approve' }, /актуальный HTML/);
  f.run('architecture-decision', report, { decision: 'approve' });
  assert.equal(f.status().stage, 'apply-close');
  f.run('apply-close');
  assert.equal(f.status().stage, 'done');
  assert.ok(f.get('tasks.md').includes('- [x] ' + decisionTask));
  f.editNeighbor();
  assert.equal(f.status().stage, 'done');
  f.git('add', 'src.txt');
  f.git('commit', '-qm', 'Implement');
  assert.equal(f.status().stage, 'done');
  f.source('Changed after approval\n');
  assert.equal(f.status().stage, 'apply');
});

test('returning to design requires fresh visual and QA decisions in the same change', t => {
  const f = setup(t);
  f.run('route', undefined, { ...small, qaPlan: true });
  f.planning();
  f.approveVisual();
  f.approveQA();
  f.run('apply-start', f.status().apply);
  f.source('Implemented\n');
  f.markImplementation();
  const report = f.makeReport([finding]);
  f.run('architecture-decision', report, { decision: 'design' });
  assert.equal(f.status().stage, 'visual-review');
  f.put('design.md', 'Revised architecture\n');
  f.approveVisual();
  assert.equal(f.status().stage, 'qa-plan');
  f.approveQA();
  assert.equal(f.status().stage, 'apply-approval');
  f.run('apply-start', f.status().apply);
  assert.equal(f.status().stage, 'apply');
  assert.match(f.get('architecture-review/index.html'), /Вернуться к дизайну/);
});

test('accepting a deviation requires a reason and QA follows the approved route', t => {
  const f = setup(t);
  f.reject('route', undefined, { ...small, qaRun: true }, /нужен Deploy/);
  f.reject('route', undefined, { ...small, qaRecheck: true }, /нужен QA Plan/);
  f.run('route', undefined, { ...small, qaPlan: true, qaRecheck: true, deploy: true, qaRun: true });
  f.planning();
  f.approveVisual();
  f.approveQA();
  f.run('apply-start', f.status().apply);
  f.source('Implemented\n');
  f.markImplementation();
  const report = f.makeReport([finding]);
  f.reject('architecture-decision', report, { decision: 'approve' }, /При отклонениях/);
  f.reject('architecture-decision', report, { decision: 'exception' }, /обоснование разработчика/);
  f.run('architecture-decision', report, { decision: 'exception', reason: 'Temporary <constraint>' });
  assert.match(f.get('architecture-review/index.html'), /Temporary &lt;constraint&gt;/);
  f.run('apply-close');
  assert.equal(f.status().stage, 'qaRecheck');
  f.run('reopen-code');
  assert.equal(f.status().stage, 'apply');
  f.run('architecture-decision', f.makeReport(), { decision: 'approve' });
  f.run('apply-close');
  f.put('qa-recheck.md', 'QA-01 passed.\n');
  f.run('qaRecheck', undefined, { passed: true });
  f.reject('qaRun', undefined, { passed: true }, /Текущий шаг: deploy/);
  const deployment = { passed: true, target: 'https://staging.example.invalid', revision: 'build-123', evidence: 'CI/123' };
  f.reject('deploy', undefined, { ...deployment, commit: f.git('rev-parse', 'HEAD').trim() }, /проверенному коду/);
  f.git('add', 'src.txt');
  f.git('commit', '-qm', 'Implement');
  deployment.commit = f.git('rev-parse', 'HEAD').trim();
  f.put('qa-run.md', 'Previous QA run.\n');
  f.run('deploy', undefined, deployment);
  assert.equal(f.status().deployment.revision, 'build-123');
  f.reject('qaRun', undefined, deployment, /Обнови qa-run\.md/);
  f.remove('qa-run.md');
  f.reject('qaRun', undefined, deployment, /qa-run\.md/);
  f.put('qa-run.md', 'QA-01 passed on build-123.\n');
  f.reject('qaRun', undefined, { ...deployment, revision: 'other' }, /ревизи/);
  f.run('qaRun', undefined, deployment);
  assert.equal(f.status().stage, 'done');
  f.put('qa-run.md', 'Modified evidence.\n');
  assert.equal(f.status().stage, 'qaRun');
});
