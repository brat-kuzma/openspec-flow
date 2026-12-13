import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

export function parseResult(format, raw, mutation = false) {
  if (format === 'tap') {
    const count = key => Number(raw.match(new RegExp('^# ' + key + ' (\\d+)\\r?$', 'm'))?.[1]);
    const total = count('tests');
    const passed = count('pass');
    if (!passed || passed !== total || count('fail') !== 0 || /^(?:not ok |Bail out!)/m.test(raw)) {
      throw new Error('TAP: нет выполненных тестов, есть пропуски или ошибки.');
    }
    return { passed, total };
  }
  const data = JSON.parse(raw);
  if (format === 'stryker') {
    const mutants = Object.values(data.files).flatMap(file => file.mutants);
    const killed = mutants.filter(item => item.status === 'Killed').length;
    const survived = mutants.filter(item => ['Survived', 'NoCoverage'].includes(item.status)).length;
    const errors = mutants.filter(item => !['Killed', 'Survived', 'NoCoverage', 'Ignored'].includes(item.status)).length;
    return mutationResult(killed, survived, errors);
  }
  if (mutation) return mutationResult(data.killed, data.survived, data.errors);
  if (!Number.isSafeInteger(data.passed) || data.passed < 1 || data.failed !== 0 || data.skipped !== 0) {
    throw new Error('JSON: нет выполненных тестов, есть пропуски или ошибки.');
  }
  return { passed: data.passed, total: data.passed };
}

function mutationResult(killed, survived, errors) {
  if (!Number.isSafeInteger(killed) || killed < 1 || survived !== 0 || errors !== 0) {
    throw new Error('Проверь мутации. Обнаружено ' + killed + ', выжило или без покрытия ' + survived + ', ошибок ' + errors + '.');
  }
  return { killed, survived, errors };
}

function isolatedCopy() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-mutants-'));
  try {
    const names = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z', '--', '.',
      ':(exclude)openspec/changes', ':(exclude).openspec-artifacts'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    for (const name of new Set(names.split('\0').filter(Boolean))) {
      const stat = fs.lstatSync(name, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isFile() || fs.realpathSync(name) !== path.resolve(name)) {
        throw new Error('Для мутаций нужна обычная копия файла: ' + name);
      }
      const target = path.join(temp, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(name, target);
    }
    return temp;
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw error;
  }
}

function execute(command, cwd, out, format, mutation = false) {
  fs.mkdirSync(out, { recursive: true });
  const resultFile = path.join(out, format === 'tap' ? 'result.tap' : 'result.json');
  const args = command.map(arg => arg.replaceAll('{out}', () => out).replaceAll('{result}', () => resultFile));
  const stdout = fs.openSync(path.join(out, 'stdout.log'), 'wx');
  const stderr = fs.openSync(path.join(out, 'stderr.log'), 'wx');
  try {
    const env = { ...process.env, FLOW_REPORT: resultFile, FLOW_OUTPUT: out };
    // A nested Node test process must start its own runner and reporters.
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(args[0], args.slice(1), {
      cwd, shell: false, stdio: ['ignore', stdout, stderr],
      env,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Код завершения ' + (result.signal ?? result.status) + '. См. stderr.log и stdout.log.');
  } finally {
    fs.closeSync(stdout);
    fs.closeSync(stderr);
  }
  if (!fs.lstatSync(resultFile, { throwIfNoEntry: false })?.isFile() || fs.realpathSync(resultFile) !== resultFile) {
    throw new Error('Отсутствует новый отчёт ' + path.basename(resultFile));
  }
  return parseResult(format, fs.readFileSync(resultFile, 'utf8'), mutation);
}

function runSuite(suite, out) {
  if (suite.kind !== 'mutation') return execute(suite.command, suite.directory, out, suite.format);
  const copy = isolatedCopy();
  try {
    const cwd = path.join(copy, suite.directory);
    const baseline = execute(suite.baseline, cwd, path.join(out, 'baseline'), suite.baselineFormat);
    const mutations = execute(suite.command, cwd, out, suite.format, true);
    return { baseline, ...mutations };
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

function escape(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function renderResults(run) {
  const details = run.checks.map(check => '<section><h2>' + escape(check.id) + ' · ' + escape(check.framework)
    + '</h2><p>' + (check.passed ? 'Пройдено' : 'Ошибка') + '</p><pre>' + escape(check.error ?? JSON.stringify(check.result, null, 2))
    + '</pre><p>Команда</p><pre>' + escape(JSON.stringify(check.command)) + '</pre><p>Артефакты · ' + escape(check.path) + '</p></section>');
  return '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>OpenSpecFlow · ' + escape(run.scope) + '</title><style>body{max-width:760px;margin:40px auto;padding:0 20px;'
    + 'font:16px/1.5 system-ui;color:#172e28;overflow-wrap:anywhere}pre{white-space:pre-wrap}section{border-top:1px solid #abc}</style>'
    + '<h1>' + escape(run.scope) + ' · ' + (run.passed ? 'Пройдено' : 'Ошибка') + '</h1><p>Код · ' + escape(run.commit ?? run.codeSha)
    + '</p><p>Профиль · ' + escape(run.profile) + '</p><p>Прогон · ' + escape(run.id) + '</p>'
    + (run.error ? '<p>' + escape(run.error) + '</p>' : '') + details.join('') + '</html>\n';
}

export function runChecks(suites, context, isCurrent) {
  if (!suites.length) throw new Error('Набор проверок пуст.');
  const id = randomUUID();
  const output = path.join('.openspec-artifacts', context.scope, id);
  const directory = path.resolve(output);
  fs.mkdirSync(directory, { recursive: true });
  if (fs.realpathSync(directory) !== directory) throw new Error('Проверь путь .openspec-artifacts.');
  const run = { ...context, id, date: new Date().toISOString(), output, checks: [] };
  // Mutations start only after all regular suites have passed.
  const ordered = [...suites].sort((a, b) => Number(a.kind === 'mutation') - Number(b.kind === 'mutation'));
  for (const suite of ordered) {
    const check = { id: suite.id, framework: suite.framework, command: suite.command,
      baseline: suite.baseline, path: path.posix.join(output, suite.id), passed: false };
    run.checks.push(check);
    if (suite.kind === 'mutation' && run.checks.some(other => other !== check && !other.passed)) {
      check.error = 'Сначала нужны успешные базовые проверки.';
      continue;
    }
    try {
      check.result = runSuite(suite, path.join(directory, suite.id));
      check.passed = true;
    } catch (error) {
      check.error = error.message;
    }
  }
  try {
    if (!isCurrent()) run.error = 'Исходники или профиль изменились во время прогона.';
  } catch (error) {
    run.error = error.message;
  }
  run.passed = !run.error && run.checks.every(check => check.passed);
  fs.writeFileSync(path.join(directory, 'summary.json'), JSON.stringify(run, null, 2) + '\n');
  fs.writeFileSync(path.join(directory, 'index.html'), renderResults(run));
  return run;
}
