import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fingerprintDiagramSkill } from '../openspec/workflow/diagram-review.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const core = '.agents/skills/diagram-design';
const assets = core + '/assets';
const browser = 'openspec/extensions/diagram-browser';
const mcp = 'openspec/extensions/diagram-mcp';
const cli = 'openspec/workflow/flow.mjs';
const python = process.platform === 'win32' ? 'python' : 'python3';
const sample = 'docs/examples/date-range.html';

function fixture(t, extras = []) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'diagram-test-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'project');
  const file = s => path.join(root, s);
  const copy = s => fs.cpSync(path.join(repo, s), file(s), { recursive: true });
  for (const dir of [core, 'openspec/workflow', sample, ...extras]) copy(dir);
  const write = (name, value) => fs.writeFileSync(file(name), value);
  const run = (args, { input, fail = false, node = false } = {}) => {
    const proc = spawnSync(node ? process.execPath : python, args, {
      cwd: root, encoding: 'utf8', input, timeout: 90000, maxBuffer: 8 * 1024 * 1024,
    });
    if (proc.error) throw proc.error;
    assert.equal(proc.status === 0, !fail, [args[0], args[1], proc.stderr, proc.stdout].join(' ').slice(-1500));
    return fail ? proc.stderr + proc.stdout : proc.stdout;
  };
  const helper = (name, args, opts) => run(['-E', '-s', '-B', core + '/scripts/' + name + '.py', ...args], opts);
  const check = (args = [], fail = false) => run([cli, 'check-diagram-skill', ...args], { node: true, fail });
  const rpc = (flags, calls, fail = false) => {
    const input = calls.map(([name, args], id) => JSON.stringify({
      jsonrpc: '2.0', id, method: name ? 'tools/call' : 'tools/list',
      params: { name, arguments: { path: file(sample), ...args } },
    })).join('\n') + '\n';
    const out = run(['-I', '-B', mcp + '/mcp_server.py', '--directory', file('docs/examples'), ...flags], { input, fail });
    if (fail) return out;
    const replies = out.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(replies.length, calls.length);
    return replies;
  };
  return { file, copy, write, run, helper, check, rpc };
}

test('Core alone: all 54 guides, intact artwork, offline HTML, geometry and SVG round trip', t => {
  const { file, run, helper, check } = fixture(t);
  check();
  check(['browser'], true);
  check(['mcp'], true);
  assert.ok(!fs.existsSync(file(browser)));
  assert.ok(!fs.existsSync(file(mcp)));
  const guide = fs.readFileSync(file(core + '/SKILL.md'), 'utf8').split('### Visual-type guide')[1].split('Rules of thumb')[0];
  const refs = [...guide.matchAll(/\]\((references\/[^)]+)\)/g)].map(m => m[1]);
  assert.equal(refs.length, 54);
  for (const ref of refs) assert.ok(fs.statSync(file(core + '/' + ref)).size > 100);
  // Snapshot taken before splitting off the browser and MCP. Review any visual change.
  assert.equal(fingerprintDiagramSkill(file(assets)), '5bca7d82c4f075fc322960e963175520edcb84926ae24aba8522976f098f512a');
  const gallery = fs.readdirSync(file(assets)).filter(s => /^example-.*\.html$/.test(s)).map(s => assets + '/' + s);
  assert.equal(gallery.length, 244);
  // Batch paths so Windows stays under its command line limit.
  for (let start = 0; start < gallery.length; start += 50) {
    const batch = gallery.slice(start, start + 50);
    assert.equal(helper('self_check', ['--offline', ...batch]).match(/^OK /gm).length, batch.length);
    assert.match(helper('verify_geometry', batch), /0 finding\(s\)/);
  }
  run(['-I', '-B', '-c', [
    'import sys, pathlib, xml.etree.ElementTree as ET',
    'sys.path.insert(0, str(pathlib.Path(sys.argv[1]).resolve() / "scripts"))',
    'import self_check, export_svg',
    'for path in pathlib.Path(sys.argv[1], "assets").glob("example-*.html"):',
    '    html = self_check.checked_html(path)',
    '    svg = ET.fromstring(export_svg.export_svg_document(html, path, system_fonts=True))',
    '    assert svg.tag.endswith("svg") and svg.get("viewBox"), path',
    '    assert svg.find("{*}title") is not None and svg.find("{*}desc") is not None, path',
  ].join('\n'), core]);
});

test('Fresh date-range sequence: two outcomes, separated activations, local SVG', t => {
  const { helper, file } = fixture(t);
  helper('self_check', ['--offline', sample]);
  helper('verify_geometry', [sample]);
  helper('export_svg', [sample, 'result.svg']);
  const svg = fs.readFileSync(file('result.svg'), 'utf8');
  assert.match(svg, /Диапазон корректен/);
  assert.match(svg, /Диапазон некорректен/);
  const bars = [...svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="8" height="(\d+)"/g)]
    .map(([, x, y, h]) => ({ x, y: +y, end: +y + +h })).filter(b => b.x === '356' || b.x === '596');
  assert.equal(bars.length, 4);
  for (const a of bars) for (const b of bars) {
    if (a !== b && a.x === b.x) assert.ok(a.end <= b.y || b.end <= a.y);
  }
});

