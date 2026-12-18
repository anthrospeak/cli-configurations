// Osceola Clerk, BrowserView. Search results have one row per party.
const base = 'https://officialrecords.osceolaclerk.org/BrowserView/api/';
const mortgages = ['MTG', 'MTG1', 'MTG2', 'MTG3'];

async function post(tools, path, json) {
  const response = await tools.http.request({ method: 'POST', url: base + path, json });
  if (response.status !== 200) throw Error('BrowserView ' + path + ' HTTP ' + response.status);
  return response;
}

async function search(tools, filters) {
  const result = await post(tools, 'search', { ...filters, MaxRows: 0, RowsPerPage: 0, StartRow: 0 });
  const rows = result.json();
  if (!Array.isArray(rows)) throw Error('Expected BrowserView party records');
  if (rows.length && Number(rows[0]._total_rows) !== rows.length)
    throw Error('Incomplete results, use a shorter recording window');
  return rows;
}

function day(value) {
  const d = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !Number.isFinite(Date.parse(d)) ||
      new Date(d).toISOString().slice(0, 10) !== d) throw Error('Invalid recording date');
  return d;
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected workflow parameters')
  if (day(from) > day(to)) throw Error('Invalid recording range');
  const rows = await search(tools, {
    DocTypes: mortgages.join(','),
    FromDate: from.replace(/-/g, ''),
    ToDate: to.replace(/-/g, ''),
  });
  const records = new Map();
  for (const row of rows) {
    const instrument = String(row.file_num ?? '').trim();
    const date = day(row.rec_date);
    if (
      !/^\d+$/.test(instrument) ||
      !mortgages.includes(row.doc_type) || !/^\d+$/.test(String(row.doc_id)) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      date < from ||
      date > to
    )
      throw Error('Unexpected instrument in mortgage search');
    if (records.has(instrument) && (records.get(instrument).doc_id !== String(row.doc_id) || records.get(instrument).recording_date !== date))
      throw Error('Ambiguous instrument number');
    records.set(instrument, {
      request_identifier: instrument,
      doc_id: String(row.doc_id),
      recording_date: date,
    });
  }
  return [...records.values()];
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected workflow parameters')
  if (Object.keys(input).sort().join() !== 'doc_id,recording_date,request_identifier' ||
      typeof input.request_identifier !== 'string' || !/^\d+$/.test(input.request_identifier) ||
      typeof input.doc_id !== 'string' || !/^\d+$/.test(input.doc_id) ||
      day(input.recording_date) !== input.recording_date) throw Error('Expected an unchanged Osceola list row');
  const instrument = input.request_identifier;
  const rows = await search(tools, { FileNumber: instrument });
  if (rows.some(r => String(r.file_num).trim() !== instrument || !mortgages.includes(r.doc_type)))
    throw Error('Unexpected search result');
  const ids = new Set(
    rows
      .filter((r) => String(r.file_num).trim() === instrument && mortgages.includes(r.doc_type))
      .map((r) => String(r.doc_id)),
  );
  if (ids.size !== 1) throw Error('No unique mortgage for instrument');
  const [id] = ids;
  if (!/^\d+$/.test(id) || input.doc_id !== id)
    throw Error('Document ID mismatch');
  // BrowserView expects leading spaces in the image request fields.
  const ID = ' ' + id;
  const index = await post(tools, 'document', { ID });
  const doc = index.json();
  if (
    String(doc.id) !== id ||
    String(doc.file_num).trim() !== instrument ||
    !mortgages.includes(doc.type) ||
    rows.some(r => day(r.rec_date) !== day(doc.rec_date) || r.doc_type !== doc.type ||
      String(r.book) !== String(doc.book) || String(r.page) !== String(doc.page)) ||
    day(doc.rec_date) !== input.recording_date
  )
    throw Error('Clerk returned a different document');
  const pages = Number(doc.doc_pages);
  if (
    [doc.void_flag, doc.confid_flag, doc.no_img_on_web, doc.pv_no_img, doc.no_img_pv].some((flag) =>
      /^(1|y|true)$/i.test(String(flag).trim()),
    ) ||
    !Number.isSafeInteger(pages) ||
    pages < 1
  )
    throw Error('No public image available');
  const pdf = await post(tools, 'pdf', { ID, StartPage: ' 1', Pages: ' ' + Math.min(4, pages) });
  if (pdf.body.subarray(0, 5).toString() !== '%PDF-') throw Error('Expected a mortgage PDF');
  await tools.capture.save('index-record', index);
  await tools.capture.save('document', pdf);
}
