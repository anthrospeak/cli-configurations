const root = 'https://maps.bouldercounty.org/arcgis/rest/services/CamaView/';
const parcelFields =
  'OBJECTID,sub,Township,Range,Block,Lot,AccountNo,ParcelNo,LegalDscr,AccountType,StreetNum,PropertyAddress,EstLandSqft,EstLandAcres,Latitude,Longitude,Section_,str_num,str_pfx,str,str_sfx,str_unit,city';
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (x) => clean(x).toUpperCase();
function parcelRecord(rows, id) {
  if (
    rows.length !== 1 ||
    rows[0].ParcelNo !== id ||
    !/^(?!0{12})\d{12}$/.test(id) ||
    !/^[RM]\d{7}$/.test(rows[0].AccountNo)
  )
    throw invalidSourceRecord;
  return rows[0];
}
function rowsOf(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes);
}
function endpoint(view) {
  return root + view + '/MapServer/' + (view.startsWith('PropSearch_') ? '1' : '0') + '/query';
}
function selector(id) {
  return "ParcelNo='" + id + "'";
}
function checkRows(rows, p) {
  for (const row of rows) {
    if (
      row.ParcelNo !== p.ParcelNo ||
      row.AccountNo !== p.AccountNo ||
      upper(row.PropertyAddress) !== upper(p.PropertyAddress) ||
      (row.AccountType && upper(row.AccountType) !== upper(p.AccountType))
    )
      throw invalidSourceRecord;
  }
}

const views = { sales: 'PropSearch_SALES' };

