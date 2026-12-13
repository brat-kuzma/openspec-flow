import path from 'node:path';

export default {
  testRunner: 'command',
  commandRunner: { command: 'node --test tests/unit/*.test.mjs' },
  coverageAnalysis: 'off',
  mutate: ['openspec/workflow/plan.mjs'],
  reporters: ['json', 'html'],
  jsonReporter: { fileName: process.env.FLOW_REPORT },
  htmlReporter: { fileName: path.join(process.env.FLOW_OUTPUT, 'mutation.html') },
  concurrency: 2,
};
