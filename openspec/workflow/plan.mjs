export function scenarios(markdown) {
  const cases = [];
  for (const line of markdown.split('\n')) {
    const entry = line.trimStart().replace(/^(?:[-*+]|\d+[.)])\s+/, '');
    if (!entry.startsWith('QA-')) continue;
    const match = entry.match(/^(QA-[A-Z0-9]+(?:-[A-Z0-9]+)*):[ \t](.+)/);
    if (!match) throw new Error('Проверь сценарий ' + line);
    const [, id, expected] = match;
    if (!expected.trim() || cases.some(item => item.id === id)) throw new Error('Проверь сценарий ' + id);
    cases.push({ id, expected: expected.trim() });
  }
  if (!cases.length) throw new Error('Добавь критерии в qa-plan.md в формате «- QA-01: ожидаемый результат».');
  return cases;
}

// Keep native OpenSpec checkboxes as the only source of task progress.
export function phasePlan(lines, tasks, cases) {
  const phases = [];
  const covered = new Set();
  const headings = new Set();
  for (const line of lines) {
    const number = line.match(/^## (\d+)\. /)?.[1];
    if (!number) continue;
    if (headings.has(number)) throw new Error('Повторный заголовок фазы ' + number);
    headings.add(number);
  }
  for (const task of tasks) {
    const match = task.description.match(/^(\d+)\.\d+\s/);
    if (!match) throw new Error('Нужен номер задачи X.Y: ' + task.description);
    const id = match[1];
    let phase = phases.at(-1);
    if (phase?.id !== id) {
      if (id !== String(phases.length + 1)) throw new Error('Пронумеруй фазы по порядку с 1.');
      const heading = lines.slice(0, task.line - 1).findLast(line => /^## \d+\. /.test(line));
      if (!heading?.startsWith('## ' + id + '. ')) throw new Error('Нужен заголовок ## ' + id + '. Название фазы');
      const dependencies = heading.match(/<!-- after: (-|\d+(?:,\d+)*) -->/);
      if (!dependencies && heading.includes('after:')) throw new Error('Уточни зависимости фазы ' + id);
      const after = dependencies ? dependencies[1].split(',').filter(value => value !== '-') : (phase ? [phase.id] : []);
      if (after.some(value => !phases.some(previous => previous.id === value))) throw new Error('Проверь зависимости фазы ' + id);
      phase = { id, title: heading.slice(3).replace(/<!--.*?-->/g, '').trim(), after, scenarios: [], pending: [] };
      const subset = heading.match(/<!-- checks: ([^ ]+) -->/);
      if (subset) phase.checks = subset[1] === '-' ? [] : subset[1].split(',');
      else if (heading.includes('checks:')) throw new Error('Проверь checks в заголовке фазы ' + id);
      phases.push(phase);
    }
    if (!task.done) phase.pending.push(task.description);
    for (const ref of task.description.match(/\bQA-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/g) ?? []) {
      if (!cases.some(item => item.id === ref)) throw new Error('Нет сценария ' + ref + ' в qa-plan.md');
      if (!phase.scenarios.includes(ref)) phase.scenarios.push(ref);
      covered.add(ref);
    }
  }
  if (!phases.length || phases.some(phase => !phase.scenarios.length) || covered.size !== cases.length) {
    throw new Error('Свяжи каждую фазу с QA-ID в задачах и распредели все сценарии QA Plan.');
  }
  return phases;
}

export function recheckReport(cases, results, codeSha) {
  if (!Array.isArray(results) || results.length !== cases.length) throw new Error('Нужна сверка всех ID из QA Plan.');
  const lines = ['# QA Recheck', '', 'Версия кода ' + codeSha, ''];
  let passed = true;
  for (const { id, expected } of cases) {
    const item = results.find(result => result?.id === id);
    if (!item || !['pass', 'fail', 'missing'].includes(item.status)
        || ![item.actual, item.evidence].every(value => typeof value === 'string' && value.trim())) {
      throw new Error('Для ' + id + ' нужны статус, факт и доказательство.');
    }
    if (item.status !== 'pass') passed = false;
    lines.push('## ' + id + ' · ' + item.status, '', 'Ожидание — ' + expected, '',
      'Результат — ' + item.actual, '', 'Основание — ' + item.evidence, '');
  }
  return { passed, contents: lines.join('\n') };
}
