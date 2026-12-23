const clerk = 'https://apps.polkcountyclerk.net/browserviewor/';

// BrowserView requires the clerk's own public form encoder. Reuse the CLI-managed session for every query in this invocation.
async function clerkRequest(tools, endpoint, fields) {
  const { page } = tools;
  if (!page) throw Error('Polk Official Records requires a managed Camoucat session');
  if (!page.url().startsWith(clerk)) {
    const landing = await page.goto(clerk);
    if (landing?.status !== 200) throw Error('Polk BrowserView HTTP ' + (landing?.status ?? 'unavailable'));
  }
  if (!page.url().startsWith(clerk)) throw Error('Expected the Polk BrowserView search page');
  const json = await page.evaluate(async (fields) => {
    for (let i = 0; i < 40; i++) {
      if (
        document.querySelector('.g-recaptcha, .h-captcha, .cf-turnstile') ||
        /verify you are human|access denied/i.test(document.body.innerText)
      )
        return null;
      const service = window.angular?.element(document.body).injector()?.get('documentService');
      if (service?.Globals?.encryptData === true) {
        const query = { MaxRows: 0, RowsPerPage: 0, StartRow: 0 };
        for (const [name, value] of Object.entries(fields)) {
          query[name] = name === 'BookType' ? value : service.Encrypt(value);
          if (!query[name]) return null;
        }
        return query;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return null;
  }, fields);
  if (!json) throw Error('Polk Official Records search unavailable or requires operator review');
  const response = await page.fetch(clerk + 'api/' + endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json;charset=UTF-8' },
    body: JSON.stringify(json),
  });
  if (response.status !== 200) throw Error('Clerk index HTTP ' + response.status);
  return response;
}

async function searchClerk(tools, fields) {
  const response = await clerkRequest(tools, 'search', fields);
  const rows = response.json();
  if (!Array.isArray(rows) || (rows.length && +rows[0]._total_rows !== rows.length)) {
    throw Error('Incomplete clerk response. Narrow the search.');
  }
  return { response, rows };
}
// One day and one document type per query keeps the recorder response bounded.
const types = ['MTGCU', 'MTG', 'MTGNT', 'MTG ETC'];

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected workflow parameters')
  const records = new Map();
  for (const type of types) {
    const { rows } = await searchClerk(tools, {
      FromDate: from.replace(/-/g, ''),
      ToDate: to.replace(/-/g, ''),
      DocTypes: type,
    });
    for (const row of rows) {
      const day = row.rec_date.slice(0, 10);
      const number = String(row.file_num).trim();
      if (day < from || day > to || row.doc_type !== type || !/^\d+$/.test(number)) {
        throw Error('Unexpected mortgage index row');
      }
      if (records.has(number) && (records.get(number).recording_date !== day || records.get(number).doc_type !== type)) throw Error('Conflicting dates');
      records.set(number, { request_identifier: number, doc_type: type, recording_date: day });
    }
  }
  return [...records.values()];
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected workflow parameters')
  if (Object.keys(input).sort().join() !== 'doc_type,recording_date,request_identifier' ||
      !types.includes(input.doc_type) || !/^\d{4}-\d{2}-\d{2}$/.test(input.recording_date))
    throw Error('Expected an unchanged Polk list row');
  const number = input.request_identifier;
  if (typeof number !== 'string' || !/^\d{1,16}$/.test(number))
    throw Error('Expected Polk instrument number');
  const { response, rows } = await searchClerk(tools, { FileNumber: number });
  if (
    !rows.length || !Number.isSafeInteger(rows[0].doc_id) ||
    rows.some(
      (r) =>
        String(r.file_num).trim() !== number ||
        !types.includes(r.doc_type) ||
        ['doc_id','doc_type','book','page','rec_date'].some(k => r[k] !== rows[0][k]) ||
        r.doc_status !== 'V' ||
        ('doc_type' in input && input.doc_type !== r.doc_type) ||
        ('recording_date' in input && r.rec_date.slice(0, 10) !== input.recording_date),
    )
  ) {
    throw Error('No matching recorded mortgage');
  }
  const pdf = await clerkRequest(tools, 'pdf', {
    ID: ' ' + rows[0].doc_id,
    StartPage: ' 1',
    Pages: ' 4',
  });
  if (pdf.body.subarray(0, 5).toString() !== '%PDF-') throw Error('Clerk did not return a mortgage PDF');
  await tools.capture.save('mortgage', response);
  await tools.capture.save('document', pdf);
}
