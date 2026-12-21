function situs(street, city = null, zip = null) {
  if (
    typeof street !== 'string' ||
    /\b(?:UNKNOWN|UNASSIGNED|UNADDRESSED|UNAVAILABLE|TBD|VACANT|NONE|NULL|N A|NO ADDRESS|NOT ASSIGNED|UNNAMED|UNDETERMINED|MULTIPLE|VARIOUS|UNK)\b/i.test(
      street,
    )
  )
    throw invalidSourceRecord;
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9-]+))?$/.exec(
    street.toUpperCase().trim().replace(/\s+/g, ' '),
  );
  if (!m || !/[A-Z]/.test(m[2]) || /\b(?:APT|UNIT|SUITE|STE|PO BOX|BOX|LOT)\b| \d+$/.test(m[2]))
    throw invalidSourceRecord;
  const parts = m[2].replace(/\./g, '').split(' ');
  const dir = /^(N|S|E|W|NE|SE|NW|SW)$/;
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null;
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null;
  const suffixes = {
    WK: 'Walk',
    TR: 'Trl',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    CREEK: 'Crk',
    LANE: 'Ln',
    CIRCLE: 'Cir',
    COURT: 'Ct',
    AVENUE: 'Ave',
    BOULEVARD: 'Blvd',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    HIGHWAY: 'Hwy',
    WALK: 'Walk',
    PLACE: 'Pl',
  };
  for (const x of 'Crk Rd St Dr Ln Cir Way Ave Blvd Ct Pkwy Trl Hwy Walk Pl Pass Run Pt Sq Ter Cv Trce Loop Bnd Grv Path Vw Rdg'.split(
    ' ',
  ))
    suffixes[x.toUpperCase()] = x;
  const suffix = parts.length > 1 ? suffixes[parts.at(-1)] || null : null;
  if (suffix) parts.pop();
  if (!/[A-Z]/.test(parts.join(' '))) throw Error('Missing street name');
  if (
    city !== null &&
    (!/^[A-Z][A-Z '-]+$/i.test(city) || /^(?:UNKNOWN|NONE|TBD|NULL|UNASSIGNED|NA)$/i.test(city))
  )
    throw Error('Invalid situs city');
  if (zip !== null && !/^3\d{4}(-\d{4})?$/.test(zip)) throw Error('Invalid situs ZIP');
  return {
    country_code: 'US',
    county_name: 'Cherokee',
    state_code: 'GA',
    city_name: city?.toUpperCase() ?? null,
    postal_code: zip?.slice(0, 5) ?? null,
    plus_four_postal_code: zip?.slice(6) || null,
    street_number: m[1],
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
  };
}

// City of Canton GIS, Property Value with Percentage Change (CC BY-NC-ND 4.0).
// Review the item license and county GIS terms before redistribution.
const endpoint =
  'https://services6.arcgis.com/dpaY3zboICQILFY5/arcgis/rest/services/Property_Value_TY2024/FeatureServer/0/query';
function record(j, id) {
  if (j.error || j.exceededTransferLimit || j.features?.length !== 1)
    throw invalidSourceRecord;
  const t = j.features[0].attributes;
  const parcel_identifier = t.TINNoSpace;
  if (
    String(t.PropertyReal_ID) !== id ||
    t.Real_ID_Link?.split('/').at(-1) !== id ||
    typeof parcel_identifier !== 'string' ||
    !/^\d{2}[A-Z]\d{2}[A-Z]?\d{3}[A-Z]?$/.test(parcel_identifier) ||
    t.Tax_Link?.split('map_code=').at(-1)?.replaceAll(' ', '') !== parcel_identifier ||
    [t.TIN, t.parcel_no].some((n) => n?.replaceAll(' ', '') !== parcel_identifier) ||
    !/^\d\d-\d{4}-\d{4}$/.test(t.PIN) ||
    t.PIN !== t.PARCEL_NO2 ||
    t.PIN !== [t.LandDistrict, t.LandLot, t.UniqueID].join('-')
  )
    throw invalidSourceRecord;
  if (typeof t.Property_City !== 'string' || !t.Property_Zip)
    throw Error('Missing property city or ZIP');
  const address = situs(t.Property_Address, t.Property_City.trim(), String(t.Property_Zip));
  return { t, parcel_identifier, address };
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [c, ...others] = input.captures.captures;
  if (others.length || c?.name !== 'property' || c.request.url !== endpoint)
    throw Error('Unexpected capture');
  const req = 'source_http_request_property';
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to });
  await writeJson(req, c.request);
  const doc = input.capture_documents?.property;
  if (doc) await link('source_http_request_has_source_document', req, doc);
  async function entity(type, data, suffix = '') {
    const name = type + suffix;
    await writeJson(name, data);
    await link(type + '_has_source_http_request', name, req);
    return name;
  }

  const q = c.request.multiValueQueryString;
  const id = /^PropertyReal_ID=([1-9]\d{0,8})$/.exec(q?.where?.[0])?.[1];
  if (
    c.request.method !== 'GET' ||
    !id ||
    !Array.isArray(q.where) ||
    q.where.length !== 1 ||
    Object.keys(q).sort().join() !== 'f,outFields,returnGeometry,where' ||
    q.f?.join() !== 'json' ||
    q.outFields?.join() !== '*' ||
    q.returnGeometry?.join() !== 'false'
  )
    throw invalidSourceRecord;
  const { t, parcel_identifier, address } = record(JSON.parse(readCaptureBytes(c.name).toString()), id);
  const property = {
    parcel_identifier,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  if (t.Subdivision?.trim()) property.subdivision = t.Subdivision.trim();
  if (t.digclass === 'R') property.property_usage_type = 'Residential';
  await entity('property', property);
  await link('property_has_address', 'property', await entity('normalized_address', address));
  const label = (v) => (v?.trim() && v.trim() !== '-' ? v.trim() : null);
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      lot: label(t.Lot),
      block: label(t.Block),
      section: null,
      township: null,
      range: null,
    }),
  );
  const file = await entity('file', {
    name: 'City of Canton GIS property values, TY 2023 and 2024',
    original_url: endpoint,
  });
  await link('property_has_file', 'property', file);
  let count = 0;
  for (const tax_year of [2024, 2023]) {
    const v = (field) => t[field + '_' + String(tax_year).slice(-2) + 'TY'];
    const total = v('TOTAL_VAL'),
      land = v('LAND_VALUE'),
      res = v('RES_VAL'),
      com = v('COM_VAL'),
      other = v('OBXF_VAL');
    if ([total, land, res, com, other].every((n) => n === null || n === 'NIL')) continue;
    if (
      ![total, land, res, com, other].every((n) => Number.isFinite(n) && n >= 0) ||
      total !== land + res + com + other ||
      (tax_year === 2024 && t.CURR_VAL != null && t.CURR_VAL !== total)
    )
      throw Error('Unreconciled annual values');
    // OBXF combines other buildings with extra features, only reflected in the total.
    const key = await entity(
      'tax',
      {
        tax_year,
        property_market_value_amount: total,
        property_land_amount: land,
        property_building_amount: res + com,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      '_' + tax_year,
    );
    await link('property_has_tax', 'property', key);
    await link('tax_has_file', key, file);
    count++;
  }
  if (!count) throw Error('Missing annual assessments');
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
