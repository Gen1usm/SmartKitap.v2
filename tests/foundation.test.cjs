'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { render } = require('../scripts/preview.cjs');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function conflictingBaseNames(files) {
  const seen = new Map(), conflicts = [];
  for (const file of files) {
    const base = path.parse(file).name.toLowerCase();
    if (seen.has(base)) conflicts.push([seen.get(base), file]);
    else seen.set(base, file);
  }
  return conflicts;
}

test('Apps Script source files have unique base names, regardless of case or extension', () => {
  const files = fs.readdirSync(path.join(root, 'src'), {withFileTypes: true})
    .filter(entry => entry.isFile()).map(entry => entry.name);
  assert.deepEqual(conflictingBaseNames(['Example.gs', 'example.HTML']), [['Example.gs', 'example.HTML']]);
  assert.deepEqual(conflictingBaseNames(files), []);
});

test('Apps Script manifest and source use the V8 runtime', () => {
  const manifest = JSON.parse(read('src/appsscript.json'));
  assert.equal(manifest.runtimeVersion, 'V8');
  assert.equal(manifest.timeZone, 'Asia/Qyzylorda');
  assert.doesNotThrow(() => new vm.Script(read('src/Main.gs')));
});

test('doGet requests the page, sets title and viewport, and partials are allowlisted', () => {
  const calls = [];
  const htmlOutput = {
    setTitle(value) { calls.push(['title', value]); return this; },
    addMetaTag(name, value) { calls.push(['meta', name, value]); return this; }
  };
  let template;
  const context = {
    HtmlService: {
      createTemplateFromFile(name) {
        calls.push(['template', name]);
        template = { evaluate: () => htmlOutput }; return template;
      },
      createHtmlOutputFromFile(name) { return { getContent: () => 'partial:' + name }; }
    }
  };
  vm.createContext(context);
  vm.runInContext(read('src/Main.gs'), context);
  assert.equal(context.doGet(), htmlOutput);
  assert.deepEqual(calls, [
    ['template', 'Index'], ['title', 'SmartKitap'],
    ['meta', 'viewport', 'width=device-width, initial-scale=1']
  ]);
  assert.equal(context.include_('Styles'), 'partial:Styles');
  assert.throws(() => context.include_('../Index'), /Unknown template partial/);
  context.doGet({parameters:{book:['fictional-id']}});
  assert.equal(template.initialQr,'fictional-id');
  context.doGet({parameters:{book:['<script>']}});
  assert.equal(template.initialQr,'<script>');
  assert.match(render('<script>'),/data-book="&lt;script&gt;"/);
  assert.match(render('" onmouseover="alert(1)'),/data-book="&quot; onmouseover=&quot;alert\(1\)"/);
  context.doGet({parameters:{book:['first','second']}});
  assert.equal(template.invalidQr,'1');
});

test('preview resolves the actual static parts and contains no user records', () => {
  const html = render();
  assert.match(html, /<html lang="kk">/);
  assert.doesNotMatch(html, /Каждый учебник на своём месте|Әр оқулық өз орнында/);
  assert.match(html, /<symbol id="icon-house"/);
  assert.doesNotMatch(html, /<\?!=/);
  assert.doesNotMatch(html, /SpreadsheetApp|DEMO_SESSION_SECRET|\$2[aby]\$\d\d\$/);
  assert.match(html, /id="login-form" autocomplete="off"/);
  assert.match(html, /name="password" type="password"/);
  assert.match(html, /A\.raw\('accountLogin'/);
  assert.match(html, /A\.raw\('registerStudent'/);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 10);
  for (const script of scripts) assert.doesNotThrow(() => new vm.Script(script[1]));
});

test('all module text and placeholders exist in both language dictionaries', () => {
  const html=render(), source=read('src/CoreScripts.html');
  const match=source.match(/const text = (\{[\s\S]*?\n  \});/);
  assert.ok(match,'language dictionaries missing');
  const dictionaries=vm.runInNewContext('('+match[1]+')');
  const keys=[...html.matchAll(/data-(?:i18n|placeholder)="([^"]+)"/g)].map(m=>m[1]);
  for(const language of ['kk','ru']) for(const key of keys) assert.ok(dictionaries[language][key],`missing ${language}: ${key}`);
});
