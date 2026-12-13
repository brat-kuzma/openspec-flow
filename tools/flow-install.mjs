// Run from the target Git root. Only register writes to the user's Qwen directory.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkDiagramSkill, fingerprintDiagramSkill } from '../openspec/workflow/diagram-review.mjs';
import { checkUiSkills } from '../openspec/workflow/ui.mjs';

const source = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const skill = 'openspec-flow-install';
const skills = ['openspec-flow', 'diagram-design', 'impeccable', 'webapp-testing'];
const folders = ['openspec/schemas/visual-review', 'openspec/workflow', ...skills.map(s => '.agents/skills/' + s)];
const agents = ['.qwen/agents/openspec-architect.md', '.qwen/agents/openspec-ui-reviewer.md'];
const sha = data => createHash('sha256').update(data).digest('hex');
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });

// Check each ancestor, including dangling links, before descending or creating files.
function local(root, relative) {
  let current = root;
  for (const part of relative.split('/')) {
    if (!part || part === '..' || part === '.' || /[\\:\x00-\x1f]/.test(part)) throw Error('Invalid path');
    current = path.join(current, part);
    if (stat(current)?.isSymbolicLink()) throw Error('Ссылка в пути ' + relative);
  }
  return current;
}

function register() {
  const home = fs.realpathSync(os.homedir());
  const dir = local(home, '.qwen/skills/' + skill);
  const target = local(dir, 'SKILL.md');
  const template = fs.readFileSync(local(source, '.agents/skills/' + skill + '/SKILL.md'), 'utf8');
  const body = template.replace('<!-- FLOW_SOURCE -->', () => 'Путь к локальному комплекту в формате JSON — ' + JSON.stringify(source));
  if (stat(target)?.isFile() && fs.readFileSync(target, 'utf8') === body) return { registered: target, changed: false };
  if (stat(dir)) throw Error('Уже есть ' + dir + '. Сохрани прежнюю версию отдельно перед заменой.');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(target, body, { flag: 'wx' });
  return { registered: target, changed: true };
}

function list(root, relative) {
  const entry = local(root, relative);
  const info = stat(entry);
  if (!info) return [];
  if (info.isFile()) return [relative];
  if (!info.isDirectory()) throw Error('Необычный тип файла ' + relative);
  return fs.readdirSync(entry).sort().flatMap(name => list(root, relative + '/' + name));
}

function packageFiles() {
  checkDiagramSkill(source);
  checkUiSkills(source, 'basic');
  const ui = JSON.parse(fs.readFileSync(local(source, 'openspec/workflow/ui-skills.lock.json')));
  const web = local(source, '.agents/skills/webapp-testing');
  if (fingerprintDiagramSkill(web) !== ui.skills['webapp-testing'].sha256) throw Error('Изменён webapp-testing.');
  // Unpinned product files are enumerated explicitly. An extra local file in
  // the source checkout must never silently become part of the target.
  const paths = [
    ...['LICENSE', 'schema.yaml', 'templates/design.md', 'templates/diagrams.html',
      'templates/proposal.md', 'templates/spec.md', 'templates/tasks.md']
      .map(name => 'openspec/schemas/visual-review/' + name),
    ...['diagram-design.lock.json', 'diagram-review.mjs', 'flow.mjs', 'plan.mjs',
      'testing/guide.md', 'testing/profile.mjs', 'testing/run.mjs', 'testing/stryker.config.mjs',
      'ui-skills.lock.json', 'ui.mjs'].map(name => 'openspec/workflow/' + name),
    '.agents/skills/openspec-flow/SKILL.md', '.agents/skills/openspec-flow/ui.md',
    ...skills.slice(1).flatMap(name => list(source, '.agents/skills/' + name)),
    ...agents,
  ];
  const files = new Map(paths.map(name => [name, fs.readFileSync(local(source, name))]));
  return files;
}

function inspect(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  if (fs.realpathSync(git('rev-parse', '--show-toplevel')) !== root) throw Error('Запусти из корня целевого Git-проекта.');
  const head = git('rev-parse', '--verify', 'HEAD');
  const within = (a, b) => a === b || a.startsWith(b + path.sep);
  if (within(root, source) || within(source, root)) throw Error('Источник и целевой проект должны находиться в разных каталогах.');
  const files = packageFiles();
  const create = [], conflicts = [];
  for (const folder of folders) {
    for (const existing of list(root, folder)) if (!files.has(existing)) conflicts.push(existing);
  }
  for (const name of skills) {
    const override = '.qwen/skills/' + name;
    const entry = path.join(local(root, '.qwen/skills'), name);
    if (stat(entry) && (!fs.existsSync(entry) || fs.realpathSync(entry) !== local(root, '.agents/skills/' + name))) {
      conflicts.push(override);
    }
  }
  for (const [name, data] of files) {
    const file = local(root, name);
    const info = stat(file);
    if (!info) create.push(name);
    else if (!info.isFile() || !data.equals(fs.readFileSync(file))) conflicts.push(name);
  }
  const hashes = [...files].map(([name, data]) => [name, sha(data)]);
  const version = sha(JSON.stringify([root, head, hashes, create, conflicts]));
  return { files, plan: { version, create, conflicts, total: files.size } };
}

function run([action, version, ...extra]) {
  if (action === 'register' && !version) return register();
  if (extra.length || !(action === 'plan' && !version || action === 'apply' && version)) {
    throw Error('node tools/flow-install.mjs register | plan | apply <version>');
  }
  const root = fs.realpathSync(process.cwd());
  const { files, plan } = inspect(root);
  if (action === 'plan') {
    const components = [...folders, ...agents].map(name => ({
      name, add: plan.create.filter(file => file === name || file.startsWith(name + '/')).length,
    }));
    return { version: plan.version, total: plan.total, add: plan.create.length, components, conflicts: plan.conflicts };
  }
  if (plan.conflicts.length) throw Error('Конфликт файлов. Проверь plan.');
  if (version !== plan.version) throw Error('План изменился. Повтори plan и согласование.');
  // Never replace a file. An interrupted copy is resumable with a fresh plan.
  for (const name of plan.create) {
    const target = local(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, files.get(name), { flag: 'wx' });
  }
  return { added: plan.create.length, total: plan.total };
}

try {
  console.log(JSON.stringify(run(process.argv.slice(2)), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
