function clean(v) {
  return String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}
function present(v) {
  return (
    typeof v === 'string' &&
    !!clean(v) &&
    !/\b(?:UNASSIGNED|UNAVAILABLE|UNKNOWN|UNK|NO NAME|NOT APPLICABLE|UNDEFINED|UNDEVELOPED|NOT PROVIDED|TBD|UNDETERMINED|NONE|NULL|N\/?A|PENDING|VACANT|NOT ASSIGNED|NO ADDRESS|NOT AVAILABLE|NO SITUS|UNNAMED|PO BOX|PLACEHOLDER|REDACTED|WITHHELD)\b/.test(
      clean(v),
    )
  );
}
function normalized({ number, pre, name, suffix, post, unit, city, zip }) {
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !present(name) ||
    /\b(?:APT|UNIT|SUITE|STE|BLDG|P O BOX)\b/.test(name) ||
    !/[A-Z]/.test(name) ||
    !present(city) ||
    !/^[A-Z '-]+$/.test(city) ||
    typeof zip !== 'string' ||
    !/^8[01]\d{3}(?:\d{4})?$/.test(zip) ||
    (unit && (!present(unit) || !/^(?!0+$)[A-Z0-9-]+$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    county_name: 'Douglas',
    country_code: 'US',
    state_code: 'CO',
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.length === 9 && !zip.endsWith('0000') ? zip.slice(5) : null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
  };
}
const endpoint = 'https://apps.douglas.co.us/assessor/account-query';
const base = 'https://apps.douglas.co.us/realware/DATA/';
const validId = (id) => typeof id === 'string' && /^(?!0{12})\d{12}$/.test(id);
function account(data, id) {
  const hit = data.hits?.hits?.[0],
    a = hit?._source;
  if (
    !validId(id) ||
    data.error ||
    data.timed_out !== false ||
    data._shards?.failed !== 0 ||
    data.hits?.total !== 1 ||
    data.hits?.hits?.length !== 1 ||
    a?.state_parcel_number !== id ||
    !/^R\d+$/.test(a.account_number) ||
    a.account_number !== hit._id ||
    a.account_status !== 'Active' ||
    a.land_survey?.county !== 'Douglas' ||
    a.land_survey.state !== 'Colorado'
  )
    throw invalidSourceRecord;
  return a;
}
function detailURL(a) {
  const years = a.value_history.map((x) => x.tax_year);
  if (
    !years.length ||
    years.some((y) => !Number.isInteger(y) || y < 1900 || y > 2100) ||
    new Set(years).size !== years.length
  )
    throw invalidSourceRecord;
  return base + Math.max(...years) + '/detail/' + a.account_number + '.json';
}
function checkCard(c, a) {
  const s = c.addresses?.[0],
    p = a.primary_address;
  if (
    c.isPrivate !== false ||
    c.stateParcelNumber !== a.state_parcel_number ||
    c.accountNumber !== a.account_number ||
    c.accountType !== a.account_type ||
    c.taxDistrictNumber !== a.tax_district_number ||
    clean(c.legalDescription) !== clean(a.legal_description) ||
    c.addresses?.length !== 1 ||
    s?.isPrimary !== true ||
    !p ||
    clean(s.city) !== clean(p.city) ||
    clean(s.street) !== clean(p.street_address) ||
    typeof s.zipCode !== 'string' ||
    s.zipCode.slice(0, 5) !== p.zip_code ||
    (s.state && !['CO', 'COLORADO'].includes(clean(s.state))) ||
    s.street2 ||
    (s.unit && clean(s.unit) !== clean(p.unit_number)) ||
    (s.unitNumber && clean(s.unitNumber) !== clean(p.unit_number)) ||
    (c.subdivision?.name && clean(c.subdivision.name) !== clean(a.subdivision?.name))
  )
    throw invalidSourceRecord;
  const parts = {
    number: clean(p.address_number),
    pre: clean(p.pre_direction_code),
    name: clean(p.street_name),
    suffix: clean(p.street_type),
    post: clean(p.post_direction_code),
    unit: clean(p.unit_number),
    city: clean(p.city),
    zip: s.zipCode,
  };
  const line = [parts.number, parts.pre, parts.name, parts.suffix, parts.post]
    .filter(Boolean)
    .join(' ');
  const full = clean(s.street);
  if (
    parts.unit
      ? !(
          full.startsWith(line + ' ') &&
          full.slice(line.length + 1).replace(/^(?:(?:UNIT|APT|SUITE|STE) |# ?)/, '') === parts.unit
        )
      : line !== full
  )
    throw invalidSourceRecord;
  return normalized(parts);
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const json = async (name) => JSON.parse(await readCapture(name));
  let seq = 0;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + ++seq });
  const save = async (type, name, value, source) => {
    await writeJson(name, value);
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source);
  };
  for (const { name, request } of captures) {
    const source = 'source_http_request_' + name.replace(/-/g, '_');
    await writeJson(source, request);
    const doc = input.capture_documents?.[name];
    if (doc) await link('source_http_request_has_source_document', source, doc);
  }
  if (captures.length !== 2) throw invalidSourceRecord;
  const request = captures.find((x) => x.name === 'account')?.request;
  const id = request?.json?.query?.term?.state_parcel_number;
  const a = account(await json('account'), id);
  const url = detailURL(a);
  const detail = captures.find((x) => x.name === 'card')?.request;
  if (
    request.method !== 'POST' ||
    request.url !== endpoint ||
    Object.keys(request.json).sort().join() !== 'query,size' ||
    Object.keys(request.json.query).join() !== 'term' ||
    request.json.size !== 2 ||
    Object.keys(request.json.query.term).length !== 1 ||
    detail?.method !== 'GET' ||
    detail.url !== url ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier, input.parcel_id].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  const c = await json('card');
  const address = checkCard(c, a);
  await save('normalized_address', 'normalized_address', address, 'account');
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request_card',
  );
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(c.legalDescription) || null,
  };
  if (c.subdivision?.name) property.subdivision = c.subdivision.name;
  if (c.zoningCode) property.zoning = c.zoningCode;
  if (c.accountType === 'Residential') property.property_usage_type = 'Residential';
  const b = c.buildings?.length === 1 ? c.buildings[0] : null;
  const style = b?.styles?.length === 1 ? b.styles[0] : null;
  if (c.buildings?.length) property.build_status = 'Improved';
  if (style) {
    if (/^[12]\d{3}$/.test(style.builtYear))
      property.property_structure_built_year = Number(style.builtYear);
    if (Number.isInteger(style.totalUnitCount) && style.totalUnitCount > 0)
      property.number_of_units = style.totalUnitCount;
    if (/^Townhouse/.test(style.styleCodeDescription))
      property.structure_form = 'TownhouseRowhouse';
  }
  await save('property', 'property', property, 'card');
  await link('property_has_address', 'property', 'normalized_address');
  const lot = clean(c.legalDescription).match(/^LOT #?([\w-]+)/)?.[1];
  const block = clean(c.legalDescription).match(/\bBL(?:OC)?K ([\w-]+)/)?.[1];
  const code = (x) =>
    clean(x)
      .replace(/[^A-Z0-9]/g, '')
      .replace(/^0+(?=\d)/, '');
  const platted = a.subdivision;
  const indexedBlock = clean(platted?.block).replace(/^0+$/, '');
  const indexedLot = clean(platted?.lot).replace(/^0+$/, '');
  if (
    (lot && indexedLot && code(lot) !== code(indexedLot)) ||
    (block && indexedBlock && code(block) !== code(indexedBlock)) ||
    ['township', 'section', 'range'].some((k) => code(c[k]) !== code(a.land_survey[k]))
  )
    throw invalidSourceRecord;
  const coords = a.geo_location?.split(',').map(Number);
  if (coords && (coords.length !== 2 || coords[0] !== c.latitude || coords[1] !== c.longitude))
    throw invalidSourceRecord;
  await save(
    'location',
    'location',
    {
      latitude: c.latitude,
      longitude: c.longitude,
      lot: lot || indexedLot || null,
      block: block || indexedBlock || null,
      township: c.township || null,
      range: c.range || null,
      section: c.section || null,
    },
    'card',
  );
  await link('location_has_source_http_request', 'location', 'source_http_request_account');
  await link('property_has_location', 'property', 'location');
  if (!c.sales?.length) throw invalidSourceRecord;
  // Assessor search carries an explicit multi-parcel flag and also indexes non-transfers.
  const transfers = a.sales.filter((s) => s.non_sale === false);
  if (transfers.length !== c.sales.length || a.sales.some((s) => typeof s.non_sale !== 'boolean'))
    throw invalidSourceRecord;
  const sales = [...c.sales].sort(
    (x, y) =>
      y.date.localeCompare(x.date) ||
      String(y.recordingNumber).localeCompare(String(x.recordingNumber)),
  );
  const seen = new Set();
  for (const [i, s] of sales.entries()) {
    const key = 'sales_history_' + i;
    const day = s.date.slice(0, 10);
    const matches = transfers.filter((x) => x.recording_number === s.recordingNumber);
    const r = matches[0];
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      new Date(day).toISOString().slice(0, 10) !== day ||
      typeof s.recordingNumber !== 'string' ||
      !s.recordingNumber.trim() ||
      seen.has(s.recordingNumber) ||
      matches.length !== 1 ||
      r.sale_date !== day ||
      r.sale_price !== s.price ||
      clean(r.deed_type) !== clean(s.deedType) ||
      clean(r.grantee) !== clean(s.grantee) ||
      clean(r.grantor) !== clean(s.grantor) ||
      clean(r.book) !== clean(s.book) ||
      clean(r.page) !== clean(s.page)
    )
      throw invalidSourceRecord;
    seen.add(s.recordingNumber);
    const sale = { ownership_transfer_date: day };
    if (r.multi_parcel === false && Number.isFinite(s.price) && s.price >= 0)
      sale.purchase_price_amount = s.price;
    await save('sales_history', key, sale, 'card');
    await link('sales_history_has_source_http_request', key, 'source_http_request_account');

    // Sales History permits one property and file edge. Each older
    // transfer is linked to the same source, with deeds and parties in County.
    if (i === 0) {
      await save(
        'file',
        'file',
        { name: 'Douglas County assessor sales', original_url: url },
        'card',
      );
      await link('property_has_file', 'property', 'file');
      await link('property_has_sales_history', 'property', key);
      await link('sales_history_has_file', key, 'file');
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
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
