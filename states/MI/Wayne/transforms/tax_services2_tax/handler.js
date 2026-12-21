const endpoint =
  'https://services2.arcgis.com/qvkbeam7Wirps6zC/arcgis/rest/services/tentative_assessment_roll_2026/FeatureServer/0/query';
const key = 'parcel_id';
const clean = (s) => (s == null ? '' : String(s).trim().toUpperCase().replace(/\s+/g, ' '));
function validStreet(name) {
  if (
    !/[A-Z]/.test(name) ||
    /\b(?:UNKNOWN|NOT AVAILABLE|NO SITE|NO SITUS|UNDETERMINED|UNASSIGNED|UNNAMED|VACANT|NULL|NONE|TBD|UNAVAILABLE|NO ADDRESS|NOT ASSIGNED|N\/?A|LOT|UNIT|APT|SUITE|STE)\b|#/.test(
      name,
    )
  )
    throw invalidSourceRecord;
}
function postal(raw) {
  const zip = clean(raw);
  if (zip && !/^48\d{3}$/.test(zip)) throw Error('Invalid property ZIP');
  return zip || null;
}
function suffix(s) {
  if (!s) return null;
  const forms = {
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    DRIVE: 'DR',
    LANE: 'LN',
    PLACE: 'PL',
    COURT: 'CT',
    HIGHWAY: 'HWY',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    CIRCLE: 'CIR',
  };
  const v = forms[s] || s;
  return v[0] + v.slice(1).toLowerCase();
}
function site(number, name, dir, type, unit, city, zip) {
  validStreet(name);
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (dir && !/^(N|E|S|W|NE|NW|SE|SW)$/.test(dir)) ||
    (unit && !/^(?!UNKNOWN$|NULL$|NONE$|TBD$|NA$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'MI',
    county_name: 'Wayne',
    city_name: city || null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: dir || null,
    street_post_directional_text: null,
    street_suffix_type: suffix(type),
    unit_identifier: unit || null,
    postal_code: postal(zip),
    plus_four_postal_code: null,
    route_number: null,
  };
}

function address(r) {
  const number = clean(r.street_number),
    dir = clean(r.street_prefix),
    name = clean(r.street_name),
    unit = clean(r.unit_number);
  const base = [number, dir, name].filter(Boolean).join(' ');
  const printed = clean(r.address);
  if (!printed || !number || !name) throw Error('Missing property address components');
  const match = printed.match(/ (?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9-]+)$/);
  if (match && unit && unit !== match[1]) throw invalidSourceRecord;
  const street = match ? printed.slice(0, match.index) : printed;
  let type = clean(r.street_type);
  // The roll has no separate suffix field. Accept only an explicit trailing street type.
  if (
    !type &&
    street.startsWith(base + ' ') &&
    /^(ST|AVE|BLVD|RD|LN|CT|DR|PL|TER|HWY|CIR|PKWY|WAY)$/.test(street.slice(base.length + 1))
  )
    type = street.slice(base.length + 1);
  if (street !== base && street !== base + ' ' + type) throw invalidSourceRecord;
  return site(number, name, dir, type, unit || match?.[1], null, r.zip_code);
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const manifest = input.captures;
  if (manifest.captures?.length !== 1 || manifest.captures[0].name !== 'record')
    throw invalidSourceRecord;
  const req = manifest.captures[0].request,
    q = req.multiValueQueryString;
  const d = JSON.parse(await readCapture('record'));
  if (
    req.method !== 'GET' ||
    req.url !== endpoint ||
    q?.where?.length !== 1 ||
    q.f?.[0] !== 'json' ||
    Object.values(q).some((v) => !Array.isArray(v) || v.length !== 1) ||
    q.outFields?.[0] !== '*' ||
    q.returnGeometry?.[0] !== 'false' ||
    q.outSR?.[0] !== '4326' ||
    d.error ||
    d.exceededTransferLimit ||
    !Array.isArray(d.features) ||
    d.features.length !== 1
  )
    throw invalidSourceRecord;
  const rows = d.features.map((f) => f.attributes),
    r = rows[0];
  const where = q.where[0];
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to });
  }
  async function emit(type, value, tag = '') {
    const name = type + tag;
    await writeJson(name, value);
    await link(type + '_has_source_http_request', name, 'source_http_request_record');
    return name;
  }
  await writeJson('source_http_request_record', req);
  const original_url =
    endpoint +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/\*/g, '%2A').replace(/'/g, '%27'),
      )
      .join('&');

  const id = r[key];
  if (Object.keys(q).sort().join() !== 'f,outFields,outSR,returnGeometry,where')
    throw Error('Unexpected parcel selectors');
  if (
    typeof id !== 'string' ||
    !/^(?=.*[1-9])[0-9][A-Za-z0-9.-]{4,34}$/.test(id) ||
    where !== key + "='" + id + "'" ||
    rows.some((row) => row[key] !== id) ||
    (manifest.request_identifier != null && manifest.request_identifier !== id)
  )
    throw invalidSourceRecord;
  const addr = address(r);
  await emit('normalized_address', addr);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  const location = { township: null, range: null, section: null, block: null, lot: null };
  async function publish() {
    await emit('property', property);
    await emit('location', location);
    await emit('file', { name: 'Detroit tentative assessment roll 2026 ' + id, original_url });
    await link('property_has_address', 'property', 'normalized_address');
    await link('property_has_location', 'property', 'location');
    await link('property_has_file', 'property', 'file');
  }

  property.property_legal_description_text = r.legal_description?.trim() || null;
  if (r.subdivision?.trim()) property.subdivision = r.subdivision.trim();
  // NEZ land can be separated from its improvements and still be classified improved.
  // Do not assert a physical build status when the published indicators disagree.
  if (r.is_improved === 1 && !/VACANT/.test(r.property_class_description))
    property.build_status = 'Improved';
  if (
    r.is_improved === 0 &&
    !/IMPROVED/.test(r.property_class_description) &&
    !r.related_parcel_id &&
    r.num_residential_buildings === 0 &&
    r.num_commercial_buildings === 0
  )
    property.build_status = 'VacantLand';
  if (r.use_code_description === 'SINGLE FAMILY') property.property_type = 'SingleFamily';
  const use = r.property_class_description?.match(
    /^(RESIDENTIAL|INDUSTRIAL|COMMERCIAL|AGRICULTURAL)\b/,
  )?.[1];
  if (use) property.property_usage_type = use[0] + use.slice(1).toLowerCase();
  if (r.num_residential_buildings + r.num_commercial_buildings === 1) {
    const year =
      r.num_residential_buildings === 1 ? r.residential_year_built : r.commercial_year_built;
    if (Number.isInteger(year) && year >= 1000 && year <= 2026)
      property.property_structure_built_year = year;
  }
  await publish();
  // Year assignments are explicit in the field descriptions on this fixed 2026 table.
  // Only 2026 is tentative. The property file title preserves that qualification.
  for (const [year, postfix] of [
    [2024, '_previous'],
    [2025, ''],
    [2026, '_tentative'],
  ]) {
    const assessed = r['amt_assessed_value' + postfix],
      taxable = r['amt_taxable_value' + postfix];
    if (assessed == null && taxable == null) {
      if (year === 2026) throw invalidSourceRecord;
      continue;
    }
    const tax = {
      tax_year: year,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    function amount(field, value) {
      if (value == null) return;
      if (!Number.isFinite(value) || value < 0) throw Error('Invalid assessment amount');
      tax[field] = value;
    }
    amount('property_assessed_value_amount', assessed);
    amount('property_taxable_value_amount', taxable);
    if (year === 2026) {
      amount('property_market_value_amount', r.amt_estimated_true_cash_value);
      amount('property_land_amount', r.amt_land_value);
    }
    const name = await emit('tax', tax, '_' + year);
    await link('property_has_tax', 'property', name);
    await link('tax_has_file', name, 'file');
    if (year === 2026 && r.pct_pre_claimed > 0) {
      if (!Number.isFinite(r.pct_pre_claimed) || r.pct_pre_claimed > 100)
        throw Error('Invalid PRE percentage');
      await emit('tax_exemption', { tax_year: year, exemption_type: 'Homestead' });
      await link('tax_has_exemptions', name, 'tax_exemption');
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
