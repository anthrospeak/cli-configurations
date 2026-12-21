// Two disjoint editions of the county building permit register. The calendar
// field is the data entry date. It cannot establish a day of issuance.
const editions = [
  {
    key: 'archive',
    service: 'Building_Permits_WFL1',
    oid: 'FID',
    date: 'DateInput',
    permit: 'PermitNum',
    parcel: 'ParcelID',
    street: 'Street',
    zip: 'ZipCode',
  },
  {
    key: 'y2020',
    service: 'Building_Permits_2020',
    oid: 'OBJECTID_1',
    date: 'Date_Input',
    permit: 'Permit__',
    parcel: 'Parcel_ID',
    street: 'Road_Stree',
    zip: 'Zip_Code',
  },
];
const url = (e) =>
  'https://services2.arcgis.com/5ckbIY7K9TUKoseK/arcgis/rest/services/' +
  e.service +
  '/FeatureServer/0/query';
const fields = (e) => [
  e.oid,
  e.date,
  e.permit,
  ...(e.key === 'archive' ? ['Permit'] : []),
  e.parcel,
  'Address',
  'Pre',
  e.street,
  'Suffix',
  'City',
  'State',
  e.zip,
  'Category',
];
const validDate = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const validId = (id) => typeof id === 'string' && /^[1-9]\d{0,14}$/.test(id);
function key(s) {
  if (typeof s !== 'string') return null;
  const [tag, id, ...extra] = s.split('-');
  const e = editions.find((item) => item.key === tag);
  return e && validId(id) && !extra.length ? { e, id } : null;
}
// Read the decimal tokens as strings before JSON decoding. Never round identifiers.
function parse(text) {
  return JSON.parse(
    text.replace(
      /("(?:FID|OBJECTID_1|PermitNum|Permit|Permit__)"\s*:\s*)(\d+)(?=\s*[,}])/g,
      '$1"$2"',
    ),
  );
}
function request(e, id, day) {
  return {
    url: url(e),
    method: 'GET',
    multiValueQueryString: {
      where: [e.oid + ' = ' + id + ' AND ' + e.date + " = DATE '" + day + "'"],
      outFields: [fields(e).join(',')],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, e, id, day) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.[e.oid] === id &&
    a[e.date] === Date.parse(day) &&
    Object.keys(a).length === fields(e).length &&
    fields(e).every((k) => Object.hasOwn(a, k))
  );
}
export async function list({ from, to, params, tools }) {
  if (
    !validDate(from) ||
    !validDate(to) ||
    from > to ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_DATE_RANGE');
  const rows = [],
    seen = new Set();
  let total = 0;
  for (const e of editions) {
    const where = [
      e.date +
        " >= DATE '" +
        from +
        "' AND " +
        e.date +
        " <= DATE '" +
        to +
        "'",
    ];
    async function query(options) {
      const r = await tools.http.request({
        url: url(e),
        method: 'GET',
        multiValueQueryString: {
          where,
          returnGeometry: ['false'],
          f: ['json'],
          ...options,
        },
      });
      if (r.status !== 200) throw Error('PERMIT_QUERY_FAILED');
      const data = parse(r.text());
      if (!data || data.error) throw Error('PERMIT_LIST_FAILED');
      return data;
    }
    const { count } = await query({ returnCountOnly: ['true'] });
    if (!Number.isSafeInteger(count) || count < 0) throw Error('INVALID_COUNT');
    total += count;
    let offset = 0;
    while (offset < count) {
      const page = await query({
        outFields: [e.oid + ',' + e.date],
        orderByFields: [e.oid + ' ASC'],
        resultOffset: [String(offset)],
        resultRecordCount: ['500'],
      });
      if (!Array.isArray(page.features) || !page.features.length)
        throw Error('MISSING_PAGE');
      for (const f of page.features) {
        const id = f.attributes?.[e.oid],
          entry = f.attributes?.[e.date];
        if (
          !validId(id) ||
          !Number.isSafeInteger(entry) ||
          entry % 86400000 ||
          entry < Date.parse(from) ||
          entry > Date.parse(to)
        )
          throw Error('INVALID_PERMIT_ROW');
        const request_identifier = e.key + '-' + id;
        if (seen.has(request_identifier)) throw Error('DUPLICATE_PERMIT_ROW');
        seen.add(request_identifier);
        rows.push({
          request_identifier,
          entered: new Date(entry).toISOString().slice(0, 10),
        });
      }
      offset += page.features.length;
      if (
        offset > count ||
        Boolean(page.exceededTransferLimit) !== offset < count
      )
        throw Error('PERMIT_COUNT_CONFLICT');
    }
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
  const row = key(input?.request_identifier),
    day = input?.entered;
  if (
    !row ||
    !validDate(day) ||
    Object.keys(input).length !== 2 ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_LIST_ROW');
  const { e, id } = row;
  const r = await tools.http.request(request(e, id, day));
  if (r.status !== 200 || !exact(parse(r.text()), e, id, day))
    throw Error('INVALID_PERMIT_RESPONSE');
  await tools.capture.save('permit', r);
}
