'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { render } = require('../scripts/preview.cjs');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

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
  const context = {
    HtmlService: {
      createTemplateFromFile(name) {
        calls.push(['template', name]);
        return { evaluate: () => htmlOutput };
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
});

test('preview resolves the actual static parts and contains no user records', () => {
  const html = render();
  assert.match(html, /<html lang="kk">/);
  assert.match(html, /Каждый учебник на своём месте/);
  assert.match(html, /Әр оқулық өз орнында/);
  assert.match(html, /<symbol id="icon-house"/);
  assert.doesNotMatch(html, /<\?!=/);
  assert.doesNotMatch(html, /(?:SpreadsheetApp|google\.script\.run|<form\b)/);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  assert.doesNotThrow(() => new vm.Script(scripts[0][1]));
});

test('all translated text and accessibility labels exist in both dictionaries', () => {
  const html = read('src/Index.html');
  const source = read('src/Scripts.html').replace(/^<script>\s*/, '').replace(/\s*<\/script>\s*$/, '');
  const nodes = [];
  for (const match of html.matchAll(/data-i18n(?:-aria)?="([^"]+)"/g)) {
    const isAria = match[0].startsWith('data-i18n-aria');
    nodes.push({ dataset: isAria ? { i18nAria: match[1] } : { i18n: match[1] }, setAttribute(name, value) { this[name] = value; } });
  }
  const buttons = ['kk', 'ru'].map(language => ({ dataset: { language }, setAttribute(name, value) { this[name] = value; }, addEventListener(name, callback) { this.click = callback; } }));
  const document = {
    documentElement: {},
    querySelector() { return null; },
    addEventListener() {},
    querySelectorAll(selector) {
      if (selector === '[data-i18n]') return nodes.filter(node => node.dataset.i18n);
      if (selector === '[data-i18n-aria]') return nodes.filter(node => node.dataset.i18nAria);
      if (selector === '[data-language]') return buttons;
      return [];
    }
  };
  const storage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  vm.runInNewContext(source, { document, localStorage: storage });
  for (const language of ['kk', 'ru']) {
    buttons.find(button => button.dataset.language === language).click();
    assert.equal(document.documentElement.lang, language);
    for (const node of nodes) assert.ok(node.textContent || node['aria-label'], `missing ${language}: ${JSON.stringify(node.dataset)}`);
    assert.equal(buttons.find(button => button.dataset.language === language)['aria-pressed'], 'true');
  }
});
