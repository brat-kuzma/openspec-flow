import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fingerprintDiagramSkill } from './diagram-review.mjs';

const lock = JSON.parse(fs.readFileSync(new URL('./ui-skills.lock.json', import.meta.url), 'utf8'));
const digest = value => createHash('sha256').update(value).digest('hex');
export const uiModes = ['basic', 'standard', 'full'];
export const previewPath = 'ui/preview.html';

function regular(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()
    && fs.realpathSync(file) === path.resolve(file);
}

// Read-only preflight. Never start, install or fetch a binary from here.
export function checkUiSkills(root, mode) {
  if (!uiModes.includes(mode)) throw new Error('Выбери UI basic, standard или full.');
  const skills = mode === 'full' ? ['impeccable', 'webapp-testing'] : ['impeccable'];
  for (const name of skills) {
    const dir = path.join(root, '.agents/skills', name);
    const override = path.join(root, '.qwen/skills', name);
    if (!regular(path.join(dir, 'SKILL.md')) || fingerprintDiagramSkill(dir) !== lock.skills[name].sha256) {
      throw new Error('Проверь локальный комплект ' + name + ' по docs/dependencies.md.');
    }
    if (fs.lstatSync(override, { throwIfNoEntry: false }) && fs.realpathSync(override) !== dir) {
      throw new Error('Конфликт .qwen/skills/' + name);
    }
  }
  const reviewer = '.qwen/agents/openspec-ui-reviewer.md';
  if (!regular(path.join(root, reviewer)) || digest(fs.readFileSync(path.join(root, reviewer))) !== lock.reviewer) {
    throw new Error('Проверь локальный openspec-ui-reviewer.');
  }
  if (mode === 'basic') return { mode, skills, reviewer };
  const binary = process.env.IMPECCABLE_BIN;
  const target = process.platform === 'win32' ? 'windows-' + process.arch + '.exe' : process.platform + '-' + process.arch;
  const expected = lock.engine.sha256['impeccable-' + target];
  if (!expected || !binary || !path.isAbsolute(binary) || !regular(binary) ||
      digest(fs.readFileSync(binary)) !== expected || process.env.DO_NOT_TRACK !== '1') {
    throw new Error('Для ' + mode + ' нужны проверенный IMPECCABLE_BIN и DO_NOT_TRACK=1. Согласуй Basic при ограничениях.');
  }
  fs.accessSync(binary, fs.constants.X_OK);
  return { mode, skills, reviewer, engine: lock.engine.version, requiresBrowserCheck: true };
}

export function preview(change, visual, mode, escape) {
  const paths = ['ui/design.md', 'ui/prototype.html'].map(name => path.join(change, name));
  if (!paths.every(regular)) return null;
  const [design, prototype] = paths.map(file => fs.readFileSync(file, 'utf8'));
  if (!design.trim() || !prototype.trim()) return null;
  // Only a static inline mock-up. Sandbox and CSP remain in effect even if a tag is missed.
  if (/<\s*(script|meta\s+[^>]*http-equiv|iframe|object|embed|link|base|form|a\b|svg:script)|\s(?:on\w+|src|href|action|poster|srcset)\s*=|@import|\burl\s*\(/i.test(prototype)) {
    return { issue: 'Нужен статический UI без ссылок, загрузок, обработчиков и внешнего CSS.' };
  }
  const sha = digest(JSON.stringify([mode, visual, design, prototype]));
  const policy = "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; base-uri 'none'; form-action 'none'";
  const inner = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'">' + prototype;
  const html = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Макет UI</title>
<style>body{font:16px/1.5 system-ui;color:#153e33;margin:3vw}p{white-space:pre-wrap;overflow-wrap:anywhere}iframe{width:100%;height:75vh;border:1px solid #ccc}</style>
<h1>Согласование макета · ${mode}</h1><p>${escape(design)}</p>
<iframe sandbox title="Статический макет" srcdoc="${escape(inner)}"></iframe>
<p>Проверьте состояния и стили. Решение сообщите в чате. Версия ${sha}</p></html>\n`;
  const output = path.join(change, previewPath);
  return { sha, html, ready: Boolean(regular(output) && fs.readFileSync(output, 'utf8') === html) };
}

export function uiIds(cases) {
  const ids = cases.map(item => item.id).filter(id => id.startsWith('QA-UI-'));
  if (!ids.length) throw new Error('Для UI нужен сценарий QA-UI-01 в qa-plan.md.');
  return ids;
}

// Evidence stays out of Git. Only fixed filenames from the snapshot directory are linked.
export function uiScreens(changeId, codeSha, version) {
  if (![codeSha, version].every(value => /^[a-f0-9]{64}$/.test(value))) throw new Error('Проверь снимок кода UI.');
  const result = [];
  for (const [file, label] of [['before', 'Исходный экран'], ['prototype', 'Макет'], ['actual', 'Реализация']]) {
    const relative = '.openspec-artifacts/ui/' + changeId + '/' + version + '/' + codeSha + '/' + file + '.png';
    if (!regular(relative)) {
      if (file === 'actual') throw new Error('Нужен снимок ' + relative);
      continue;
    }
    if (fs.statSync(relative).size > 16 * 1024 * 1024) throw new Error('Снимок UI больше 16 МБ.');
    const bytes = fs.readFileSync(relative);
    if (bytes.length < 33 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
        || bytes.toString('ascii', 12, 16) !== 'IHDR') throw new Error('Ожидается PNG для UI.');
    result.push({ label, relative, sha: digest(bytes) });
  }
  return result;
}

export function uiReport(data, ids, mode, sha, escape, screens) {
  if (!data || !Array.isArray(data.findings) || !Array.isArray(data.scenarios)
      || data.scenarios.length !== ids.length || !ids.every(id => data.scenarios.some(item => item?.id === id))) {
    throw new Error('Нужны вывод UI Reviewer по всем QA-UI-ID и массив findings.');
  }
  const fields = { before: 'До изменения', prototype: 'Согласованный макет', actual: 'Реализация' };
  const rows = Object.entries(fields).map(([key, title]) => {
    if (typeof data[key] !== 'string' || !data[key].trim()) throw new Error('Добавь наблюдение UI: ' + key);
    return '<dt>' + title + '</dt><dd>' + escape(data[key]) + '</dd>';
  });
  for (const { id, actual, evidence } of data.scenarios) {
    if (![actual, evidence].every(value => typeof value === 'string' && value.trim())) {
      throw new Error('Для ' + id + ' нужны наблюдение и доказательство UI.');
    }
    rows.push('<dt>' + escape(id) + '</dt><dd>' + escape(actual) + ' · ' + escape(evidence) + '</dd>');
  }
  const images = screens.map(image => '<figure><figcaption>' + image.label +
    '</figcaption><img loading="lazy" style="max-width:100%" alt="' + image.label +
    '" src="../../../../' + escape(image.relative) + '"><small>SHA-256 · ' + image.sha + '</small></figure>').join('');
  return '<section><h2>UI Review · ' + mode + '</h2><p>' + ids.join(', ') +
    '</p><dl>' + rows.join('') + '</dl>' + images + '<p>Макет · ' + sha + '</p></section>';
}
