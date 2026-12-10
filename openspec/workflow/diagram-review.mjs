import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const visualPath = 'diagrams/index.html';
const packagePath = '.agents/skills/diagram-design';
const qwenPath = '.qwen/skills/diagram-design';
const pinUrl = new URL('./diagram-design.lock.json', import.meta.url);

function digest(content) {
  return createHash('sha256').update(content).digest('hex');
}

export function fingerprintDiagramSkill(folder) {
  const files = [];
  function visit(relative) {
    for (const entry of fs.readdirSync(path.join(folder, relative), { withFileTypes: true })) {
      const file = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) files.push(file);
      else throw new Error('В комплекте Diagram Design найден не обычный файл: ' + file);
    }
  }
  visit('');
  return digest(JSON.stringify(files.sort().map(file => [file, digest(fs.readFileSync(path.join(folder, file)))])));
}

export function checkDiagramSkill(root) {
  const pin = JSON.parse(fs.readFileSync(pinUrl, 'utf8'));
  const directory = path.join(root, packagePath);
  if (!fs.statSync(path.join(directory, 'SKILL.md'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Установи комплектный Diagram Design в ' + packagePath + ' по README.');
  }
  if (fingerprintDiagramSkill(directory) !== pin.sha256) {
    throw new Error('Комплект Diagram Design изменён или неполон. Восстанови ' + packagePath + ' из ветки установки.');
  }
  const override = path.join(root, qwenPath);
  const localOverride = fs.lstatSync(override, { throwIfNoEntry: false });
  if (localOverride && (!fs.statSync(override, { throwIfNoEntry: false })?.isDirectory()
      || (fs.realpathSync(override) !== fs.realpathSync(directory) && fingerprintDiagramSkill(override) !== pin.sha256))) {
    throw new Error('Qwen отдаёт приоритет другой копии Diagram Design в ' + qwenPath + '. Согласуй её с комплектом по README.');
  }
  return { name: 'diagram-design', path: (localOverride ? qwenPath : packagePath) + '/SKILL.md', revision: pin.commit };
}

export function diagramViews(names = [], build) {
  return names.map((name, index) => {
    const filename = 'view-' + String(index + 1).padStart(2, '0') + '.html';
    return {
      name,
      path: 'diagrams/views/' + filename,
      ...(build ? { draft: build + '/' + filename } : {}),
    };
  });
}

function localHtml(change, file) {
  const full = path.join(change, file);
  const stat = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size === 0 || fs.realpathSync(full) !== path.join(fs.realpathSync(change), file)) return null;
  return fs.readFileSync(full);
}

export function reviewPackage(change, views, useDraft = false) {
  const index = localHtml(change, visualPath);
  if (!index) return { issue: 'Нужен локальный HTML ' + visualPath + '.' };
  const links = new Set(Array.from(index.toString('utf8').matchAll(/<a\b[^>]*\s+href\s*=\s*(["'])(.*?)\1/gi), match => match[2]));
  const expectedLinks = new Set(views.map(view => path.posix.relative('diagrams', view.path)));
  const unselectedLink = [...links].find(link => /^(?:\.\/)?views\//.test(link) && !expectedLinks.has(link));
  if (unselectedLink) return { issue: 'Лишняя ссылка на рисунок в ' + visualPath + ': ' + unselectedLink };
  const drawings = [];
  for (const view of views) {
    const content = localHtml(change, useDraft ? view.draft : view.path);
    if (!content) return { issue: 'Нужен локальный HTML для «' + view.name + '»: ' + (useDraft ? view.draft : view.path) };
    if (!links.has(path.posix.relative('diagrams', view.path))) return { issue: 'Добавь в ' + visualPath + ' ссылку на ' + view.path };
    drawings.push({ ...view, content });
  }
  const indexSha = digest(index);
  return {
    sha: views.length
      ? digest(JSON.stringify(['diagram-design-v1', indexSha, ...drawings.map(view => [view.name, view.path, digest(view.content)])]))
      : indexSha,
    drawings,
  };
}

export function validateOfflineDiagrams(root, change, drawings) {
  const checker = path.join(root, packagePath, 'scripts', 'self_check.py');
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const result = spawnSync(python, ['-B', checker, '--offline', ...drawings.map(view => path.join(change, view.draft))], {
    cwd: root, encoding: 'utf8',
  });
  if (result.error) throw new Error('Для проверки Diagram Design понадобится ' + python + ': ' + result.error.message);
  if (result.status !== 0) throw new Error('Diagram Design отклонил HTML.\n' + (result.stdout || result.stderr).trim());
}
