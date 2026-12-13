import assert from 'node:assert/strict';
import test from 'node:test';
import { phasePlan, scenarios, recheckReport } from '../../openspec/workflow/plan.mjs';
import { parseResult } from '../../openspec/workflow/testing/run.mjs';

const cases = [{ id: 'QA-01', expected: 'one' }, { id: 'QA-API-02', expected: 'two' }];
const lines = ['## 1. First', 'task', '## 2. Second', 'task', '## 3. Third <!-- after: 1 -->', 'task'];
const tasks = [
  { line: 2, description: '1.1 QA-01 and QA-01', done: true },
  { line: 4, description: '2.1 QA-API-02', done: false },
  { line: 6, description: '3.1 QA-01', done: true },
];

test('plan links every case to phases and allows parallel work', () => {
  assert.deepEqual(scenarios('Heading\n- QA-01: one\r\nQA-API-02: two\n'), cases);
  assert.deepEqual(phasePlan(lines, tasks, cases), [
    { id: '1', title: '1. First', scenarios: ['QA-01'], after: [], pending: [] },
    { id: '2', title: '2. Second', scenarios: ['QA-API-02'], after: ['1'], pending: ['2.1 QA-API-02'] },
    { id: '3', title: '3. Third', scenarios: ['QA-01'], after: ['1'], pending: [] },
  ]);
  const parallel = lines.with(2, '## 2. Second <!-- after: - -->').with(4, '## 3. Third <!-- after: 1,2 -->');
  assert.deepEqual(phasePlan(parallel, tasks, cases).map(item => item.after), [[], [], ['1', '2']]);
  const two = [...tasks.slice(0, 1), { ...tasks[0], description: '1.2 QA-API-02' }];
  assert.deepEqual(phasePlan(lines, two, cases)[0].scenarios, ['QA-01', 'QA-API-02']);
});

test('invalid plans stop before implementation', () => {
  assert.throws(() => scenarios(''), /QA-01/);
  assert.throws(() => scenarios('QA-01: x\nQA-01: y'), /QA-01/);
  assert.throws(() => scenarios('QA-01:  \n'), /сценарий/);
  assert.throws(() => phasePlan(lines, [], cases), /каждую/);
  assert.throws(() => phasePlan(lines, tasks.slice(1), cases), /порядку/);
  assert.throws(() => phasePlan(lines, tasks.slice(0, 1), cases), /каждую/);
  assert.throws(() => phasePlan(lines, tasks, cases.slice(1)), /Нет сценария QA-01 в qa-plan.md/);
  assert.throws(() => phasePlan([], tasks, cases), /заголовок/);
  assert.throws(() => phasePlan(lines.with(2, '## 4. Nope'), tasks, cases), /заголовок/);
  assert.throws(() => phasePlan(lines.with(2, '## 2. B <!-- after: 3 -->'), tasks, cases), /зависимости/);
  assert.throws(() => phasePlan(lines.with(2, '## 2. B <!-- after: bad -->'), tasks, cases), /зависимости/);
  assert.throws(() => phasePlan(lines, [{ description: 'unknown' }], cases), /номер/);
  assert.throws(() => phasePlan(lines, tasks.with(2, { ...tasks[2], description: '3.1 task' }), cases), /каждую/);
});

test('manual and automated QA require distinct IDs, facts and evidence', () => {
  const results = cases.map(({ id }) => ({ id, status: 'pass', evidence: 'orders.csv', actual: 'one row' }));
  const report = recheckReport(cases, results, 'abc');
  assert.equal(report.passed, true);
  assert.equal(report.contents, [
    '# QA Recheck', '', 'Версия кода abc', '',
    '## QA-01 · pass', '', 'Ожидание — one', '', 'Результат — one row', '', 'Основание — orders.csv', '',
    '## QA-API-02 · pass', '', 'Ожидание — two', '', 'Результат — one row', '', 'Основание — orders.csv', '',
  ].join('\n'));
  assert.match(report.contents, /QA-API-02 · pass/);
  assert.match(report.contents, /Ожидание — two/);
  assert.match(report.contents, /Результат — one row/);
  assert.match(report.contents, /Основание — orders.csv/);
  for (const status of ['missing', 'fail']) {
    assert.equal(recheckReport(cases, [{ ...results[0], status }, results[1]], 'abc').passed, false);
  }
  for (const update of [{ id: 'QA-01' }, { actual: ' ' }, { status: 'ok' }, { evidence: null }]) {
    assert.throws(() => recheckReport(cases, [results[0], { ...results[1], ...update }], 'abc'), /Для QA-API-02 нужны статус, факт и доказательство/);
  }
  assert.throws(() => recheckReport(cases, [], 'abc'), /всех ID/);
  assert.throws(() => recheckReport(cases, undefined, 'abc'), /всех ID/);
});