// Count uses of each priced instrument in this same sales table. Include padded variants
// for comparison only. Preserve the published reception text in the source references.
function receipts(rows) {
  const codes = new Set();
  for (const row of rows) {
    const ref = row.DeedReceptionNo;
    if (!(row.SalePrice > 0) || !ref) continue;
    if (typeof ref !== 'string' || !/^\d{1,12}$/.test(ref)) throw Error('Invalid reception number');
    const n = ref.replace(/^0+(?=\d)/, '');
    for (let i = n.length; i <= Math.max(8, ref.length); i++)
      codes.add("'" + n.padStart(i, '0') + "'");
  }
  return codes.size ? 'DeedReceptionNo IN (' + [...codes].sort().join(',') + ')' : null;
}
const receptionFields = 'OBJECTID,DeedReceptionNo,ParcelNo,AccountNo,SaleDate,SalePrice';

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  async function link(type, from, to) {
    await writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to });
  }
  async function entity(name, value, ...sources) {
    await writeJson(name, value);
    for (const source of sources)
      await link(
        name.replace(/_\d+$/, '') + '_has_source_http_request',
        name,
        'source_http_request_' + source,
      );
  }

  const requests = new Map(input.captures.captures.map((c) => [c.name, c.request]));
  const id = requests
    .get('parcel')
    ?.multiValueQueryString?.where?.[0]?.match(/^ParcelNo='(\d{12})'$/)?.[1];
  if (
    !id ||
    requests.size !== input.captures.captures.length ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id)
  )
    throw invalidSourceRecord;
  const data = {};
  async function read(name, view, where, fields = '*') {
    const req = requests.get(name);
    if (
      req?.method !== 'GET' ||
      req.url !== endpoint(view) ||
      req.multiValueQueryString?.where?.join() !== where ||
      req.multiValueQueryString?.outFields?.join() !== fields
    )
      throw Error('Mismatched CamaView query: ' + name);
    await writeJson('source_http_request_' + name, req);
    data[name] = JSON.parse(await readCapture(name));
    return rowsOf(data[name]);
  }
  const p = parcelRecord(
    await read('parcel', 'ParcelPropertyView', selector(id), parcelFields),
    id,
  );
  const rows = {};
  for (const [name, view] of Object.entries(views)) {
    rows[name] = await read(name, view, selector(id));
    checkRows(rows[name], p);
  }
  const where = receipts(rows.sales);
  const receptions = where ? await read('receptions', views.sales, where, receptionFields) : [];
  if (Object.keys(data).length !== requests.size) throw Error('Unexpected capture');
  const num = clean(p.StreetNum),
    pre = upper(p.str_pfx),
    street = upper(p.str),
    suffix = upper(p.str_sfx),
    unit = upper(p.str_unit),
    city = upper(p.city);
  const full = [num, pre, street, suffix, unit, city].filter(Boolean).join(' ');
  if (
    !/^[1-9]\d*$/.test(num) ||
    /^(?:NA|UNK|TBA)$/.test(unit) ||
    String(p.str_num) !== num ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9 .'-]+$/.test(street) ||
    (pre && !/^(?:N|S|[NS]?[EW])$/.test(pre)) ||
    (suffix && !/^[A-Z]+$/.test(suffix)) ||
    (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (city && !/^[A-Z .'-]+$/.test(city)) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|NO ADDRESS|UNNAMED|NOT ASSIGNED|VACANT|ADDRESS PENDING|APT|UNIT|SUITE|STE|LOT|SPACE)\b/.test(
      full,
    ) ||
    full !== upper(p.PropertyAddress)
  )
    throw invalidSourceRecord;
  const site = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Boulder',
    street_number: num,
    street_name: street,
    street_pre_directional_text: pre || null,
    street_post_directional_text: null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null,
    city_name: city === 'UNINCORPORATED' ? null : city || null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  };
  const location = {
    township: clean(p.Township) || null,
    range: clean(p.Range) || null,
    section: clean(p.Section_) || null,
    block: clean(p.Block) || null,
    lot: clean(p.Lot) || null,
  };
  if (clean(p.Latitude) || clean(p.Longitude)) {
    const latitude = Number(p.Latitude),
      longitude = Number(p.Longitude);
    if (!(latitude > 39 && latitude < 41 && longitude > -106 && longitude < -104))
      throw invalidSourceRecord;
    Object.assign(location, { latitude, longitude });
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(p.LegalDscr) || null,
    subdivision: clean(p.sub) || null,
  };
  const account = upper(p.AccountType);
  if (account === 'RESIDENTIAL CONDO')
    Object.assign(property, { property_type: 'Condominium', ownership_estate_type: 'Condominium' });
  if (account === 'MANUFACTURED HOME') property.property_type = 'ManufacturedHome';
  if (['RESIDENTIAL', 'RESIDENTIAL CONDO', 'MANUFACTURED HOME'].includes(account))
    property.property_usage_type = 'Residential';
  if (['AGRICULTURAL', 'COMMERCIAL', 'INDUSTRIAL'].includes(account))
    property.property_usage_type = account[0] + account.slice(1).toLowerCase();
  if (account === 'VACANT LAND')
    Object.assign(property, { property_type: 'VacantLand', build_status: 'VacantLand' });
  const sources = ['parcel'];

  await entity('property', property, ...sources);
  await entity('normalized_address', site, 'parcel');
  await entity('location', location, 'parcel');
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_location', 'property', 'location');

  // The assessor's help manual identifies sales by positive price. The same
  // table also indexes plats and other documents affecting legal descriptions.
  const byRef = (x) => x.replace(/^0+(?=\d)/, '');
  const records = rows.sales.filter(
    (r) => r.DeedReceptionNo || r.SaleDate != null || r.SalePrice != null || r.DeedType,
  );
  if (!records.some((r) => r.SalePrice > 0)) throw Error('No assessor-confirmed sale');
  const ids = new Set();
  for (const r of records) {
    if (
      !Number.isSafeInteger(r.OBJECTID) ||
      ids.has(r.OBJECTID) ||
      !Number.isSafeInteger(r.SaleDate) ||
      r.SaleDate === 0 ||
      (r.SalePrice != null && (!Number.isFinite(r.SalePrice) || r.SalePrice < 0))
    )
      throw Error('Missing, duplicate or invalid sale evidence');
    ids.add(r.OBJECTID);
  }
  const selection = new Set(
    records
      .filter((r) => r.SalePrice > 0 && r.DeedReceptionNo)
      .map((r) => byRef(r.DeedReceptionNo)),
  );
  if (receptions.some((r) => !selection.has(byRef(r.DeedReceptionNo))))
    throw Error('Unexpected reception');
  records.sort((a, b) => b.SaleDate - a.SaleDate || b.OBJECTID - a.OBJECTID);
  let n = 0;
  for (const [i, r] of records.entries()) {
    const date = new Date(r.SaleDate).toISOString().slice(0, 10);
    if (date < '1800-01-01' || date === '1899-12-30' || date === '1900-01-01')
      throw invalidSourceRecord;
    const ref = r.DeedReceptionNo;
    const file = 'file_' + (i + 1);
    const clause =
      ref && /^\d+$/.test(ref)
        ? "ParcelNo='" + id + "' AND DeedReceptionNo='" + ref + "'"
        : "ParcelNo='" + id + "' AND OBJECTID=" + r.OBJECTID;
    await entity(
      file,
      {
        name: ['Boulder County assessor', date, r.DeedType, ref].filter(Boolean).join(' '),
        original_url:
          endpoint(views.sales) +
          '?where=' +
          encodeURIComponent(clause).replace(/'/g, '%27') +
          '&outFields=%2A&f=json',
      },
      'sales',
    );
    await link('property_has_file', 'property', file);
    if (!(r.SalePrice > 0)) continue;
    const sale = { ownership_transfer_date: date };
    if (ref) {
      const hits = receptions.filter((a) => byRef(a.DeedReceptionNo) === byRef(ref));
      if (
        hits.filter(
          (a) =>
            a.AccountNo === p.AccountNo &&
            a.ParcelNo === id &&
            a.DeedReceptionNo === ref &&
            a.SaleDate === r.SaleDate &&
            a.SalePrice === r.SalePrice,
        ).length !== 1
      )
        throw invalidSourceRecord;
      if (hits.length === 1) sale.purchase_price_amount = r.SalePrice;
    }
    const key = 'sales_history_' + ++n;
    await entity(key, sale, 'sales', ...(ref ? ['receptions'] : []));
    // Both direct links are singular. Older sales remain linked to their source.
    if (n === 1) {
      await link('property_has_sales_history', 'property', key);
      await link('sales_history_has_file', key, file);
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('s')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
