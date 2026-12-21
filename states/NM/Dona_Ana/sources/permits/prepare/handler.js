// City of Las Cruces, historical TIDD issued building permits.
const url =
  'https://services1.arcgis.com/ejcbAsQEUUGWEyzb/arcgis/rest/services/Building_Permits_in_TIDD__by_FY__WFL1/FeatureServer/13/query';
const validNumber = (n) =>
  typeof n === 'string' && /^[A-Z0-9][A-Z0-9.-]{1,64}$/.test(n);
function day(t) {
  if (
    !Number.isSafeInteger(t) ||
    ![0, 6, 7].includes((t % 86400000) / 3600000) ||
    t < Date.UTC(1900, 0, 1) ||
    t >= Date.UTC(2100, 0, 1)
  )
    throw Error('INVALID_DATE');
  return new Date(t).toISOString().slice(0, 10);
}
function nextDay(date) {
  return new Date(Date.parse(date + 'T00:00:00Z') + 86400000)
    .toISOString()
    .slice(0, 10);
}
function request(number, issueDate) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [
        "Permit_Number='" +
          number +
          "' AND Issued_Date >= DATE '" +
          issueDate +
          "' AND Issued_Date < DATE '" +
          nextDay(issueDate) +
          "'",
      ],
      outFields: [
        'Permit_Number,Issued_Date,Permit_Location,Permit_Type,RecTypeGrp,TotalFeeInvoiced',
      ],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}

async function get(tools, req) {
  const response = await tools.http.request(req);
  if (response.status !== 200) throw Error('Permits HTTP ' + response.status);
  const data = response.json();
  if (data?.error || !Array.isArray(data?.features))
    throw Error('INVALID_PERMIT_RESPONSE');
  return { response, data };
}
function validDate(d) {
  return (
    typeof d === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    day(Date.parse(d + 'T00:00:00Z')) === d
  );
}
export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !validDate(from) ||
    !validDate(to) ||
    from > to
  )
    throw Error('EXPECTED_DATES_ONLY');
  const end = nextDay(to);
  const where = [
    `Issued_Date >= DATE '${from}' AND Issued_Date < DATE '${end}'`,
  ];
  const rows = [],
    seen = new Set();
  const count = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: { where, returnCountOnly: ['true'], f: ['json'] },
  });
  if (count.status !== 200) throw Error('COUNT_UNAVAILABLE');
  const result = count.json(),
    total = result?.count;
  if (result?.error || !Number.isSafeInteger(total) || total < 0)
    throw Error('INVALID_COUNT');
  while (rows.length < total) {
    const { data } = await get(tools, {
      url,
      method: 'GET',
      multiValueQueryString: {
        where,
        outFields: ['Permit_Number,Issued_Date'],
        returnGeometry: ['false'],
        orderByFields: ['Issued_Date ASC,Permit_Number ASC'],
        resultOffset: [String(rows.length)],
        resultRecordCount: ['200'],
        f: ['json'],
      },
    });
    if (!data.features.length) throw Error('INCOMPLETE_LIST');
    for (const f of data.features) {
      const number = f.attributes.Permit_Number,
        date = day(f.attributes.Issued_Date);
      if (!validNumber(number) || seen.has(number) || date < from || date > to)
        throw Error('INVALID_LIST_ROW');
      rows.push({ request_identifier: number, issue_date: date });
      seen.add(number);
    }
    if (
      rows.length > total ||
      (rows.length === total && data.exceededTransferLimit)
    )
      throw Error('COUNT_MISMATCH');
  }
  return {
    rows,
    portal_total: total,
    listed_count: rows.length,
    truncated: false,
    gaps: [],
  };
}
export async function fetch({ input, params, tools }) {
  const number = input?.request_identifier;
  if (
    Object.keys(params ?? {}).length ||
    !validNumber(number) ||
    Object.keys(input).sort().join() !== 'issue_date,request_identifier' ||
    !validDate(input.issue_date)
  )
    throw Error('EXPECTED_LIST_ROW');
  const { response, data } = await get(
    tools,
    request(number, input.issue_date),
  );
  const a = data.features[0]?.attributes;
  if (
    data.exceededTransferLimit ||
    data.features.length !== 1 ||
    a?.Permit_Number !== number ||
    day(a.Issued_Date) !== input.issue_date
  )
    throw Error('PERMIT_DETAIL_MISMATCH');
  await tools.capture.save('permit', response);
}
