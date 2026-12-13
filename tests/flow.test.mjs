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
const results = [{ id: 'QA-01', status: 'pass', actual: 'Hello', evidence: 'CLI stdout' }];
const small = {
  complexity: 'Small',
  regression: false,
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
  const profile = { modules: [{ name: 'cli', directory: '.', checks: [{
    kind: 'unit', framework: 'node:test', format: 'tap', regression: true,
    command: ['node', '--test', '--test-reporter=tap', '--test-reporter-destination={result}', 'sample.test.mjs'],
  }] }] };
  fs.writeFileSync(path.join(cwd, 'openspec/testing.json'), JSON.stringify(profile));
  fs.writeFileSync(path.join(cwd, 'sample.test.mjs'), "import test from 'node:test'; test('works', () => {});\n");
  git('add', 'src.txt', 'openspec/schemas', '.agents/skills', 'openspec/testing.json', 'sample.test.mjs');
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
    put('tasks.md', '## 1. Work\n\n- [ ] 1.1 Implement and verify QA-01\n- [ ] ' + decisionTask + '\n');
    if (spec) {
      put('specs/greeting/spec.md', '## ADDED Requirements\n\n### Requirement: Greeting\nThe application SHALL return a greeting.\n\n#### Scenario: Request greeting\n- **WHEN** a caller requests a greeting\n- **THEN** the application returns a greeting\n');
    }
  };
  const presentVisual = () => {
    run('visual-select', undefined, { diagrams: [] });
    const { visualSource } = run('visual-start');
    put('diagrams/index.html', '<p>' + get('design.md').trim() + '</p>\n');
    return run('visual-present', visualSource).visual;
  };
  const approveVisual = () => run('visual-approve', presentVisual());
  const markImplementation = () => put('tasks.md', get('tasks.md').replace('- [ ] 1.1', '- [x] 1.1'));
  const approveQA = (tests = ['cli/unit']) => {
    run('test-select', undefined, { tests });
    put('qa-plan.md', 'QA-01: integration contract\n');
    run('qa-approve', status().qa);
  };
  const makeReport = (findings = []) => {
    if (status().testing.tests.length) run('test');
    return run('report', run('code-snapshot'), {
      summary: 'Architecture review <evidence>',
      findings,
    }).review.reportSha;
  };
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
  f.run('route', undefined, small);
  f.planning();
  f.reject('visual-start', undefined, undefined, /visual-select/);
  f.run('visual-select', undefined, { diagrams: ['Context', 'Sequence'] });
  const index = '<nav><a href="../design.md">Design</a><a href="../specs/report-access/spec.md#example">Spec</a><a href="views/view-01.html">Context</a><a href="views/view-02.html">Sequence</a></nav>\n';
  f.put('diagrams/index.html', index);
  const example = fs.readFileSync(path.join(diagramSkill, 'assets/example-architecture.html'), 'utf8');
  const offline = example.replace(/<link\b[^>]*(?:fonts\.googleapis\.com|fonts\.gstatic\.com)[^>]*>\s*/gi, '');

  let build = f.run('visual-start');
  assert.equal(f.status().visualViews[1].draft, build.visualViews[1].draft);
  f.put(build.visualViews[0].draft, offline);
  f.reject('visual-present', build.visualSource, undefined, /Sequence/);
  f.put(build.visualViews[1].draft, example.replace('</head>', '<link href="https://example.invalid/font.css" rel="stylesheet"></head>'));
  f.reject('visual-present', build.visualSource, undefined, /Diagram Design отклонил HTML/);
  f.put(build.visualViews[1].draft, offline);
  f.put('diagrams/index.html', index + '<a href="views/view-03.html">Old view</a>\n');
  f.reject('visual-present', build.visualSource, undefined, /Лишняя ссылка/);
  f.put('diagrams/index.html', index + '<script>void 0</script>');
  f.reject('visual-present', build.visualSource, undefined, /статическим/);
  f.put('diagrams/index.html', index + '<a href="https://example.invalid/">Remote</a>');
  f.reject('visual-present', build.visualSource, undefined, /Лишняя ссылка/);
  f.put('diagrams/index.html', index);
  const approved = f.run('visual-present', build.visualSource).visual;
  f.run('visual-approve', approved);
  assert.equal(f.status().stage, 'qa-plan');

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
  assert.equal(f.status().stage, 'qa-plan');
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
  assert.equal(f.status().stage, 'qa-plan');
  f.approveQA();
  assert.equal(f.status().stage, 'plan');
  f.run('apply-start', f.status().apply);
  f.source('Implemented\n');
  f.reject('code-snapshot', undefined, undefined, /незакрытые задачи/i);
  f.markImplementation();
  f.reject('code-snapshot', undefined, undefined, /flow test/);
  f.run('test');
  const oldCode = f.run('code-snapshot');
  f.source('Final implementation\n');
  f.reject('report', oldCode, { summary: 'Review', findings: [] }, /Код изменился/);
  f.reject('report', oldCode, { summary: 'Review', findings: [], checks: [] }, /Код изменился/);
  f.run('test');
  f.reject('report', f.run('code-snapshot'), { summary: 'Review', findings: [], checks: [] }, /Убери checks/);
  const report = f.makeReport();
  assert.match(f.get('architecture-review/index.html'), /Требуется решение разработчика/);
  assert.match(f.get('architecture-review/index.html'), /&lt;evidence&gt;/);
  assert.equal(f.status().stage, 'architecture-decision');
  f.reject('architecture-decision', 'old-report', { decision: 'approve' }, /актуальный HTML/);
  f.run('architecture-decision', report, { decision: 'approve' });
  assert.equal(f.status().stage, 'apply-close');
  f.run('apply-close');
  assert.equal(f.status().stage, 'qaRecheck');
  f.reject('qaRecheck', undefined, { passed: true }, /всех ID/);
  f.run('qaRecheck', undefined, { results });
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
  assert.equal(f.status().stage, 'plan');
  f.run('apply-start', f.status().apply);
  assert.equal(f.status().stage, 'apply');
  assert.match(f.get('architecture-review/index.html'), /Вернуться к дизайну/);
});

