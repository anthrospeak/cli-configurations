// The Utah County Recorder's KOI search starts at a recording date and
// continues into later dates. Stop at the requested inclusive end.
const validDay = (d) =>
  typeof d === 'string' &&
  /^20\d\d-\d\d-\d\d$/.test(d) &&
  new Date(d).toISOString().slice(0, 10) === d;
export async function list({ from, to, tools, params }) {
  if (
    !validDay(from) ||
    !validDay(to) ||
    from > to ||
    Object.keys(params ?? {}).length
  )
    throw Error('Recording dates only');
  const start = from.slice(5, 7) + '/' + from.slice(8) + '/' + from.slice(0, 4);
  const output = new Map();
  for (const kind of ['D TR', 'TR D', 'MTGE']) {
    let last = from;
    for (let offset = 0; ; offset += 100) {
      const r = await tools.http.request({
        method: 'GET',
        url: 'https://www.utahcounty.gov/landrecords/DocKoi.asp',
        multiValueQueryString: {
          avKoi: [kind],
          avEntryDate: [start],
          ...(offset ? { offset: [String(offset)] } : {}),
        },
      });
      if (r.status !== 200) throw Error('Recorder list HTTP ' + r.status);
      const body = r.text();
      if (
        !body.includes('Document Search by Kind of Instrument') ||
        !body.includes('Main Menu')
      )
        throw Error('Incomplete KOI list');
      let count = 0;
      for (const row of body.split(/<tr\b/i)) {
        if (!/document\.asp\?avEntry=/i.test(row)) continue;
        const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(
          (m) => m[1].replace(/<[^>]*>/g, '').trim(),
        );
        const [code, entry, year, recorded] = cells;
        const day =
          year + '-' + recorded?.slice(0, 2) + '-' + recorded?.slice(3, 5);
        if (
          cells.length !== 6 ||
          code !== kind ||
          !/^\d{1,6}$/.test(entry) ||
          !validDay(day) ||
          !recorded.endsWith('/' + year) ||
          day < last ||
          !row.includes('avEntry=' + entry + '&avYear=' + year + '"')
        )
          throw Error('Invalid KOI row');
        last = day;
        ++count;
        if (day > to) break;
        const key = entry + '-' + year;
        if (output.has(key)) throw Error('Duplicate recording');
        output.set(key, { request_identifier: key, recording_date: day });
      }
      if (last > to || !/>Next<\/a>/i.test(body)) break;
      if (
        count !== 100 ||
        !body.includes('offset=' + (offset + 100) + '">Next')
      )
        throw Error('Unexpected KOI pagination');
    }
  }
  return [...output.values()];
}

// The Recorder opens the anonymous BMI viewer with ENTRY_NO and YR.
// Its published index fields are ENTRY_NO, PAGE_NO, YR.
const root = 'https://bmiwebdocs.utahcounty.gov/BMIWeb/';
const service = root + 'BmiSecureData.asmx/';
function document(data, entry, year) {
  const d = data.d,
    v = d?.BmiVDocuments?.[0];
  if (
    d?.DocCount !== 1 ||
    d.BmiVDocuments?.length !== 1 ||
    !Number.isSafeInteger(v.DocumentId) ||
    v.DocumentId <= 0 ||
    !Number.isSafeInteger(v.PageCount) ||
    v.PageCount < 1 ||
    v.FieldData?.join('/') !== entry + '/1/' + year
  )
    throw Error('Missing or conflicting recorded document');
  return v;
}
function pdf(data) {
  if (
    typeof data.d !== 'string' ||
    !/^https:\/\/bmiwebdocs\.utahcounty\.gov\/BMIWeb\/BMIImages\/[a-z0-9_-]+\.pdf$/i.test(
      data.d,
    )
  )
    throw Error('Missing public recorded PDF');
  return data.d;
}

export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {})
      .sort()
      .join() !== 'recording_date,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^\d{1,6}-20\d\d$/.test(input.request_identifier) ||
    !validDay(input.recording_date) ||
    !input.request_identifier.endsWith('-' + input.recording_date.slice(0, 4))
  )
    throw Error('Unchanged recording row required');
  const [entry, year] = input.request_identifier.split('-');
  async function post(name, method, args) {
    const r = await tools.http.request({
      url: service + method,
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ databaseName: '', ...args }),
    });
    if (r.status !== 200) throw Error('Recorder viewer HTTP ' + r.status);
    const json = r.json();
    await tools.capture.save(name, r);
    return json;
  }
  const record = document(
    await post('entry', 'QueryVDocs', {
      queryData: [entry, '', year],
      recordPagingNumber: 1,
    }),
    entry,
    year,
  );
  const url = pdf(
    await post('download', 'GetDocumentWithAnnotationsAsPdf', {
      documentId: record.DocumentId,
    }),
  );
  const r = await tools.http.get(url);
  if (r.status !== 200 || r.type !== 'application/pdf')
    throw Error('Missing recorded PDF, HTTP ' + r.status + ' ' + r.type);
  await tools.capture.save('scan-' + input.recording_date, r);
}
