'use strict';

// Development-only renderer for the fixed static includes used in Index.html.
// It does not execute Apps Script or simulate authentication / a spreadsheet.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '..', 'src');
const allowed = new Set(['Tokens','Styles','Icons','Brand','Qrcode','CatalogStyles','AppStyles','AuthViews','AdminViews','LibraryViews','StudentViews','CatalogViews','CoreScripts','RouterScripts','AuthModule','AdminModule','LibraryModule','StudentModule','CatalogModule','QrModule','AppBoot']);

function render(initialQr = '', invalidQr = false) {
  const safeQr = initialQr.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  const index = fs.readFileSync(path.join(root, 'Index.html'), 'utf8').replace(/<\?=\s*initialQr\s*\?>/g, () => safeQr).replace(/<\?=\s*invalidQr\s*\?>/g, () => invalidQr ? '1' : '');
  const output = index.replace(/<\?!=\s*include_\('([A-Za-z]+)'\);\s*\?>/g, (_, name) => {
    if (!allowed.has(name)) throw new Error('Unknown template partial: ' + name);
    return fs.readFileSync(path.join(root, name + '.html'), 'utf8');
  });
  if (/<\?/.test(output)) throw new Error('Unsupported template expression');
  return output;
}

function start(port = 4173) {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (request.method !== 'GET' || url.pathname !== '/') {
      response.writeHead(404).end('Not found');
      return;
    }
    try {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      const values = url.searchParams.getAll('book');
      const invalid = values.length > 1 || (values.length === 1 && (!values[0] || values[0].length > 240 || /[\u0000-\u001f\u007f]/.test(values[0])));
      response.end(render(invalid ? '' : values[0] || '', invalid));
    } catch (error) {
      console.error(error);
      response.writeHead(500).end('Preview error');
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.log('Static preview: http://127.0.0.1:' + server.address().port + '/');
  });
  return server;
}

if (require.main === module) start();
module.exports = { render, start };
