import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const manifests = new Map([
  ['pom.xml', 'Maven'], ['build.gradle', 'Gradle'], ['build.gradle.kts', 'Gradle'],
  ['pyproject.toml', 'Python'], ['requirements.txt', 'Python'], ['pytest.ini', 'pytest'],
  ['Cargo.toml', 'Cargo'], ['go.mod', 'Go'], ['package.json', 'Node.js'],
  ['Makefile', 'Make'], ['build.sbt', 'sbt'], ['Gemfile', 'Ruby'],
]);

// Inventory only. Build files are data, never a source of executable commands.
export function discover() {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  const modules = new Map();
  const ci = [];
  for (const file of new Set(files.split('\0'))) {
    if (!file || /^(openspec\/changes|\.openspec-artifacts|\.agents)\//.test(file)) continue;
    if (/^(\.github\/workflows\/.*\.ya?ml|\.gitlab-ci\.yml|Jenkinsfile)$/.test(file)) ci.push(file);
    const name = path.posix.basename(file);
    const tool = manifests.get(name) ?? (name.endsWith('.csproj') ? '.NET' : null);
    if (!tool) continue;
    const directory = path.posix.dirname(file);
    if (!modules.has(directory)) modules.set(directory, []);
    modules.get(directory).push({ file, tool });
  }
  const configured = profileVersion() ? JSON.parse(fs.readFileSync('openspec/testing.json', 'utf8')).modules : [];
  return {
    modules: Array.from(modules, ([directory, signals]) => ({ directory, signals })),
    ci,
    configured: configured.map(({ name, directory, stack, checks }) => ({
      name, directory, stack, checks: checks.map(({ kind, framework, regression }) => ({ kind, framework, regression })),
    })),
  };
}

export function profileVersion() {
  const file = 'openspec/testing.json';
  return fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
}

function checkCommand(command, label) {
  if (!Array.isArray(command) || !command.length || command.some(arg => typeof arg !== 'string' || !arg.trim())) {
    throw new Error('Нужен массив аргументов ' + label);
  }
}

export function loadProfile() {
  if (!profileVersion()) throw new Error('Подготовь openspec/testing.json для выбранных проверок.');
  const { modules } = JSON.parse(fs.readFileSync('openspec/testing.json', 'utf8'));
  if (!Array.isArray(modules) || !modules.length) throw new Error('Укажи modules в openspec/testing.json.');
  const checks = [];
  const names = new Set();
  for (const module of modules) {
    const { name, directory, checks: suites } = module;
    if (typeof name !== 'string' || !/^[\w-][\w.-]*$/.test(name) || names.has(name) || !Array.isArray(suites) || !suites.length) {
      throw new Error('Нужны уникальные имена модулей и непустые checks.');
    }
    names.add(name);
    if (typeof directory !== 'string' || !directory || path.isAbsolute(directory)
        || directory.split(/[\\/]/).includes('..') || path.resolve(directory) !== fs.realpathSync(directory)
        || path.isAbsolute(path.relative(process.cwd(), path.resolve(directory)))
        || !fs.statSync(directory).isDirectory()) throw new Error('Проверь каталог модуля ' + name);
    for (const suite of suites) {
      const id = name + '/' + suite.kind;
      if (!['unit', 'integration', 'mutation'].includes(suite.kind) || checks.some(item => item.id === id)
          || typeof suite.framework !== 'string' || !suite.framework.trim()
          || typeof suite.regression !== 'boolean') throw new Error('Проверь описание ' + id);
      if (suite.ui !== undefined && (typeof suite.ui !== 'boolean'
          || (suite.ui && (suite.kind !== 'integration' || !/\bplaywright\b/i.test(suite.framework))))) {
        throw new Error('Маркер ui: true требует integration и Playwright в framework для ' + id);
      }
      checkCommand(suite.command, id);
      const mutation = suite.kind === 'mutation';
      if (mutation) checkCommand(suite.baseline, id + ' baseline');
      const formats = mutation ? ['stryker', 'json'] : ['tap', 'json'];
      if (!formats.includes(suite.format) || (mutation && !['tap', 'json'].includes(suite.baselineFormat))) {
        throw new Error('Проверь формат результатов ' + id);
      }
      checks.push({ ...suite, directory, id });
    }
  }
  return checks;
}

export function selectChecks(selection) {
  if (!Array.isArray(selection) || selection.some(id => typeof id !== 'string')) {
    throw new Error('Укажи tests со списком проверок или [] для ручной приёмки.');
  }
  if (!selection.length) return [];
  const all = loadProfile();
  const selected = new Set();
  for (const id of selection) {
    const matches = all.filter(suite => suite.id === id || suite.kind === id);
    if (matches.length !== 1) throw new Error('Уточни проверку в формате модуль/вид: ' + id);
    selected.add(matches[0].id);
  }
  return all.filter(check => selected.has(check.id));
}
