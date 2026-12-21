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
  const years = new Map();
  for (const row of c.valuesByAbstractCode) {
    if (!Number.isInteger(row.taxYear)) throw invalidSourceRecord;
    if (!years.has(row.taxYear)) years.set(row.taxYear, []);
    years.get(row.taxYear).push(row);
  }
  if (!years.size) throw invalidSourceRecord;
  const latest = Math.max(...years.keys());
  if (
    a.value_history.some((x) => !years.has(x.tax_year)) ||
    latest !== Math.max(...a.value_history.map((x) => x.tax_year))
  )
    throw invalidSourceRecord;
  const authorities = c.taxAuthorities.map((x) => x.id);
  if (
    new Set(authorities).size !== authorities.length ||
    authorities.length !== a.tax_authority_ids.length ||
    a.tax_authority_ids.some((x) => !authorities.includes(x))
  )
    throw Error('Inconsistent tax authorities');

  await save(
    'file',
    'file',
    { name: 'Douglas County assessment history', original_url: url },
    'card',
  );
  await link('property_has_file', 'property', 'file');
  for (const [year, rows] of years) {
    if (new Set(rows.map((r) => r.abstractCode)).size !== rows.length)
      throw invalidSourceRecord;
    const sum = (field, items = rows) =>
      items.reduce((n, row) => {
        if (!Number.isFinite(row[field])) throw invalidSourceRecord;
        return n + row[field];
      }, 0);
    const land = rows.filter((r) => /\bLAND\b/.test(r.abstractCodeDescription));
    const buildings = rows.filter((r) =>
      /\b(?:IMPS|IMPROVEMENTS?)\b/.test(r.abstractCodeDescription),
    );
    const assessed = sum('assessedValue');
    const tax = {
      tax_year: year,
      property_assessed_value_amount: assessed,
      property_market_value_amount: sum('actualValue'),
      property_building_amount: buildings.length ? sum('actualValue', buildings) : null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    if (land.length) tax.property_land_amount = sum('actualValue', land);
    // Realware separates school and non-school levies. Add the taxes,
    // not the two assessment bases. The newest year can be an estimate.
    const first = rows[0];
    if (
      rows.every(
        (r) =>
          Number.isFinite(r.millLevy) &&
          Number.isFinite(r.alternateMillLevy) &&
          r.millLevy === first.millLevy &&
          r.alternateMillLevy === first.alternateMillLevy,
      )
    ) {
      tax.millage_rate = Math.round((first.millLevy + first.alternateMillLevy) * 1000000) / 1000000;
      if (first.alternateMillLevy > 0) {
        tax.county_taxable_value_amount = assessed;
        tax.school_taxable_value_amount = sum('alternateAssessedValue');
      }
    }
    if (year < latest)
      tax.yearly_tax_amount =
        Math.round((sum('taxDollars') + sum('alternateTaxDollars')) * 100) / 100;
    const assessedRow = a.value_history.find((v) => v.tax_year === year);
    if (assessedRow) {
      if (
        assessedRow.actual_value !== tax.property_market_value_amount ||
        assessedRow.assessed_value !== assessed
      )
        throw invalidSourceRecord;
      if (Number.isFinite(assessedRow.taxable_assessed_value))
        tax.property_taxable_value_amount = assessedRow.taxable_assessed_value;
    }
    const name = 'tax_' + year;
    await save('tax', name, tax, 'card');
    if (assessedRow) await link('tax_has_source_http_request', name, 'source_http_request_account');
    await link('property_has_tax', 'property', name);
    await link('tax_has_file', name, 'file');
  }
  // The portal lists funds under the current authority. The group
  // supports one direct authority relationship and no fund records.
  for (const [idx, r] of c.taxAuthorities.entries()) {
    const name = 'tax_authority_' + idx;
    const category = /School/i.test(r.name)
      ? 'School District'
      : /Fire/i.test(r.name)
        ? 'Fire District'
        : /Library/i.test(r.name)
          ? 'Library District'
          : /water/i.test(r.name)
            ? 'Water District'
            : /Transportation/i.test(r.name)
              ? 'Transit Authority'
              : /District|Urban Drainage/i.test(r.name)
                ? 'Special District'
                : /^Douglas County /i.test(r.name)
                  ? 'County'
                  : null;
    await save(
      'tax_authority',
      name,
      { authority_account_identifier: r.id, authority_name: r.name, authority_category: category },
      'card',
    );
    if (r.name === 'Douglas County Government') {
      await link('tax_has_authority', 'tax_' + latest, name);
      await link('property_has_tax_authority', 'property', name);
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
