/** The foundation page contains no user data and does not open a spreadsheet. */
function doGet(e) {
  var values = e && e.parameters && e.parameters.book;
  var raw = values && values.length === 1 ? values[0] : e && e.parameter && !values ? e.parameter.book : null;
  var invalid = !!(values && values.length !== 1) || (raw != null && (typeof raw !== 'string' || !raw.length || raw.length > 240 || /[\u0000-\u001f\u007f]/.test(raw)));
  var template = HtmlService.createTemplateFromFile('Index');
  template.initialQr = invalid || raw == null ? '' : raw;
  template.invalidQr = invalid ? '1' : '';
  return template.evaluate()
    .setTitle('SmartKitap')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Only static, repository-owned partials may be inserted without escaping. */
function include_(name) {
  var allowed = ['Tokens','Styles','Icons','Brand','Qrcode','CatalogStyles','AppStyles','AuthViews','AdminViews','LibraryViews','StudentViews','CatalogViews','CoreScripts','RouterScripts','AuthModule','AdminModule','LibraryModule','StudentModule','CatalogModule','QrModule','AppBoot'];
  if (allowed.indexOf(name) === -1) {
    throw new Error('Unknown template partial');
  }
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}
