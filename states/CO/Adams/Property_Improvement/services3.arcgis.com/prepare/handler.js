// Eye on Adams publishes case opening dates (UTC), not permit issue dates.
const url =
  'https://services3.arcgis.com/4PNQOtAivErR7nbT/ArcGIS/rest/services/Building_Permits_Eye_On_Adams/FeatureServer/0/query';
const validDate = (d) =>
  typeof d === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
const validId = (id) => typeof id === 'string' && /^BDP\d{2}-\d+$/.test(id);

async function query(tools, where, fields) {
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  });
  if (response.status !== 200) throw Error('Building permits HTTP ' + response.status);
  const data = response.json();
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Invalid or incomplete building permit response');
  return { response, rows: data.features.map((f) => f.attributes) };
}
function selector(row) {
  if (
    row.ApplicationStatus !== 'Permit Issued' ||
    row.REC_STATUS !== 'A' ||
    !validId(row.RecordID_) ||
    !Number.isSafeInteger(row.CaseOpened)
  )
    throw Error('Expected an active issued permit');
  return {
    request_identifier: row.RecordID_,
    case_opened: new Date(row.CaseOpened).toISOString().slice(0, 10),
  };
}
export async function list({ tools, from, to, params = {} }) {
  if (Object.keys(params).length || !validDate(from) || !validDate(to) || from > to)
    throw Error('Expected only an inclusive date range');
  const out = [],
    seen = new Set();
  for (let day = from; day <= to; ) {
    const next = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
    const { rows } = await query(
      tools,
      "CaseOpened >= DATE '" +
        day +
        "' AND CaseOpened < DATE '" +
        next +
        "' AND REC_STATUS='A' AND ApplicationStatus='Permit Issued' AND RecordID_ LIKE 'BDP%'",
      'RecordID_,CaseOpened,ApplicationStatus,REC_STATUS',
    );
    for (const row of rows) {
      const item = selector(row);
      if (item.case_opened !== day || seen.has(item.request_identifier))
        throw Error('Conflicting permit day or duplicate ID');
      seen.add(item.request_identifier);
      out.push(item);
    }
    day = next;
  }
  return out.sort(
    (a, b) =>
      a.case_opened.localeCompare(b.case_opened) ||
      a.request_identifier.localeCompare(b.request_identifier),
  );
}
export async function fetch({ tools, input, params = {} }) {
  if (
    Object.keys(params).length ||
    !input ||
    Object.keys(input).sort().join() !== 'case_opened,request_identifier' ||
    !validDate(input.case_opened) ||
    !validId(input.request_identifier)
  )
    throw Error('Expected one unmodified Eye on Adams list row');
  const { rows, response } = await query(
    tools,
    "RecordID_='" + input.request_identifier + "'",
    '*',
  );
  if (rows.length !== 1) throw Error('Missing or duplicate permit');
  const item = selector(rows[0]);
  if (
    item.request_identifier !== input.request_identifier ||
    item.case_opened !== input.case_opened
  )
    throw Error('Permit identifier or opening date mismatch');
  await tools.capture.save('permit', response);
}