test('All importers preserve actual diagram data', t => {
  const { helper, write } = fixture(t);
  const inputs = [
    ['mermaid','in.mmd','flowchart LR\n  Orders --> Shipping\n'],
    ['plantuml','in.puml','@startuml\nOrders -> Shipping : OK\n@enduml\n'],
    ['drawio','in.drawio','<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="Orders" parent="1" vertex="1"><mxGeometry width="120" height="40" as="geometry"/></mxCell></root></mxGraphModel>'],
    ['excalidraw','in.excalidraw', JSON.stringify({ type: 'excalidraw', elements: [
      { id: 'Orders', type: 'rectangle', x: 0, y: 0, width: 120, height: 40, angle: 0, isDeleted: false },
    ] })],
  ];
  for (const [kind, name, input] of inputs) {
    write(name, input);
    const parsed = JSON.parse(helper(kind + '_extract', [name, '--json']));
    assert.match(JSON.stringify(parsed), /Orders/, kind);
  }
  write('in.puml', '@startuml\n!include local-file.puml\n@enduml');
  helper('plantuml_extract', ['in.puml'], { fail: true });
});

test('No overwrite, outside access, external resources or foreign copies', t => {
  const { file, helper, check, write } = fixture(t);
  const source = fs.readFileSync(file(sample), 'utf8');
  for (const tag of ['<script>void 0</script>', '<img src="https://example.invalid/x">', '<img src="x.png">', '<meta http-equiv="refresh" content="1">']) {
    write('invalid.html', source.replace('</head>', tag + '</head>'));
    helper('self_check', ['invalid.html'], { fail: true });
    helper('export_svg', ['invalid.html', 'invalid.svg'], { fail: true });
    assert.ok(!fs.existsSync(file('invalid.svg')));
  }
  write('../outside.html', source);
  helper('self_check', [file('../outside.html')], { fail: true });
  helper('export_svg', [sample, '../outside.svg'], { fail: true });
  assert.ok(!fs.existsSync(file('../outside.svg')));
  write('existing.svg', 'original');
  helper('export_svg', [sample, 'existing.svg'], { fail: true });
  assert.equal(fs.readFileSync(file('existing.svg'), 'utf8'), 'original');
  fs.cpSync(file(core), file('.qwen/skills/diagram-design'), { recursive: true });
  assert.match(check([], true), /приоритет/);
});

test('MCP is limited to the designated directory and explicitly enabled tools', t => {
  const { rpc, file, copy, check, write } = fixture(t, [mcp]);
  check(['mcp']);
  const [list, ok, denied, outside] = rpc([], [[], ['check'], ['export', { format: 'svg' }], ['check', { path: file(assets + '/example-architecture.html') }]]);
  assert.deepEqual(list.result.tools.map(tool => tool.name), ['check']);
  assert.equal(JSON.parse(ok.result.content[0].text).total, 0);
  assert.ok(denied.error);
  assert.ok(outside.result.isError);
  const [first, second] = rpc(['--allow-export'], Array(2).fill(['export', { format: 'svg' }]));
  assert.equal(first.result.isError, false);
  assert.ok(second.result.isError);
  assert.match(rpc(['--allow-browser'], [[]], true), /Missing/);
  copy(browser);
  write(browser + '/export_pdf.py', 'changed');
  check(['browser'], true);
  assert.match(rpc(['--allow-browser'], [[]], true), /integrity/);
});

// The core integration profile rejects skipped tests. Register the optional suite only on request.
if (process.env.FLOW_DIAGRAM_BROWSER === '1') test('Optional browser: offline PNG, animated static frame, full page PDF and MCP preview', t => {
  const { run, check, file, rpc, write } = fixture(t, [browser, mcp]);
  check(['browser']);
  const png = ['-I', '-B', browser + '/export_png.py'];
  run([...png, assets + '/example-queue-animated.html', 'queue.png', '1']);
  const bytes = fs.readFileSync(file('queue.png'));
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(bytes.readUInt32BE(16) > 400);
  run(['-I', '-B', browser + '/export_pdf.py', sample, 'orders.pdf', '--page-size', 'a4', '--full-page']);
  assert.equal(fs.readFileSync(file('orders.pdf')).subarray(0, 5).toString(), '%PDF-');
  const [preview] = rpc(['--allow-browser'], [['render']]);
  assert.equal(preview.result.content[0].mimeType, 'image/png');
  write('invalid.html', '<html><script>void 0</script></html>');
  run([...png, 'invalid.html', 'blocked.png'], { fail: true });
  assert.ok(!fs.existsSync(file('blocked.png')));
});