test('accepting a deviation requires a reason and QA follows the approved route', t => {
  const f = setup(t);
  f.reject('route', undefined, { ...small, qaRun: true }, /нужен Deploy/);
  f.run('route', undefined, { ...small, regression: true, deploy: true, qaRun: true });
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
  f.run('qaRecheck', undefined, { results });
  f.reject('qaRun', undefined, { passed: true }, /Текущий шаг: regression/);
  const deployment = { passed: true, target: 'https://staging.example.invalid', revision: 'build-123', evidence: 'CI/123' };
  f.reject('regression', f.git('rev-parse', 'HEAD').trim(), undefined, /проверенному коду/);
  f.git('add', 'src.txt');
  f.git('commit', '-qm', 'Implement');
  deployment.commit = f.git('rev-parse', 'HEAD').trim();
  f.run('regression', deployment.commit);
  assert.equal(JSON.parse(f.get('testing/regression.json')).commit, deployment.commit);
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

test('manual acceptance, dependencies, phase decisions and mandatory recheck', t => {
  const f = setup(t);
  f.run('route', undefined, small);
  f.planning();
  f.approveVisual();
  f.approveQA([]);
  assert.deepEqual(f.status().testing.tests, []);
  const plan = '## 1. Base <!-- checks: - -->\n- [ ] 1.1 Base QA-01\n## 2. Finish\n- [ ] 2.1 Finish QA-01\n- [ ] ' + decisionTask + '\n';
  f.put('tasks.md', plan);
  f.reject('apply-start', f.status().apply, { tests: ['unit'] }, /test-select/);
  f.run('apply-start', f.status().apply);
  f.put('tasks.md', plan.replaceAll('[ ]', '[x]').replace('[x] ' + decisionTask, '[ ] ' + decisionTask));
  f.reject('code-snapshot', '2', undefined, /зависимые/);
  f.reject('code-snapshot', undefined, undefined, /каждой фазы/);
  for (const phase of ['1', '2']) {
    f.source('Phase ' + phase);
    const review = f.run('report', f.run('code-snapshot', phase), { phase, summary: 'Reviewed', findings: [] }).review;
    assert.match(f.get(review.report), /ручную приёмку/);
    f.run('architecture-decision', review.reportSha, { decision: 'approve' });
    assert.equal(f.status().stage, 'apply');
  }
  f.run('architecture-decision', f.makeReport(), { decision: 'approve' });
  f.run('apply-close');
  const failed = spawnSync(process.execPath, [cli, change, 'qaRecheck'], {
    cwd: f.cwd, input: JSON.stringify({ results: [{ ...results[0], status: 'missing' }] }),
  });
  assert.equal(failed.status, 1);
  assert.match(f.get('qa-recheck.md'), /missing/);
  assert.equal(f.status().stage, 'apply');
});

test('module discovery, scope, failed rerun and profile change invalidate evidence', t => {
  const f = setup(t);
  const module = path.join(f.cwd, 'api');
  fs.mkdirSync(module);
  fs.writeFileSync(path.join(module, 'Cargo.toml'), '');
  const profilePath = path.join(f.cwd, 'openspec/testing.json');
  const profile = JSON.parse(fs.readFileSync(profilePath));
  const suite = { kind: 'unit', framework: 'project adapter', format: 'json', regression: true,
    command: ['node', '-e', "require('node:fs').copyFileSync('data.json', process.env.FLOW_REPORT)"] };
  profile.modules.push({ name: 'api', directory: 'api', checks: [suite] });
  fs.writeFileSync(profilePath, JSON.stringify(profile));
  const data = path.join(module, 'data.json');
  fs.writeFileSync(data, JSON.stringify({ passed: 5, failed: 0, skipped: 0 }));
  const discovery = JSON.parse(execFileSync(process.execPath, [cli, 'discover'], { cwd: f.cwd }));
  assert.equal(discovery.modules[0].directory, 'api');
  f.run('route', undefined, small);
  f.planning();
  f.approveVisual();
  f.reject('test-select', undefined, { tests: ['unit'] }, /модуль/);
  const tampered = structuredClone(profile);
  tampered.modules[1].name = '..';
  fs.writeFileSync(profilePath, JSON.stringify(tampered));
  f.reject('test-select', undefined, { tests: ['api/unit'] }, /имена модулей/);
  tampered.modules[1].name = 'api';
  tampered.modules[1].directory = '../' + path.basename(f.cwd);
  fs.writeFileSync(profilePath, JSON.stringify(tampered));
  f.reject('test-select', undefined, { tests: ['api/unit'] }, /каталог/);
  fs.writeFileSync(profilePath, JSON.stringify(profile));
  f.approveQA(['api/unit']);
  f.run('apply-start', f.status().apply);
  f.markImplementation();
  f.run('test');
  const summary = JSON.parse(f.get('testing/summary.json'));
  assert.deepEqual(summary.checks.map(check => check.id), ['api/unit']);
  assert.equal(summary.checks[0].result.passed, 5);
  assert.ok(fs.existsSync(path.join(f.cwd, summary.output, 'index.html')));
  f.run('code-snapshot');
  fs.writeFileSync(data, JSON.stringify({ passed: 0, failed: 0, skipped: 0 }));
  f.reject('test', undefined, undefined, /не пройдены/);
  fs.writeFileSync(data, JSON.stringify({ passed: 5, failed: 0, skipped: 0 }));
  f.reject('code-snapshot', undefined, undefined, /flow test/);
  fs.appendFileSync(profilePath, '\n');
  assert.equal(f.status().stage, 'qa-plan');
  assert.ok(f.status().visual);
  f.git('add', 'openspec/testing.json', 'api');
  f.git('commit', '-qm', 'Prepare release');
  const commit = f.git('rev-parse', 'HEAD').trim();
  const release = JSON.parse(execFileSync(process.execPath, [cli, 'regression', commit], { cwd: f.cwd }));
  assert.equal(release.passed, true);
  assert.deepEqual(release.checks.map(check => check.id), ['cli/unit', 'api/unit']);
});

test('phase evidence never replaces the full selected run', t => {
  const f = setup(t);
  f.run('route', undefined, small);
  f.planning();
  f.approveVisual();
  f.approveQA();
  f.put('tasks.md', '## 1. Base <!-- checks: cli/unit -->\n- [x] 1.1 Base QA-01\n## 2. Finish <!-- checks: - -->\n- [x] 2.1 Manual QA-01\n- [ ] ' + decisionTask + '\n');
  f.run('apply-start', f.status().apply);
  f.run('test', '1');
  for (const phase of ['1', '2']) {
    const review = f.run('report', f.run('code-snapshot', phase), { phase, summary: 'Review', findings: [] }).review;
    f.run('architecture-decision', review.reportSha, { decision: 'approve' });
  }
  f.reject('code-snapshot', undefined, undefined, /flow test/);
  f.run('test');
  assert.ok(f.run('code-snapshot'));
});

test('legacy choices are suggestions until explicitly confirmed', t => {
  const f = setup(t);
  f.planning();
  const old = { diagrams: ['Graph'], tests: ['unit'] };
  f.put('workflow.json', JSON.stringify({ route: { ...small, ...old }, history: [{ step: 'legacy' }] }));
  assert.deepEqual(f.status().previousSelections, old);
  assert.equal(f.status().stage, 'visual-review');
  f.approveVisual();
  assert.equal(f.status().stage, 'qa-plan');
  assert.deepEqual(f.status().previousSelections, old);
  f.approveQA([]);
  assert.equal(f.status().previousSelections, undefined);
  assert.equal(JSON.parse(f.get('workflow.json')).history[0].step, 'legacy');
});

function uiFixture(t) {
  const f = setup(t);
  for (const name of ['.agents/skills/impeccable', '.agents/skills/webapp-testing', '.qwen/agents/openspec-ui-reviewer.md']) {
    fs.cpSync(fileURLToPath(new URL('../' + name, import.meta.url)), path.join(f.cwd, name), { recursive: true });
  }
  return f;
}

test('UI Basic requires separate approval even without diagrams, manual evidence and UI review', t => {
  const f = uiFixture(t);
  f.run('route', undefined, { ...small, ui: 'basic' });
  f.planning();
  f.approveVisual();
  assert.equal(f.status().stage, 'ui-design');
  f.reject('test-select', undefined, { tests: [] }, /согласуй макет/);
  f.reject('ui-present', undefined, undefined, /prototype/);
  f.put('ui/design.md', 'Manual review <script>no</script>');
  f.put('ui/prototype.html', '<script>alert(1)</script>');
  f.reject('ui-present', undefined, undefined, /статический/);
  f.put('ui/prototype.html', '<style>p{color:navy}</style><p>Order</p>');
  const old = f.run('ui-present').ui.version;
  assert.match(f.get('ui/preview.html'), /iframe sandbox/);
  assert.doesNotMatch(f.get('ui/preview.html'), /<script>/);
  f.put('ui/preview.html', 'Edited');
  f.reject('ui-approve', old, undefined, /актуальный/);
  f.run('ui-approve', f.run('ui-present').ui.version);
  f.run('test-select', undefined, { tests: [] });
  f.put('qa-plan.md', 'QA-01: no UI\n');
  f.reject('qa-approve', f.status().qa, undefined, /QA-UI/);
  f.put('qa-plan.md', 'QA-UI-01: Order\n');
  f.run('qa-approve', f.status().qa);
  f.put('tasks.md', f.get('tasks.md').replace('QA-01', 'QA-UI-01'));
  f.run('apply-start', f.status().apply);
  f.markImplementation();
  const sha = f.run('code-snapshot');
  const data = { summary: 'OK', findings: [] };
  f.reject('report', sha, data, /UI Reviewer/);
  data.ui = { before: 'Old', prototype: 'Order', actual: 'Order', scenarios: [{ id: 'QA-UI-01', actual: 'Order', evidence: '<script>no</script>' }], findings: [finding] };
  const reviewed = f.run('report', sha, data).review;
  assert.match(f.get(reviewed.report), /UI Review · basic/);
  assert.match(f.get(reviewed.report), /&lt;script&gt;/);
  f.reject('architecture-decision', reviewed.reportSha, { decision: 'approve' }, /отклонениях/);
  f.run('architecture-decision', reviewed.reportSha, { decision: 'exception', reason: 'Reviewed' });
  f.run('apply-close');
  f.run('qaRecheck', undefined, { results: [{ ...results[0], id: 'QA-UI-01' }] });
  assert.equal(f.status().stage, 'done');
  f.put('ui/prototype.html', '<style>p{color:green}</style><p>Order</p>');
  assert.equal(f.status().stage, 'ui-design');
  assert.notEqual(f.run('ui-present').ui.version, old);
  f.reject('ui-approve', old, undefined, /актуальный/);
  f.run('ui-approve', f.status().ui.version);
  assert.equal(f.status().stage, 'qa-plan');
});

test('missing UI tools, tampering and overrides cannot silently change mode', t => {
  const f = uiFixture(t);
  const check = (mode, env = {}) => spawnSync(process.execPath, [cli, 'check-ui-skills', mode],
    { cwd: f.cwd, encoding: 'utf8', env: { ...process.env, IMPECCABLE_BIN: '', ...env } });
  assert.equal(check('basic').status, 0);
  assert.match(check('full').stderr, /IMPECCABLE_BIN/);
  assert.match(check('standard', { IMPECCABLE_BIN: process.execPath, DO_NOT_TRACK: '1' }).stderr, /IMPECCABLE_BIN/);
  f.reject('route', undefined, { ...small, ui: 'maybe' }, /Выбери ui/);
  fs.mkdirSync(path.join(f.cwd, '.qwen/skills/impeccable'), { recursive: true });
  assert.match(check('basic').stderr, /Конфликт/);
  fs.writeFileSync(path.join(f.cwd, '.agents/skills/impeccable/SKILL.md'), 'tampered');
  assert.match(check('basic').stderr, /локальный комплект/);
});

test('only an explicitly marked Playwright integration can serve Full', t => {
  const f = uiFixture(t);
  const filename = path.join(f.cwd, 'openspec/testing.json');
  const profile = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const check = profile.modules[0].checks[0];
  f.run('route', undefined, small);
  f.planning();
  f.approveVisual();
  check.ui = true;
  fs.writeFileSync(filename, JSON.stringify(profile));
  f.reject('test-select', undefined, { tests: ['unit'] }, /integration и Playwright/);
  check.kind = 'integration';
  fs.writeFileSync(filename, JSON.stringify(profile));
  f.reject('test-select', undefined, { tests: ['integration'] }, /integration и Playwright/);
});

// Optional release check. Supply a locally verified IMPECCABLE_BIN and a test PNG.
// The fixture exercises CLI contracts only. It never executes a vendor binary.
if (process.env.FLOW_UI_PNG) for (const ui of ['standard', 'full']) {
  test('UI ' + ui + ' binds evidence to the code and approved prototype', t => {
    const f = uiFixture(t);
    const filename = path.join(f.cwd, 'openspec/testing.json');
    const profile = JSON.parse(fs.readFileSync(filename, 'utf8'));
    Object.assign(profile.modules[0].checks[0], { kind: 'integration', ui: true, framework: 'Playwright (test fixture)' });
    fs.writeFileSync(filename, JSON.stringify(profile));
    f.run('route', undefined, { ...small, ui });
    f.planning();
    f.approveVisual();
    f.put('ui/design.md', 'Filter');
    f.put('ui/prototype.html', '<p>Filter</p>');
    const version = f.run('ui-present').ui.version;
    f.run('ui-approve', version);
    if (ui === 'full') f.reject('test-select', undefined, { tests: [] }, /Full/);
    f.run('test-select', undefined, { tests: ui === 'full' ? ['cli/integration'] : [] });
    f.put('qa-plan.md', 'QA-UI-01: filter\n');
    f.run('qa-approve', f.status().qa);
    f.put('tasks.md', f.get('tasks.md').replace('QA-01', 'QA-UI-01'));
    f.run('apply-start', f.status().apply);
    f.markImplementation();
    if (ui === 'full') f.run('test');
    const code = f.run('code-snapshot');
    const data = { summary: 'OK', findings: [], ui: { before: 'old', prototype: 'filter', actual: 'filter',
      scenarios: [{ id: 'QA-UI-01', actual: 'One item', evidence: 'Test fixture' }], findings: [] } };
    f.reject('report', code, data, /Нужен снимок/);
    const folder = path.join(f.cwd, '.openspec-artifacts/ui', change, version, code);
    fs.mkdirSync(folder, { recursive: true });
    const target = path.join(folder, 'actual.png');
    fs.copyFileSync(process.env.FLOW_UI_PNG, target);
    const review = f.run('report', code, data).review;
    assert.ok(f.get(review.report).includes(version + '/' + code + '/actual.png'));
    assert.equal(f.status().stage, 'architecture-decision');
    fs.unlinkSync(target);
    assert.equal(f.status().stage, 'apply');
  });
}
