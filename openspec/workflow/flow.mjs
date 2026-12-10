import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { checkDiagramSkill, diagramViews, reviewPackage, validateOfflineDiagrams } from './diagram-review.mjs';

const [id, action, token, ...extra] = process.argv.slice(2);
const root = process.cwd();
const phaseKeys = ['qaPlan', 'qaRecheck', 'deploy', 'qaRun'];
const testKinds = ['unit', 'integration', 'mutation'];
const planningFiles = ['proposal.md', 'design.md', 'tasks.md'];
const planningArtifacts = ['proposal', 'specs', 'design', 'tasks'];
const codeScope = ['--', '.', ':(exclude)openspec/changes'];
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
  requireThat(Array.isArray(data.diagrams) && data.diagrams.every(name => typeof name === 'string' && name.trim()), 'diagrams должен содержать названия диаграмм.');
  requireThat(phaseKeys.every(key => typeof data[key] === 'boolean'), 'Укажи true или false для QA Plan, QA Recheck, Deploy и QA Run.');
  requireThat(!data.qaRecheck || data.qaPlan, 'Для QA Recheck нужен QA Plan.');
  requireThat(!data.qaRun || data.deploy, 'Для QA Run нужен Deploy.');
  return {
    complexity: string(data.complexity, 'сложность'),
    diagrams: [...new Set(data.diagrams.map(name => name.trim()))],
    tests: cleanTests(data.tests),
    ...Object.fromEntries(phaseKeys.map(key => [key, data[key]])),
  };
}

