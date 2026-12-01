/** The foundation page contains no user data and does not open a spreadsheet. */
function doGet() {
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('SmartKitap')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Only static, repository-owned partials may be inserted without escaping. */
function include_(name) {
  var allowed = ['Tokens', 'Styles', 'Scripts', 'Icons', 'Brand', 'Botanical'];
  if (allowed.indexOf(name) === -1) {
    throw new Error('Unknown template partial');
  }
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}
