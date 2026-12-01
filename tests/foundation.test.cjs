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
  assert.match(html, /Каждый учебник на своём месте/);
  assert.match(html, /Әр оқулық өз орнында/);
  assert.match(html, /<symbol id="icon-house"/);
  assert.doesNotMatch(html, /<\?!=/);
  assert.doesNotMatch(html, /SpreadsheetApp|DEMO_SESSION_SECRET|\$2[aby]\$\d\d\$/);
  assert.match(html, /<form id="demo-login" autocomplete="off">/);
  assert.match(html, /name="password" type="password"/);
  assert.match(html, /rpc\('accountLogin'/);
  assert.match(html, /rpc\('registerStudent'/);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 3);
  for (const script of scripts) assert.doesNotThrow(() => new vm.Script(script[1]));
});

test('all translated text and accessibility labels exist in both dictionaries', () => {
  const html = read('src/Index.html');
  const source = read('src/Scripts.html').replace(/^<script>\s*/, '').replace(/\s*<\/script>\s*$/, '');
  const nodes = [];
  for (const match of html.matchAll(/data-i18n(?:-aria)?="([^"]+)"/g)) {
    const isAria = match[0].startsWith('data-i18n-aria');
    nodes.push({ dataset: isAria ? { i18nAria: match[1] } : { i18n: match[1] }, setAttribute(name, value) { this[name] = value; } });
  }
  const demoNodes = [...html.matchAll(/data-demo="([^"]+)"/g)].map(match => ({dataset: {demo: match[1]}}));
  const buttons = ['kk', 'ru'].map(language => ({ dataset: { language }, listeners: [], setAttribute(name, value) { this[name] = value; }, addEventListener(name, callback) { this.listeners.push(callback); }, click() { this.listeners.forEach(callback => callback()); } }));
  const element = () => ({addEventListener() {}, replaceChildren() {}, appendChild() {}, elements: {namedItem() {return element();}}});
  const ids = Object.fromEntries(['demo-login', 'demo-dashboard', 'demo-error', 'demo-role', 'demo-logout', 'account-loading', 'register-form', 'register-open', 'register-cancel', 'account-status', 'admin-panel', 'librarian-panel', 'school-form', 'librarian-form', 'classroom-form', 'schools-list', 'librarians-list', 'classes-list', 'students-list'].map(id => [id, element()]));
  const document = {
    documentElement: {},
    querySelector() { return null; },
    getElementById(id) { return ids[id]; },
    addEventListener() {},
    querySelectorAll(selector) {
      if (selector === '[data-i18n]') return nodes.filter(node => node.dataset.i18n);
      if (selector === '[data-i18n-aria]') return nodes.filter(node => node.dataset.i18nAria);
      if (selector === '[data-language]') return buttons;
      if (selector === '[data-demo]') return demoNodes;
      return [];
    }
  };
  const storage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  vm.runInNewContext(source, { document, localStorage: storage });
  for (const language of ['kk', 'ru']) {
    buttons.find(button => button.dataset.language === language).click();
    assert.equal(document.documentElement.lang, language);
    for (const node of nodes) assert.ok(node.textContent || node['aria-label'], `missing ${language}: ${JSON.stringify(node.dataset)}`);
    for (const node of demoNodes) assert.ok(node.textContent && !node.textContent.includes('?'), `missing demo translation ${language}: ${node.dataset.demo}`);
    assert.equal(buttons.find(button => button.dataset.language === language)['aria-pressed'], 'true');
  }
});
