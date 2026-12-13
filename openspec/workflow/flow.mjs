import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { checkDiagramSkill, diagramViews, reviewPackage, validateOfflineDiagrams } from './diagram-review.mjs';

import { discover, loadProfile, profileVersion, selectChecks } from './testing/profile.mjs';
import { runChecks } from './testing/run.mjs';
import { checkUiSkills, preview, previewPath, uiIds, uiModes, uiReport, uiScreens } from './ui.mjs';
import { phasePlan, recheckReport, scenarios } from './plan.mjs';

const [id, action, token, ...extra] = process.argv.slice(2);
const root = process.cwd();
const planningFiles = ['proposal.md', 'design.md', 'tasks.md'];
const planningArtifacts = ['proposal', 'specs', 'design', 'tasks'];
const codeScope = ['--', '.', ':(exclude)openspec/changes', ':(exclude).openspec-artifacts'];
const taskMarker = '<!-- openspec-flow:architecture-decision -->';
const checkbox = /^([ \t]*-[ \t]+\[)[^\]\r\n]*(\])/;
const reportPath = 'architecture-review/index.html';
const decisionStart = '<!-- developer-decision-start -->';
const decisionEnd = '<!-- developer-decision-end -->';

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

function hash(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function fileHash(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function openspec(args, allowed = [0]) {
  const result = spawnSync('openspec', args, { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' });
  if (result.error) throw result.error;
  requireThat(allowed.includes(result.status), result.stderr.trim() || 'Не удалось получить данные OpenSpec.');
  return JSON.parse(result.stdout);
}

function hasFile(file) {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
}

function readInput(fallback) {
  const text = fallback && process.stdin.isTTY ? '' : fs.readFileSync(0, 'utf8').trim();
  if (!text && fallback) return fallback;
  const data = JSON.parse(text);
  requireThat(data && typeof data === 'object' && !Array.isArray(data), 'Ожидается объект JSON в stdin.');
  return data;
}

function string(value, label) {
  requireThat(typeof value === 'string' && value.trim(), 'Укажи ' + label + '.');
  return value.trim();
}

function write(file, contents) {
  let parent = path.dirname(file);
  while (!fs.lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
  requireThat(fs.realpathSync(parent) === path.resolve(parent), 'Проверь каталог назначения в change.');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, contents, { flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function collectSpecs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .flatMap(entry => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) return collectSpecs(file);
      return entry.isFile() && entry.name.endsWith('.md') ? [file] : [];
    }).sort();
}

function cleanRoute(data) {
  requireThat(typeof data.deploy === 'boolean' && typeof data.qaRun === 'boolean', 'Укажи deploy и qaRun.');
  requireThat(!data.qaRun || data.deploy, 'Для QA Run нужен Deploy.');
  const regression = data.regression ?? data.deploy;
  requireThat(typeof regression === 'boolean', 'Укажи regression.');
  const route = { complexity: string(data.complexity, 'сложность'), regression, deploy: data.deploy, qaRun: data.qaRun };
  if (data.ui !== undefined && data.ui !== 'none') {
    requireThat(uiModes.includes(data.ui), 'Выбери ui: none, basic, standard или full.');
    route.ui = data.ui;
  }
  return route;
}

function untrackedCode() {
  return git('ls-files', '--others', '--exclude-standard', '-z', ...codeScope);
}

function codeVersion(base) {
  const changed = git('diff', '--name-only', '--no-renames', '-z', base, ...codeScope);
  const added = untrackedCode();
  const files = [...new Set((changed + added).split('\0').filter(Boolean))].sort();
  return hash(files.map(name => {
    const file = path.join(root, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return [name, 'removed'];
    if (stat.isSymbolicLink()) return [name, 'symlink', fs.readlinkSync(file)];
    requireThat(stat.isFile(), 'Отдельно проверь изменённый каталог или submodule: ' + name);
    return [name, stat.mode & 0o111 ? 'executable' : 'file', fileHash(file)];
  }));
}

function requireReviewedCommit(commit) {
  requireThat(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit), 'Укажи полный Git SHA фактической ревизии сборки.');
  requireThat(git('rev-parse', '--verify', commit + '^{commit}').trim() === commit, 'Укажи существующий Git-коммит сборки.');
  // Compare the deployed commit with the workspace that supplied the approved snapshot.
  const diff = git('diff', '--name-only', '--no-renames', '-z', commit, ...codeScope);
  requireThat(!diff && !untrackedCode(), 'Коммит сборки не соответствует проверенному коду.');
}

function regression(commit) {
  requireReviewedCommit(commit);
  requireThat(commit === git('rev-parse', 'HEAD').trim(), 'Переключись на проверяемый коммит релиза.');
  const checks = loadProfile().filter(suite => suite.regression);
  const profile = profileVersion();
  const result = runChecks(checks, { scope: 'regression', profile, commit }, () => {
    requireReviewedCommit(commit);
    return commit === git('rev-parse', 'HEAD').trim() && profileVersion() === profile;
  });
  if (!result.passed) process.exitCode = 1;
  return result;
}

function escape(text) {
  return String(text).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function renderReport(data, checks, title, codeSha, planSha, uiSection) {
  const summary = string(data.summary, 'вывод архитектора');
  requireThat(Array.isArray(data.findings), 'Ожидается массив findings.');
  const findings = data.findings.map(item => {
    const fields = ['location', 'principle', 'impact', 'recommendation'];
    const [location, principle, impact, recommendation] = fields.map(key => escape(string(item?.[key], key)));
    return '<li><h3>' + location + '</h3><dl><dt>Принцип или решение</dt><dd>' + principle
      + '</dd><dt>Последствия</dt><dd>' + impact + '</dd><dt>Рекомендация архитектора</dt><dd>' + recommendation + '</dd></dl></li>';
  });
  const tests = checks.map(check => '<li>' + escape(check.id) + ' · ' + escape(check.framework)
    + ' · ' + escape(JSON.stringify(check.result)) + '<br>' + escape(check.path) + '</li>');
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>Архитектурное ревью · ${escape(title)}</title>
  <style>
    body { font: 16px/1.55 system-ui, sans-serif; color: #1a2e28; background: #f5f4ed; margin: 0; }
    main { max-width: 760px; margin: auto; padding: 24px; overflow-wrap: anywhere; }
    section { margin-block: 20px; padding: 16px; background: #fffefa; border: 1px solid #cbd3c7; border-radius: 8px; }
    .decision { border-left: 4px solid #205944; background: #e7efe4; }
    h1, h2, h3 { margin: 0 0 8px; }
    p { margin: 8px 0; }
    dt { font-weight: 650; }
    dd { margin: 0 0 6px; white-space: pre-wrap; }
    li + li { margin-top: 8px; }
  </style>
</head>
<body><main>
  <h1>Архитектурное ревью</h1>
  <p>${escape(title)}</p>
  <details><summary>Версия ревью</summary>
    <p>Код · ${escape(codeSha)}</p><p>План · ${escape(planSha)}</p><p>ID · ${randomUUID()}</p>
  </details>
  <section><h2>Заключение</h2><p>${escape(summary)}</p></section>
  ${tests.length ? '<section><h2>Результаты проверок</h2><ul>' + tests.join('') + '</ul></section>' : '<section>Разработчик выбрал ручную приёмку без автоматических тестов.</section>'}
  ${uiSection}
  <section><h2>Отклонения</h2>${findings.length ? '<ol>' + findings.join('') + '</ol>' : '<p>Архитектор не обнаружил отклонений.</p>'}</section>
  ${decisionStart}<section class="decision">
    <h2>Требуется решение разработчика</h2>
    <p>Проверь заключение и сообщи решение в чате. До ответа изменение остаётся на Apply.</p>
    <ul>
      <li>Продолжить после проверки отчёта.</li>
      <li>Вернуться к реализации и повторить тесты и архитектурное ревью.</li>
      <li>Вернуться к дизайну и повторить согласования.</li>
      <li>Принять отклонение и записать обоснование.</li>
    </ul>
  </section>${decisionEnd}
</main></body>
</html>
`;
}

function run() {
  if (id === 'check-ui-skills' && !token && !extra.length) {
    return console.log(JSON.stringify(checkUiSkills(root, action ?? 'basic'), null, 2));
  }
  if (id === 'discover' && !action) return console.log(JSON.stringify(discover(), null, 2));
  if (id === 'regression' && !token && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(action ?? '')) {
    return console.log(JSON.stringify(regression(action), null, 2));
  }
  if (id === 'check-diagram-skill' && !token && !extra.length) {
    console.log(JSON.stringify(checkDiagramSkill(root, action), null, 2));
    return;
  }
  requireThat(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id ?? '') && action && !extra.length,
    'Запуск из корня проекта: node openspec/workflow/flow.mjs <change> <действие> [версия].');
  const changes = path.join(root, 'openspec', 'changes');
  const change = path.join(changes, id);
  requireThat(hasFile(path.join(change, '.openspec.yaml')), 'Сначала создай change командой openspec new change.');
  requireThat(fs.realpathSync(change) === path.join(fs.realpathSync(changes), id), 'Change должен находиться в openspec/changes.');
  if (action === 'status' || action === 'code-snapshot') return runChange(change);
  const lock = path.join(change, '.workflow.lock');
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('В change идёт запись workflow. Повтори команду после её завершения.');
  }
  try {
    return runChange(change);
  } finally {
    fs.rmdirSync(lock);
  }
}

function runChange(change, operation = action) {
  const file = name => path.join(change, name);
  const stateFile = file('workflow.json');
  const state = hasFile(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
  const hasPlanning = planningFiles.every(name => hasFile(file(name)));
  const source = hasPlanning ? hash([
    fileHash(file('proposal.md')), fileHash(file('design.md')), fileHash(file('.openspec.yaml')),
    ...collectSpecs(file('specs')).map(spec => [path.relative(change, spec), fileHash(spec)]),
  ]) : null;
  const views = diagramViews(state.diagrams);
  const profile = profileVersion();
  const testing = state.testing;
  const qaPath = file('qa-plan.md');
  const bundle = reviewPackage(change, views);
  const visual = source && bundle.sha ? hash([source, bundle.sha]) : null;
  const mode = state.route?.ui;
  if (mode) requireThat(uiModes.includes(mode), 'Проверь режим UI в workflow.json.');
  const ui = mode && visual ? preview(change, visual, mode, escape) : null;
  const presented = ui?.ready && state.uiPresented === ui.sha ? ui.sha : null;
  const uiApproved = !mode || (presented && presented === state.uiApproved);
  const qa = visual && uiApproved && testing && hasFile(qaPath)
    ? hash([visual, testing, fileHash(qaPath), ...(mode ? [presented] : [])]) : null;
  const taskLines = hasPlanning ? fs.readFileSync(file('tasks.md'), 'utf8').split('\n') : [];
  const taskPlan = taskLines.map(line => line.replace(checkbox, '$1 $2')).join('\n');
  const apply = visual ? hash([visual, taskPlan, qa, state.route, state.route?.regression ? profile : null]) : null;
  let planning;
  let taskState;
  let completedBuild;

  function buildPath() {
    const build = state.visualPending?.build;
    requireThat(!build || /^\.visual-build-[a-zA-Z0-9]{6}$/.test(build), 'Ожидался каталог сборки от visual-start.');
    return build;
  }

  function activeViews() {
    return diagramViews(state.diagrams, state.visualPending?.source === source ? buildPath() : undefined);
  }

  function getPlanning() {
    if (planning) return planning;
    if (!hasPlanning) {
      planning = { ready: false, issues: planningFiles.filter(name => !hasFile(file(name))) };
      return planning;
    }
    const status = openspec(['status', '--change', id, '--json']);
    requireThat(status.schemaName === 'visual-review', 'Для change нужна схема visual-review.');
    const missing = planningArtifacts.filter(name => !status.artifacts.some(item =>
      item.id === name && (item.status === 'done' || (name === 'specs' && item.status === 'skipped'))));
    if (missing.length) {
      planning = { ready: false, issues: missing };
      return planning;
    }
    const validation = openspec(['validate', id, '--type', 'change', '--strict', '--json'], [0, 1]).items?.[0];
    requireThat(typeof validation?.valid === 'boolean', 'OpenSpec не вернул результат строгой валидации change.');
    planning = { ready: validation.valid, issues: validation.issues.map(issue => issue.message) };
    return planning;
  }

  function getTasks() {
    if (taskState) return taskState;
    const { tasks } = openspec(['instructions', 'apply', '--change', id, '--json']);
    const marked = tasks.filter(task => task.description.endsWith(taskMarker));
    requireThat(marked.length === 1 && marked[0] === tasks.at(-1), 'Добавь маркер ' + taskMarker + ' к последней задаче в tasks.md.');
    const phases = phasePlan(taskLines, tasks.slice(0, -1), currentCases());
    taskState = { decision: marked[0], phases, pending: tasks.slice(0, -1).filter(task => !task.done) };
    return taskState;
  }

  function setDecisionTask(done) {
    const task = getTasks().decision;
    if (task.done === done) return;
    const line = taskLines[task.line - 1];
    requireThat(line?.trimEnd().endsWith(taskMarker) && checkbox.test(line)
      && fs.readFileSync(file('tasks.md'), 'utf8') === taskLines.join('\n'), 'Список задач изменился. Перечитай tasks.md.');
    taskLines[task.line - 1] = line.replace(checkbox, (_, prefix, suffix) => prefix + (done ? 'x' : ' ') + suffix);
    write(file('tasks.md'), taskLines.join('\n'));
    taskState = undefined;
  }

  function currentCases() {
    return scenarios(fs.readFileSync(qaPath, 'utf8'));
  }

  function rememberLegacyChoices() {
    if (state.route?.tests && !state.testing) state.previousSelections ??= {
      diagrams: state.route.diagrams, tests: state.applyTests ?? state.route.tests,
    };
  }

  function validReview(review) {
    if (!review || review.apply !== apply) return false;
    if (review.uiVersion && review.uiVersion !== presented) return false;
    if (review.screenSha) {
      try {
        if (hash(uiScreens(id, review.codeSha, presented)) !== review.screenSha) return false;
      } catch { return false; }
    }
    const report = file(review.phase ? 'architecture-review/phase-' + review.phase + '.html' : reportPath);
    return hasFile(report) && fileHash(report) === review.reportSha;
  }

  function phaseAccepted(phase) {
    const review = state.phases?.[phase.id];
    return !phase.pending.length && validReview(review) && ['approve', 'exception'].includes(review.decision);
  }

  function requireTasksReady(phaseId) {
    const { decision, pending, phases } = getTasks();
    requireThat(!decision.done, 'Открой финальную задачу до нового решения разработчика.');
    if (phaseId) {
      const phase = phases.find(item => item.id === phaseId);
      requireThat(phases.length > 1 && phase, 'Укажи номер отдельной фазы многофазного плана.');
      requireThat(!phase.pending.length, 'Есть незакрытые задачи фазы ' + phaseId);
      requireThat(phase.after.every(id => phaseAccepted(phases.find(item => item.id === id))), 'Сначала прими зависимые фазы.');
      return phase;
    }
    requireThat(!pending.length, 'Есть незакрытые задачи реализации: ' + pending.map(task => task.description).join(', '));
    requireThat(phases.length === 1 || phases.every(phaseAccepted), 'Сначала согласуй ревью каждой фазы.');
  }

  function phaseTests(phaseId) {
    if (!phaseId) return testing.tests;
    const phase = getTasks().phases.find(item => item.id === phaseId);
    requireThat(phase && getTasks().phases.length > 1, 'Для одной фазы запускай общий flow test.');
    const selected = phase.checks ?? testing.tests;
    requireThat(selected.every(id => testing.tests.includes(id)), 'У фазы есть несогласованные проверки.');
    return selected;
  }

  function freshTests(codeSha, phaseId) {
    if (!phaseTests(phaseId).length) return true;
    if (state.run?.phase && state.run.phase !== phaseId) return false;
    const summary = file('testing/summary.json');
    return state.run?.passed && state.run.codeSha === codeSha && state.run.apply === apply
      && hasFile(summary) && fileHash(summary) === state.run.sha;
  }

  function resetApply() {
    for (const key of ['applyApproved', 'applyTests', 'review', 'completed', 'run', 'phases']) delete state[key];
  }

  function record(event) {
    state.history ??= [];
    state.history.push({ ...event, date: new Date().toISOString() });
  }

  function stage() {
    if (!state.route) return 'explore';
    if (!getPlanning().ready) return 'propose';
    if (!Array.isArray(state.diagrams) || !visual || state.visualBuilt !== visual || state.visualApproved !== visual) return 'visual-review';
    if (!uiApproved) return 'ui-design';
    if (!testing || (testing.tests.length && testing.profile !== profile) || !qa || state.qaApproved !== qa) return 'qa-plan';
    if (state.applyApproved !== apply) return 'plan';
    const { decision, pending, phases } = getTasks();
    const review = state.review;
    if (!validReview(review) || codeVersion(state.base) !== review.codeSha || !freshTests(review.codeSha, review.phase)) return 'apply';
    if (!review.phase && (pending.length || (phases.length > 1 && !phases.every(phaseAccepted)))) return 'apply';
    if (review.phase && phases.find(phase => phase.id === review.phase)?.pending.length) return 'apply';
    if (review.phase && !phases.find(phase => phase.id === review.phase).after.every(id =>
      phaseAccepted(phases.find(phase => phase.id === id)))) return 'apply';
    if (!review.decision) return 'architecture-decision';
    if (review.phase || review.decision === 'code' || review.decision === 'design') return 'apply';
    if (!decision.done) return 'apply-close';
    if (!currentEvidence('qaRecheck')) return 'qaRecheck';
    if (state.route.regression && (!state.completed?.regression?.passed
        || state.completed.regression.commit !== git('rev-parse', 'HEAD').trim()
        || !currentEvidence('regression'))) return 'regression';
    if (state.route.deploy && !state.completed?.deploy?.commit) return 'deploy';
    if (state.route.qaRun && !currentEvidence('qaRun')) return 'qaRun';
    return 'done';
  }

  function evidenceName(step) {
    if (step === 'regression') return 'testing/regression.json';
    return step === 'qaRecheck' ? 'qa-recheck.md' : 'qa-run.md';
  }

  function currentEvidence(step) {
    const evidence = file(evidenceName(step));
    return hasFile(evidence) && state.completed?.[step]?.reportSha === fileHash(evidence);
  }

  function need(expected) {
    const current = stage();
    requireThat(current === expected, 'Текущий шаг: ' + current + '. Ожидался: ' + expected + '.');
  }

  switch (operation) {
    case 'status':
      console.log(JSON.stringify({
        stage: stage(),
        planningIssues: planning?.ready === false ? planning.issues : undefined,
        route: state.route,
        ui: mode ? { mode, version: presented, issue: ui?.issue, approved: Boolean(uiApproved), preview: previewPath } : undefined,
        diagrams: state.diagrams,
        testing,
        previousSelections: state.previousSelections ?? (!state.testing && state.route?.tests
          ? { diagrams: state.route.diagrams, tests: state.applyTests ?? state.route.tests } : undefined),
        profileChanged: Boolean(testing?.tests.length && testing.profile !== profile),
        phases: taskState?.phases.map(phase => ({ ...phase, accepted: phaseAccepted(phase) })),
        run: state.run,
        regression: state.completed?.regression,
        review: state.review,
        visual: state.visualBuilt === visual ? visual : null,
        visualSource: state.visualPending?.source === source ? source : undefined,
        visualViews: activeViews(),
        qa,
        apply,
        deployment: state.completed?.deploy,
      }, null, 2));
      return;
    case 'route': {
      const route = cleanRoute(readInput());
      if (route.ui) checkUiSkills(root, route.ui);
      if (JSON.stringify(route) === JSON.stringify(state.route)) break;
      checkDiagramSkill(root);
      completedBuild = buildPath();
      rememberLegacyChoices();
      resetApply();
      if (route.ui !== state.route?.ui) delete state.testing;
      state.route = route;
      delete state.uiPresented;
      delete state.uiApproved;
      // Changing scope reopens the planning decisions. Retain the Git base and decision history.
      for (const key of ['visualPending', 'visualBuilt', 'visualApproved', 'qaApproved', 'applyApproved', 'review', 'completed']) delete state[key];
      record({ step: 'explore', route });
      break;
    }
    case 'visual-select': {
      requireThat(state.route && getPlanning().ready, 'Сначала заверши Propose.');
      const { diagrams } = readInput();
      requireThat(Array.isArray(diagrams), 'Укажи diagrams или [] для текстового ревью.');
      const names = [...new Set(diagrams.map(name => string(name, 'название схемы')))];
      if (JSON.stringify(state.diagrams) === JSON.stringify(names)) break;
      rememberLegacyChoices();
      completedBuild = buildPath();
      if (state.route.tests) state.route = cleanRoute(state.route);
      state.diagrams = names;
      for (const key of ['visualPending', 'visualBuilt', 'visualApproved', 'qaApproved']) delete state[key];
      resetApply();
      record({ step: 'visual-select', diagrams: names });
      break;
    }
    case 'visual-start':
      need('visual-review');
      requireThat(state.diagrams, 'Сначала уточни выбор через visual-select.');
      checkDiagramSkill(root);
      completedBuild = buildPath();
      state.visualPending = {
        source,
        previousBundle: bundle.sha,
        ...(views.length ? { build: path.basename(fs.mkdtempSync(file('.visual-build-'))) } : {}),
      };
      break;
    case 'visual-present': {
      need('visual-review');
      requireThat(token === source && state.visualPending?.source === source, 'Исходники изменились. Вызови visual-start перед генерацией заново.');
      checkDiagramSkill(root);
      const build = buildPath();
      requireThat(!views.length || build, 'Вызови visual-start для Diagram Design.');
      const candidate = reviewPackage(change, activeViews(), Boolean(build));
      requireThat(candidate.sha, candidate.issue ?? 'Обнови HTML для показанной версии дизайна.');
      requireThat(candidate.sha !== (state.visualPending.previousBundle ?? state.visualPending.previousHtml), 'Обнови HTML для показанной версии дизайна.');
      if (candidate.drawings.length) {
        validateOfflineDiagrams(root, change, candidate.drawings);
        const directory = file('diagrams/views');
        fs.mkdirSync(directory, { recursive: true });
        requireThat(fs.realpathSync(directory) === path.join(fs.realpathSync(change), 'diagrams', 'views'), 'Каталог диаграмм должен находиться в change.');
        for (const drawing of candidate.drawings) write(file(drawing.path), drawing.content);
      }
      state.visualBuilt = hash([source, candidate.sha]);
      completedBuild = build;
      delete state.visualPending;
      break;
    }
    case 'visual-approve':
      need('visual-review');
      requireThat(state.diagrams, 'Сначала уточни выбор через visual-select.');
      checkDiagramSkill(root);
      requireThat(visual && state.visualBuilt === visual && token === visual, 'Сначала покажи актуальное HTML-ревью и получи решение по этой версии.');
      delete state.qaApproved;
      resetApply();
      delete state.uiPresented;
      delete state.uiApproved;
      state.visualApproved = visual;
      record({ step: 'visual-review', version: visual });
      break;
    case 'ui-present':
      need('ui-design');
      checkUiSkills(root, mode);
      requireThat(ui?.sha, ui?.issue ?? 'Подготовь ui/design.md и ui/prototype.html.');
      write(file(previewPath), ui.html);
      resetApply();
      delete state.qaApproved;
      delete state.uiApproved;
      state.uiPresented = ui.sha;
      break;
    case 'ui-approve':
      need('ui-design');
      checkUiSkills(root, mode);
      requireThat(presented && token === presented, 'Сначала покажи актуальный макет через ui-present.');
      state.uiApproved = presented;
      record({ step: 'ui-design', mode, version: presented });
      break;
    case 'test-select': {
      requireThat(uiApproved, 'Сначала согласуй макет UI.');
      requireThat(visual && state.visualApproved === visual && state.diagrams && getPlanning().ready, 'Сначала согласуй Visual Review.');
      const selected = selectChecks(readInput().tests);
      if (mode === 'full') requireThat(selected.some(check => check.kind === 'integration' && check.ui === true),
        'Для Full выбери интеграционный набор Playwright с ui: true или согласуй другой режим.');
      const tests = selected.map(check => check.id);
      const next = { tests, profile: tests.length ? profile : null };
      if (JSON.stringify(testing) === JSON.stringify(next)) break;
      state.testing = next;
      delete state.previousSelections;
      delete state.qaApproved;
      resetApply();
      record({ step: 'test-select', ...next });
      break;
    }
    case 'qa-approve':
      need('qa-plan');
      requireThat(qa && token === qa, 'Сначала покажи текущий QA Plan.');
      requireThat(!testing.tests.length || testing.profile === profile, 'Профиль изменился. Повтори test-select.');
      const cases = currentCases();
      if (mode) uiIds(cases);
      resetApply();
      state.qaApproved = qa;
      record({ step: 'qa-plan', version: qa });
      break;
    case 'apply-start': {
      need('plan');
      if (mode) checkUiSkills(root, mode);
      checkDiagramSkill(root);
      requireThat(token === apply, 'Задачи или согласованные артефакты изменились. Покажи их снова.');
      const { tests } = readInput({ tests: testing.tests });
      requireThat(JSON.stringify(tests) === JSON.stringify(testing.tests), 'Измени проверки через test-select и заново согласуй QA Plan.');
      if (state.route.regression) requireThat(loadProfile().some(check => check.regression), 'Нужны проверки для Regression.');
      const phases = getTasks().phases;
      if (phases.length > 1) {
        for (const phase of phases) {
          const selected = phaseTests(phase.id);
          if (mode === 'full' && phase.scenarios.some(id => id.startsWith('QA-UI-'))) {
            requireThat(selectChecks(selected).some(suite => suite.ui === true),
              'Добавь Playwright в проверки UI-фазы ' + phase.id);
          }
        }
      }
      resetApply();
      state.applyTests = tests;
      state.base ??= git('rev-parse', 'HEAD').trim();
      setDecisionTask(false);
      state.applyApproved = apply;
      record({ step: 'apply-approval', version: apply, tests: state.applyTests });
      break;
    }
    case 'test': {
      need('apply');
      if (mode) checkUiSkills(root, mode);
      const suites = selectChecks(phaseTests(token));
      requireThat(suites.length, 'Выбрана ручная приёмка. Проверь результат по QA Plan.');
      const codeSha = codeVersion(state.base);
      delete state.run;
      delete state.review;
      delete state.completed;
      write(stateFile, JSON.stringify(state, null, 2) + '\n');
      const run = runChecks(suites, { scope: 'test/' + id, phase: token, codeSha, profile, apply },
        () => codeSha === codeVersion(state.base) && profileVersion() === profile);
      const summary = file('testing/summary.json');
      write(summary, JSON.stringify(run, null, 2) + '\n');
      state.run = { passed: run.passed, phase: token, codeSha, apply, sha: fileHash(summary), output: run.output };
      record({ step: 'test', ...state.run });
      if (!run.passed) {
        console.error('Проверки не пройдены. См. ' + run.output + '/index.html');
        process.exitCode = 1;
      }
      break;
    }
    case 'code-snapshot': {
      need('apply');
      requireTasksReady(token);
      const codeSha = codeVersion(state.base);
      requireThat(freshTests(codeSha, token), 'Запусти flow test для текущей версии кода.');
      console.log(codeSha);
      return;
    }
    case 'report': {
      need('apply');
      const data = readInput();
      const phase = requireTasksReady(data.phase);
      requireThat(codeVersion(state.base) === token, 'Код изменился после передачи архитектору. Запусти ревью заново.');
      requireThat(freshTests(token, data.phase), 'Запусти flow test для текущей версии кода.');
      requireThat(!Object.hasOwn(data, 'checks'), 'Результаты берутся из flow test. Убери checks.');
      const checks = phaseTests(data.phase).length ? JSON.parse(fs.readFileSync(file('testing/summary.json'), 'utf8')).checks : [];
      const ids = mode ? uiIds(currentCases()).filter(id => !phase || phase.scenarios.includes(id)) : [];
      let uiSection = '';
      let screenSha;
      if (ids.length) {
        checkUiSkills(root, mode);
        const screens = mode === 'basic' ? [] : uiScreens(id, token, presented);
        if (screens.length) screenSha = hash(screens);
        uiSection = uiReport(data.ui, ids, mode, presented, escape, screens);
        requireThat(Array.isArray(data.findings), 'Ожидается массив findings архитектора.');
        data.findings = [...data.findings, ...data.ui.findings];
      }
      const report = phase ? 'architecture-review/phase-' + phase.id + '.html' : reportPath;
      const title = phase ? id + ' · Фаза ' + phase.title : id + ' · Итог';
      write(file(report), renderReport(data, checks, title, token, apply, uiSection));
      state.review = { phase: phase?.id, screenSha, uiVersion: ids.length ? presented : undefined, report, codeSha: token, reportSha: fileHash(file(report)), apply, findings: data.findings.length };
      state.completed = {};
      break;
    }
    case 'architecture-decision': {
      need('architecture-decision');
      requireThat(token === state.review.reportSha, 'Покажи разработчику актуальный HTML-отчёт.');
      const data = readInput();
      const { decision } = data;
      requireTasksReady(state.review.phase);
      if (state.review.uiVersion) checkUiSkills(root, mode);
      const labels = {
        approve: state.review.phase ? 'Принять фазу' : 'Завершить Apply',
        exception: 'Принять отклонение',
        code: 'Вернуться к реализации',
        design: 'Вернуться к дизайну',
      };
      requireThat(Object.hasOwn(labels, decision), 'Выбери approve, exception, code или design.');
      requireThat((decision !== 'approve' || state.review.findings === 0)
        && (decision !== 'exception' || state.review.findings > 0),
      'При отклонениях выбери исправление, пересмотр дизайна или exception с обоснованием.');
      const reason = decision === 'exception' ? string(data.reason, 'обоснование разработчика') : (typeof data.reason === 'string' ? data.reason.trim() : '');
      const report = state.review.phase ? 'architecture-review/phase-' + state.review.phase + '.html' : reportPath;
      const before = fs.readFileSync(file(report), 'utf8');
      const start = before.indexOf(decisionStart);
      const end = before.indexOf(decisionEnd);
      requireThat(start >= 0 && end > start, 'Сформируй HTML-отчёт заново.');
      const resolution = '<section class="decision"><h2>Решение разработчика</h2><p>' + labels[decision] + '</p>'
        + (reason ? '<p>' + escape(reason) + '</p>' : '') + '</section>';
      const html = before.slice(0, start) + resolution + before.slice(end + decisionEnd.length);
      write(file(report), html);
      record({ step: 'architecture-decision', phase: state.review.phase, decision, reason, codeSha: state.review.codeSha, reportSha: token });
      Object.assign(state.review, { decision, reportSha: fileHash(file(report)) });
      if (state.review.phase) {
        state.phases ??= {};
        const invalid = new Set([state.review.phase]);
        for (const phase of getTasks().phases) {
          if (phase.after.some(id => invalid.has(id))) invalid.add(phase.id);
        }
        for (const id of invalid) delete state.phases[id];
        state.phases[state.review.phase] = state.review;
      }
      if (decision === 'code') {
        delete state.run;
        if (!state.review.phase) delete state.phases;
      }
      if (decision === 'design') {
        completedBuild = buildPath();
        delete state.visualPending;
        delete state.visualBuilt;
        delete state.visualApproved;
        delete state.qaApproved;
        delete state.applyApproved;
      }
      break;
    }
    case 'apply-close':
      need('apply-close');
      setDecisionTask(true);
      break;
    case 'reopen-code':
      requireThat(['apply', 'apply-close', 'qaRecheck', 'regression', 'deploy', 'qaRun', 'done'].includes(stage()), 'Этот переход доступен после согласования задач Apply.');
      setDecisionTask(false);
      delete state.review;
      delete state.completed;
      delete state.run;
      delete state.phases;
      break;
    case 'qaRecheck': {
      need(action);
      const { results } = readInput();
      const report = recheckReport(currentCases(), results, state.review.codeSha);
      const reportFile = file(evidenceName(action));
      write(reportFile, report.contents);
      state.completed = {};
      record({ step: action, passed: report.passed, reportSha: fileHash(reportFile) });
      if (report.passed) state.completed.qaRecheck = { reportSha: fileHash(reportFile) };
      else {
        setDecisionTask(false);
        delete state.review;
        delete state.run;
        delete state.phases;
        process.exitCode = 1;
      }
      break;
    }
    case 'regression': {
      need(action);
      delete state.completed.regression;
      delete state.completed.deploy;
      delete state.completed.qaRun;
      write(stateFile, JSON.stringify(state, null, 2) + '\n');
      const result = regression(token);
      const report = file(evidenceName(action));
      write(report, JSON.stringify(result, null, 2) + '\n');
      state.completed.regression = { passed: result.passed, output: result.output, commit: token, reportSha: fileHash(report) };
      record({ step: action, ...state.completed.regression });
      break;
    }
    case 'deploy':
    case 'qaRun': {
      need(action);
      const result = readInput();
      requireThat(result.passed === true, 'Завершай этап после успешной проверки.');
      state.completed ??= {};
      if (action === 'deploy') {
        const commit = string(result.commit, 'Git-коммит сборки');
        requireReviewedCommit(commit);
        if (state.route.regression) requireThat(state.completed.regression.commit === commit, 'Нужен коммит из Regression.');
        const qaReport = file(evidenceName('qaRun'));
        state.completed.deploy = {
          commit,
          target: string(result.target, 'адрес стенда'),
          revision: string(result.revision, 'идентификатор сборки'),
          evidence: string(result.evidence, 'ссылку или ID прогона CI/CD'),
          previousQaReport: hasFile(qaReport) ? fileHash(qaReport) : null,
        };
        delete state.completed.qaRun;
      } else {
        const evidence = evidenceName(action);
        requireThat(hasFile(file(evidence)) && fs.readFileSync(file(evidence), 'utf8').trim(), 'Сначала запиши результаты в ' + evidence + '.');
        const reportSha = fileHash(file(evidence));
        if (action === 'qaRun') {
          const deployment = state.completed.deploy;
          requireThat(['commit', 'target', 'revision'].every(key => result[key] === deployment[key]), 'Результаты QA Run должны соответствовать ревизии и стенду Deploy.');
          requireThat(reportSha !== deployment.previousQaReport, 'Обнови qa-run.md по результатам прогона на текущем Deploy.');
        }
        state.completed[action] = { reportSha };
      }
      break;
    }
    default:
      throw new Error('Неизвестное действие: ' + action);
  }

  write(stateFile, JSON.stringify(state, null, 2) + '\n');
  if (completedBuild) fs.rmSync(file(completedBuild), { recursive: true, force: true });
  runChange(change, 'status');
}

try {
  run();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
