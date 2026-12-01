/** Edition-only catalog operations; caller has already verified the session. */
function catalogAction_(db, user, action, input, uuid, now, appUrl) {
  if (!user || user.status !== 'active' || ['administrator','librarian','student'].indexOf(user.role) < 0) throw new Error('ACCESS_DENIED');
  input = input || {};
  function bookById(id) { var book = db.findById('Books',id); if (!book) throw new Error('BOOK_NOT_FOUND'); return book; }
  function publicBook(b) { return {id:b.id,edition_code:b.edition_code,title:b.title,author:b.author,subject:b.subject,grade:b.grade,language:b.language,publisher:b.publisher,publication_year:b.publication_year,isbn:b.isbn,qr_identifier:b.qr_identifier,cover_url:b.cover_url,created_at:b.created_at}; }
  function text(value, required) {
    if ((value === null || value === undefined || value === '') && !required) return null;
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 240 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('INVALID_BOOK');
    return value.trim();
  }
  function fields(data) {
    var grade = Number(data.grade), year = data.publication_year === '' || data.publication_year == null ? null : Number(data.publication_year);
    if (!Number.isInteger(grade) || grade < 1 || grade > 12 || (year !== null && (!Number.isInteger(year) || year < 1450 || year > 2200))) throw new Error('INVALID_BOOK');
    var cover = text(data.cover_url, false);
    if (cover) {
      var parsed = /^https:\/\/([a-z0-9.-]+)(?::(\d{1,5}))?(?:[/?#][^\s]*)?$/i.exec(cover);
      if (!parsed || parsed[1].length > 253 || parsed[1].split('.').some(function(label) { return label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label); }) || (parsed[2] && (+parsed[2] < 1 || +parsed[2] > 65535))) throw new Error('INVALID_COVER');
    }
    return {title:text(data.title,true),author:text(data.author,true),subject:text(data.subject,true),grade:grade,language:text(data.language,true),publisher:text(data.publisher,false),publication_year:year,isbn:text(data.isbn,false),cover_url:cover};
  }
  if (action === 'catalog') return db.all('Books').map(publicBook);
  if (action === 'catalogBook') return publicBook(bookById(input.id));
  if (action === 'catalogByQr') {
    if (typeof input.qr !== 'string' || !input.qr.length || input.qr.length > 240 || /[\u0000-\u001f\u007f]/.test(input.qr)) throw new Error('BOOK_NOT_FOUND');
    var found = db.find('Books',{qr_identifier:input.qr});
    if (found.length !== 1) throw new Error('BOOK_NOT_FOUND');
    return publicBook(found[0]);
  }
  if (action === 'catalogQr') {
    if (['administrator','librarian'].indexOf(user.role) < 0) throw new Error('ACCESS_DENIED');
    var selected = bookById(input.id), base = appUrl();
    if (!/^https:\/\/script\.google\.com\/(?:macros\/s\/|a\/macros\/[A-Za-z0-9.-]+\/s\/)[A-Za-z0-9_-]+\/exec$/.test(base || '')) throw new Error('APP_URL_NOT_CONFIGURED');
    if (typeof selected.qr_identifier !== 'string' || !selected.qr_identifier.length || selected.qr_identifier.length > 240 || /[\u0000-\u001f\u007f]/.test(selected.qr_identifier)) throw new Error('INVALID_QR');
    var matches = db.find('Books',{qr_identifier:selected.qr_identifier});
    if (matches.length !== 1 || matches[0].id !== selected.id) throw new Error('INVALID_QR');
    return {url:base + '?book=' + encodeURIComponent(selected.qr_identifier)};
  }
  if (user.role !== 'administrator') throw new Error('ACCESS_DENIED');
  if (action === 'catalogCreate') {
    var result = fields(input), id = uuid();
    result.id = id; result.edition_code = uuid(); result.qr_identifier = uuid(); result.created_at = now();
    return publicBook(db.insert('Books',result));
  }
  if (action === 'catalogUpdate') return publicBook(db.update('Books',bookById(input.id).id,fields(input)));
  throw new Error('ACCESS_DENIED');
}

function catalogAppUrl_() {
  var configured = PropertiesService.getScriptProperties().getProperty('APP_EXEC_URL');
  if (configured) return configured.trim();
  try { return ScriptApp.getService().getUrl(); } catch (_) { return null; }
}
