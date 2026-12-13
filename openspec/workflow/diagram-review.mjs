import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const visualPath = 'diagrams/index.html';
const packagePath = '.agents/skills/diagram-design';
const qwenPath = '.qwen/skills/diagram-design';
const pinUrl = new URL('./diagram-design.lock.json', import.meta.url);
const pin = JSON.parse(fs.readFileSync(pinUrl, 'utf8'));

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

export function checkDiagramSkill(root, extension) {
  const directory = path.join(root, packagePath);
  if (!fs.statSync(path.join(directory, 'SKILL.md'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Установи комплектный Diagram Design в ' + packagePath + ' по README.');
  }
  if (fs.realpathSync(directory) !== path.join(fs.realpathSync(root), packagePath) || fingerprintDiagramSkill(directory) !== pin.sha256) {
    throw new Error('Комплект Diagram Design изменён или неполон. Восстанови ' + packagePath + ' из ветки установки.');
  }
  const override = path.join(root, qwenPath);
  const localOverride = fs.lstatSync(override, { throwIfNoEntry: false });
  if (localOverride && (!fs.statSync(override, { throwIfNoEntry: false })?.isDirectory()
      || fs.realpathSync(override) !== fs.realpathSync(directory))) {
    throw new Error('Qwen отдаёт приоритет другой копии Diagram Design в ' + qwenPath + '. Согласуй её с комплектом по README.');
  }
  const result = { name: 'diagram-design', path: (localOverride ? qwenPath : packagePath) + '/SKILL.md', revision: pin.commit, edition: pin.edition };
  if (extension !== undefined) {
    if (!['browser', 'mcp'].includes(extension)) throw new Error('Ожидается browser или mcp.');
    const relative = 'openspec/extensions/diagram-' + extension;
    const module = path.join(root, relative);
    if (!fs.lstatSync(module, { throwIfNoEntry: false })?.isDirectory() ||
        fs.realpathSync(module) !== path.join(fs.realpathSync(root), relative) ||
        fingerprintDiagramSkill(module) !== pin.extensions[extension]) {
      throw new Error('Проверь комплект ' + relative + ' по docs/dependencies.md.');
    }
    result.extension = relative;
  }
  return result;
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
  // The index is authored separately from the checked Diagram Design pages.
  // Limit it to a static table of contents, also for text-only reviews.
  const source = index.toString('utf8');
  const links = new Set();
  const expectedLinks = new Set(views.map(view => path.posix.relative('diagrams', view.path)));
  const remaining = source.replace(/(<a\b[^>]*?\s+)href\s*=\s*(["'])(.*?)\2/gi, (_, prefix, quote, link) => {
    links.add(link);
    return prefix;
  });
  const localAnchor = /^#[\p{L}\p{N}_.:-]+$/u;
  const localSource = /^\.\.\/(?:proposal|design|tasks|qa-plan|specs\/[a-zA-Z0-9_-]+\/spec)\.md(?:#[\p{L}\p{N}_.:-]+)?$/u;
  const unselectedLink = [...links].find(link => !expectedLinks.has(link) && !localAnchor.test(link) && !localSource.test(link));
  if (unselectedLink !== undefined) return { issue: 'Лишняя ссылка в ' + visualPath };
  if (/<\s*(script|iframe|object|embed|link|base|form|meta\s+[^>]*http-equiv|svg|math)\b|[\s/](?:on\w+|src|href|action|poster|srcset|ping|background|data)\s*=|@import|\burl\s*\(/i.test(remaining)) {
    return { issue: 'Оглавление должно быть статическим, без скриптов и внешних ресурсов.' };
  }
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
      ? digest(JSON.stringify(['diagram-design-v2', pin.sha256, indexSha, ...drawings.map(view => [view.name, view.path, digest(view.content)])]))
      : indexSha,
    drawings,
  };
}

export function validateOfflineDiagrams(root, change, drawings) {
  const python = process.platform === 'win32' ? 'python' : 'python3';
  // Check a private copy of the exact buffers that will be published.
  const snapshot = fs.mkdtempSync(path.join(change, '.visual-build-'));
  try {
    const files = drawings.map(view => {
      const file = path.join(snapshot, path.basename(view.path));
      fs.writeFileSync(file, view.content, { flag: 'wx' });
      return file;
    });
    for (const [script, flags] of [['self_check.py', ['--offline']], ['verify_geometry.py', []]]) {
      const checker = path.join(root, packagePath, 'scripts', script);
      const result = spawnSync(python, ['-E', '-s', '-B', checker, ...flags, ...files], {
        cwd: root, encoding: 'utf8', timeout: 60000,
      });
      if (result.error) throw new Error('Не удалось выполнить ' + script + ' через ' + python + '.');
      if (result.status !== 0) {
        const diagnostics = (result.stdout || result.stderr).trim().slice(0, 4000);
        throw new Error('Diagram Design отклонил HTML. Данные проверки ' + script + ' ' + JSON.stringify(diagnostics));
      }
    }
    for (const view of drawings) {
      if (!localHtml(change, view.draft)?.equals(view.content)) {
        throw new Error('Черновик изменился во время проверки. Повтори visual-present.');
      }
    }
  } finally {
    fs.rmSync(snapshot, { recursive: true, force: true });
  }
}