function cleanTests(tests) {
  requireThat(Array.isArray(tests) && tests.every(kind => testKinds.includes(kind)), 'tests допускает unit, integration и mutation.');
  return [...new Set(tests)];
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

function checkedEvidence(tests, results) {
  if (tests.length === 0 && results === undefined) return [];
  requireThat(Array.isArray(results) && results.length === tests.length, 'Нужны результаты выбранных проверок: ' + tests.join(', ') + '.');
  return tests.map(kind => {
    const matches = results.filter(result => result?.kind === kind);
    requireThat(matches.length === 1 && matches[0].passed === true, 'Нужен успешный результат проверки ' + kind + '.');
    return { kind, evidence: string(matches[0].evidence, 'команду и результат ' + kind) };
  });
}

function escape(text) {
  return String(text).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function renderReport(data, checks) {
  const summary = string(data.summary, 'вывод архитектора');
  requireThat(Array.isArray(data.findings), 'Ожидается массив findings.');
  const findings = data.findings.map(item => {
    const fields = ['location', 'principle', 'impact', 'recommendation'];
    const [location, principle, impact, recommendation] = fields.map(key => escape(string(item?.[key], key)));
    return '<li><h3>' + location + '</h3><dl><dt>Принцип или решение</dt><dd>' + principle
      + '</dd><dt>Последствия</dt><dd>' + impact + '</dd><dt>Рекомендация архитектора</dt><dd>' + recommendation + '</dd></dl></li>';
  });
  const tests = checks.map(check => '<li>' + escape(check.kind) + ' · ' + escape(check.evidence) + '</li>');
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Архитектурное ревью · ${escape(id)}</title>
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
  <p>${escape(id)}</p>
  <section><h2>Заключение</h2><p>${escape(summary)}</p></section>
  ${tests.length ? '<section><h2>Результаты проверок</h2><ul>' + tests.join('') + '</ul></section>' : ''}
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
  if (id === 'check-diagram-skill' && !action) {
    console.log(JSON.stringify(checkDiagramSkill(root), null, 2));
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

function runChange(change) {
  const file = name => path.join(change, name);
  const stateFile = file('workflow.json');
  const state = hasFile(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
  const hasPlanning = planningFiles.every(name => hasFile(file(name)));
  const source = hasPlanning ? hash([
    fileHash(file('proposal.md')), fileHash(file('design.md')), fileHash(file('.openspec.yaml')),
    ...collectSpecs(file('specs')).map(spec => [path.relative(change, spec), fileHash(spec)]),
  ]) : null;
  const views = diagramViews(state.route?.diagrams);
  const bundle = reviewPackage(change, views);
  const visual = source && bundle.sha ? hash([source, bundle.sha]) : null;
  const qa = visual && hasFile(file('qa-plan.md')) ? hash([visual, fileHash(file('qa-plan.md'))]) : null;
  const taskLines = hasPlanning ? fs.readFileSync(file('tasks.md'), 'utf8').split('\n') : [];
  const taskPlan = taskLines.map(line => line.replace(checkbox, '$1 $2')).join('\n');
  const apply = visual ? hash([visual, taskPlan, state.route?.qaPlan ? qa : null, state.route]) : null;
  let planning;
  let taskState;
  let completedBuild;

  function buildPath() {
    const build = state.visualPending?.build;
    requireThat(!build || /^\.visual-build-[a-zA-Z0-9]{6}$/.test(build), 'Ожидался каталог сборки от visual-start.');
    return build;
  }

  function activeViews() {
    return diagramViews(state.route?.diagrams, state.visualPending?.source === source ? buildPath() : undefined);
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
    taskState = { decision: marked[0], pending: tasks.slice(0, -1).filter(task => !task.done) };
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

  function requireTasksReady() {
    const { decision, pending } = getTasks();
    requireThat(pending.length === 0, 'Есть незакрытые задачи реализации: ' + pending.map(task => task.description).join(', '));
    requireThat(!decision.done, 'Открой финальную задачу до нового решения разработчика.');
  }

  function record(event) {
    state.history ??= [];
    state.history.push({ ...event, date: new Date().toISOString() });
  }

  function stage() {
    if (!state.route) return 'explore';
    if (!getPlanning().ready) return 'propose';
    if (!visual || state.visualBuilt !== visual || state.visualApproved !== visual) return 'visual-review';
    if (state.route.qaPlan && (!qa || state.qaApproved !== qa)) return 'qa-plan';
    if (state.applyApproved !== apply) return 'apply-approval';
    const { decision, pending } = getTasks();
    if (pending.length) return 'apply';
    const review = state.review;
    if (!review || !hasFile(file(reportPath)) || fileHash(file(reportPath)) !== review.reportSha
        || codeVersion(state.base) !== review.codeSha || review.apply !== apply) return 'apply';
    if (!review.decision) return 'architecture-decision';
    if (review.decision === 'code' || review.decision === 'design') return 'apply';
    if (!decision.done) return 'apply-close';
    if (state.route.qaRecheck && !currentEvidence('qaRecheck')) return 'qaRecheck';
    if (state.route.deploy && !state.completed?.deploy?.commit) return 'deploy';
    if (state.route.qaRun && !currentEvidence('qaRun')) return 'qaRun';
    return 'done';
  }

  function evidenceName(step) {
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

  switch (action) {
    case 'status':
      console.log(JSON.stringify({
        stage: stage(),
        planningIssues: planning?.ready === false ? planning.issues : undefined,
        route: state.route,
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
      if (JSON.stringify(route) === JSON.stringify(state.route)) return;
      checkDiagramSkill(root);
      completedBuild = buildPath();
      state.route = route;
      // Changing scope reopens the planning decisions. Retain the Git base and decision history.
      for (const key of ['visualPending', 'visualBuilt', 'visualApproved', 'qaApproved', 'applyApproved', 'review', 'completed']) delete state[key];
      record({ step: 'explore', route });
      break;
    }
    case 'visual-start':
      need('visual-review');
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
      checkDiagramSkill(root);
      requireThat(visual && state.visualBuilt === visual && token === visual, 'Сначала покажи актуальное HTML-ревью и получи решение по этой версии.');
      state.visualApproved = visual;
      record({ step: 'visual-review', version: visual });
      break;
    case 'qa-approve':
      need('qa-plan');
      requireThat(qa && token === qa, 'Сначала покажи текущий QA Plan.');
      state.qaApproved = qa;
      record({ step: 'qa-plan', version: qa });
      break;
    case 'apply-start': {
      need('apply-approval');
      checkDiagramSkill(root);
      requireThat(token === apply, 'Задачи или согласованные артефакты изменились. Покажи их снова.');
      const { tests } = readInput({ tests: state.route.tests });
      state.applyTests = cleanTests(tests);
      state.base ??= git('rev-parse', 'HEAD').trim();
      setDecisionTask(false);
      state.applyApproved = apply;
      record({ step: 'apply-approval', version: apply, tests: state.applyTests });
      break;
    }
    case 'code-snapshot':
      need('apply');
      requireTasksReady();
      console.log(codeVersion(state.base));
      return;
    case 'report': {
      need('apply');
      requireTasksReady();
      requireThat(codeVersion(state.base) === token, 'Код изменился после передачи архитектору. Запусти ревью заново.');
      const data = readInput();
      const html = renderReport(data, checkedEvidence(state.applyTests, data.checks));
      write(file(reportPath), html);
      state.review = { codeSha: token, reportSha: fileHash(file(reportPath)), apply, findings: data.findings.length };
      state.completed = {};
      break;
    }
    case 'architecture-decision': {
      need('architecture-decision');
      requireThat(token === state.review.reportSha, 'Покажи разработчику актуальный HTML-отчёт.');
      const data = readInput();
      const { decision } = data;
      const labels = {
        approve: 'Завершить Apply',
        exception: 'Принять отклонение',
        code: 'Вернуться к реализации',
        design: 'Вернуться к дизайну',
      };
      requireThat(Object.hasOwn(labels, decision), 'Выбери approve, exception, code или design.');
      requireThat((decision !== 'approve' || state.review.findings === 0)
        && (decision !== 'exception' || state.review.findings > 0),
      'При отклонениях выбери исправление, пересмотр дизайна или exception с обоснованием.');
      const reason = decision === 'exception' ? string(data.reason, 'обоснование разработчика') : (typeof data.reason === 'string' ? data.reason.trim() : '');
      const before = fs.readFileSync(file(reportPath), 'utf8');
      const start = before.indexOf(decisionStart);
      const end = before.indexOf(decisionEnd);
      requireThat(start >= 0 && end > start, 'Сформируй HTML-отчёт заново.');
      const resolution = '<section class="decision"><h2>Решение разработчика</h2><p>' + labels[decision] + '</p>'
        + (reason ? '<p>' + escape(reason) + '</p>' : '') + '</section>';
      const html = before.slice(0, start) + resolution + before.slice(end + decisionEnd.length);
      write(file(reportPath), html);
      record({ step: 'architecture-decision', decision, reason, codeSha: state.review.codeSha, reportSha: token });
      Object.assign(state.review, { decision, reportSha: fileHash(file(reportPath)) });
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
      requireThat(['apply', 'apply-close', 'qaRecheck', 'deploy', 'qaRun', 'done'].includes(stage()), 'Этот переход доступен после согласования задач Apply.');
      setDecisionTask(false);
      delete state.review;
      delete state.completed;
      break;
    case 'qaRecheck':
    case 'deploy':
    case 'qaRun': {
      need(action);
      const result = readInput();
      requireThat(result.passed === true, 'Завершай этап после успешной проверки.');
      state.completed ??= {};
      if (action === 'deploy') {
        const commit = string(result.commit, 'Git-коммит сборки');
        requireReviewedCommit(commit);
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
  console.log(JSON.stringify({ stage: stage(), visualSource: state.visualPending?.source, visualViews: activeViews(), visual: state.visualBuilt, review: state.review }, null, 2));
}

try {
  run();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
