const url =
  'https://services2.arcgis.com/CfhoRi2v351nuUH7/arcgis/rest/services/DC_OL_DCPIAdvanced_VIEW/FeatureServer/6/query';
function where(id) {
  return "TAXPIN='" + id + "'";
}
function identifier(r) {
  if (
    r.Parcel_Status !== 'A' ||
    (r.PICTURE_ID && r.PICTURE_ID.replaceAll('-', '') !== r.TAXPIN) ||
    (r.PLAT_ID && !r.TAXPIN.startsWith(r.PLAT_ID))
  )
    throw Error('Inactive or conflicting Dakota PIN');
  return r.TAXPIN;
}

function parcelQuery(id) {
  if (typeof id !== 'string' || !/^(?!0{12})\d{12}$/.test(id))
    throw Error('Expected 12 digit Dakota parcel ID');
  return {
    where: [where(id)],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  };
}
function getRow(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw Error('Expected one complete parcel feature');
  return data.features[0].attributes;
}

function sales(r) {
  // The property layer reports both improved and vacant transfers.
  return rows(
    [
      [r.SALE_DATE, r.SALE_VALUE, r.SALE_YR],
      [r.VSALES_DATE, r.VSALE_VAL, r.VSALE_YR],
    ],
    r.Legal,
  );
}
function countWhere(date, price) {
  return (
    "(SALE_DATE=DATE '" +
    date +
    "' AND SALE_VALUE=" +
    price +
    ") OR (VSALES_DATE=DATE '" +
    date +
    "' AND VSALE_VAL=" +
    price +
    ')'
  );
}

function rows(entries, legal) {
  const result = [];
  for (const [stamp, amount, year] of entries) {
    if (stamp == null || stamp === 0 || stamp === -9999) {
      if (amount > 0 || year > 0) throw Error('Incomplete sale date');
      continue;
    }
    if (!Number.isSafeInteger(stamp) || stamp % 86400000 !== 0)
      throw Error('Invalid sale timestamp');
    const date = new Date(stamp).toISOString().slice(0, 10);
    if (
      date < '1901-01-01' ||
      date > '2099-12-31' ||
      (year > 0 && Number(date.slice(0, 4)) !== year)
    )
      throw Error('Invalid or conflicting sale year');
    const price =
      Number.isSafeInteger(amount) &&
      amount > 0 &&
      !/\b(MULTI(?:PLE)?[- ]?(?:PARCEL|PID|PROPERTY)|BULK SALE|PARCELS|PIDS)\b/i.test(legal)
        ? amount
        : null;
    const prev = result.find((x) => x.date === date);
    if (prev && prev.price !== price) throw Error('Conflicting same-day transfers');
    if (!prev)
      result.push({
        date,
        price,
        query: price
          ? { where: [countWhere(date, price)], returnCountOnly: ['true'], f: ['json'] }
          : null,
      });
  }

  return result.sort((a, b) => (a.date < b.date ? 1 : -1));
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id is accepted');
  async function request(name, query) {
    const reply = await tools.http.request({ url, method: 'GET', multiValueQueryString: query });
    if (reply.status !== 200) throw Error('Parcel query HTTP ' + reply.status);
    const data = reply.json();
    if (data.error || data.exceededTransferLimit) throw Error('Incomplete query');
    await tools.capture.save(name, reply);
    return data;
  }
  const row = getRow(await request('parcel', parcelQuery(input.parcel_id)));
  if (identifier(row) !== input.parcel_id) throw Error('Returned PIN differs');
  for (const [i, sale] of sales(row).entries()) {
    if (!sale.query) continue;
    const { count } = await request('allocation' + i, sale.query);
    if (!Number.isSafeInteger(count) || count < 1) throw Error('Invalid sale count');
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