test('empty, skipped, failed or incomplete runs cannot pass', () => {
  assert.deepEqual(parseResult('tap', '# tests 2\n# pass 2\n# fail 0\n'), { passed: 2, total: 2 });
  for (const raw of ['', '# tests 0\n# pass 0\n# fail 0', '# tests 1\n# pass 0\n# fail 1']) {
    assert.throws(() => parseResult('tap', raw));
  }
  assert.throws(() => parseResult('json', '{"passed":1,"failed":0}'));
  assert.throws(() => parseResult('json', '{"passed":0,"failed":0,"skipped":0}'));
  assert.throws(() => parseResult('json', '{"killed":2,"survived":1,"errors":0}', true));
  const stryker = statuses => JSON.stringify({ files: { 'a.js': { mutants: statuses.map(status => ({ status })) } } });
  assert.equal(parseResult('stryker', stryker(['Killed'])).killed, 1);
  for (const statuses of [[], ['Ignored'], ['Killed', 'Survived'], ['NoCoverage'], ['Timeout']]) {
    assert.throws(() => parseResult('stryker', stryker(statuses)));
  }
});

test('multi-digit references and exact headings stay unambiguous', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({
    line: 2 * i + 2, description: (i + 1) + '.12 QA-01', done: true,
  }));
  const headings = many.flatMap((_, i) => ['## ' + (i + 1) + '. Name', 'ignore ## 99. Fake']);
  headings[22] += ' <!-- after: 10,11 -->';
  const single = cases.slice(0, 1);
  assert.throws(() => scenarios('QA-invalid QA-01: nested'), /Проверь сценарий/);
  assert.throws(() => phasePlan(['## 10. Wrong'], tasks.slice(0, 1), single), /заголовок/);
  assert.equal(phasePlan(['## 1. First', 'inline ## 9. Quoted'], [{ ...tasks[0], line: 3 }], single).length, 1);
  assert.deepEqual(phasePlan(headings, many, single).at(-1).after, ['10', '11']);
  assert.throws(() => phasePlan(lines, [{ line: 2, description: 'X1.1 QA-01' }], single), /номер/);
  assert.throws(() => phasePlan(lines, tasks, [{ id: 'QA-01' }]), /Нет сценария QA-API-02 в qa-plan.md/);
  assert.throws(() => phasePlan([], tasks, cases), /Нужен заголовок ## 1\. Название фазы/);
  assert.throws(() => scenarios('- QA-01 missing'), /Проверь сценарий - QA-01 missing/);
  assert.deepEqual(scenarios('ignore QA-99: invalid\n- QA-01:   one  '), single);
  assert.throws(() => recheckReport(single, [null], 'abc'), /Для QA-01 нужны/);
});

test('nested QA cases and phase checks use an unambiguous plan', () => {
  for (const marker of ['  - ', '\t* ', '  +  ', '  12. ', '2) ']) {
    assert.deepEqual(scenarios('- QA-01: one\n' + marker + 'QA-API-02: two'), cases);
  }
  assert.throws(() => scenarios('QA-01: one\n  - QA-02 missing'), /сценарий/);
  assert.throws(() => scenarios('QA-01: one\nQA- 02: broken'), /Проверь сценарий/);
  assert.throws(() => phasePlan([...lines, '## 12. A', '## 12. B'], tasks, cases), /Повторный заголовок фазы 12/);
  const withChecks = lines.with(0, '## 1. A <!-- checks: api/unit,web/unit -->').with(2, '## 2. B <!-- checks: - -->');
  assert.deepEqual(phasePlan(withChecks, tasks, cases).map(p => p.checks), [['api/unit', 'web/unit'], [], undefined]);
  assert.throws(() => phasePlan([...withChecks, '## 1. X'], tasks, cases), /Повторный заголовок фазы 1/);
  assert.throws(() => phasePlan(lines.with(2, '## 2. Second <!-- checks: -->'), tasks, cases), /Проверь checks в заголовке фазы 2/);
});
