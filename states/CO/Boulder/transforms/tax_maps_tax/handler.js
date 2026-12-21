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
function selector(view, id, account) {
  return ['PropSearch_VALUE_CHANGE', 'PropSearch_TAXES'].includes(view)
    ? "Accountno='" + account + "'"
    : "ParcelNo='" + id + "'";
}
function checkRows(rows, p, view) {
  for (const row of rows) {
    if (['PropSearch_VALUE_CHANGE', 'PropSearch_TAXES'].includes(view)) {
      if (clean(row.Accountno) !== p.AccountNo) throw invalidSourceRecord;
    } else if (
      row.ParcelNo !== p.ParcelNo ||
      row.AccountNo !== p.AccountNo ||
      upper(row.PropertyAddress) !== upper(p.PropertyAddress) ||
      (row.AccountType && upper(row.AccountType) !== upper(p.AccountType))
    )
      throw invalidSourceRecord;
  }
}

const views = {
  values: 'PropSearch_VALUES',
  prior: 'ParcelValueView',
  history: 'PropSearch_VALUE_CHANGE',
  authorities: 'PropSearch_TAXES',
};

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
    await read('parcel', 'ParcelPropertyView', selector('ParcelPropertyView', id), parcelFields),
    id,
  );
  const rows = {};
  for (const [name, view] of Object.entries(views)) {
    rows[name] = await read(name, view, selector(view, id, p.AccountNo));
    checkRows(rows[name], p, view);
  }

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

  const { values, prior, history, authorities } = rows;
  if (values.length !== 1 || prior.length > 1) throw Error('Missing or ambiguous assessment roll');
  const [current] = values;
  const years = new Map();
  function add(year, amount, source) {
    if (
      !Number.isInteger(year) ||
      year < 1800 ||
      year > 2099 ||
      !Number.isFinite(amount) ||
      amount < 0
    )
      throw invalidSourceRecord;
    if (!years.has(year))
      years.set(year, {
        tax: {
          tax_year: year,
          property_market_value_amount: amount,
          property_building_amount: null,
          period_start_date: null,
          period_end_date: null,
          monthly_tax_amount: null,
        },
        sources: [],
      });
    const entry = years.get(year);
    if (entry.tax.property_market_value_amount !== amount || entry.sources.includes(source))
      throw invalidSourceRecord;
    entry.sources.push(source);
    return entry.tax;
  }
  for (const r of history) add(r.Tax_Year, r.ActualValue, 'history');
  for (const [source, roll] of [
    ['prior', prior],
    ['values', values],
  ]) {
    for (const r of roll) {
      const tax = add(r.TaxYear, r.TotalActualValue, source);
      for (const [column, key] of [
        ['BldgActualValue', 'property_building_amount'],
        ['LandActualValue', 'property_land_amount'],
        ['TotalAssessedValue', 'property_assessed_value_amount'],
      ]) {
        const value = r[column];
        if (value == null) continue;
        if (!Number.isFinite(value) || value < 0 || (tax[key] != null && tax[key] !== value))
          throw invalidSourceRecord;
        tax[key] = value;
      }
      if (
        r.LandActualValue != null &&
        r.BldgActualValue != null &&
        r.LandActualValue + r.BldgActualValue + (r.ExtraFeatureActualValue ?? 0) !==
          r.TotalActualValue
      )
        throw Error('Actual total conflict');
    }
  }
  if (Math.max(...years.keys()) !== current.TaxYear) throw invalidSourceRecord;
  const currentEntry = years.get(current.TaxYear);
  const agencies = new Set();
  const categories = {
    COUNTY: 'County',
    MUNICIPALITY: 'Municipal',
    'SCHOOL DISTRICT': 'School District',
    'LIBRARY DISTRICT': 'Library District',
    'TRANSPORTATION DISTRICT': 'Transit Authority',
    'WATER DISTRICT': 'Water District',
    'FIRE PROTECTION DISTRICT': 'Fire District',
    'FLOOD AND DRAINAGE DISTRICT': 'Special District',
    'SOIL CONSERVATION DISTRICT': 'Special District',
  };
  const bases = {
    COUNTY: 'county_taxable_value_amount',
    MUNICIPALITY: 'city_taxable_value_amount',
    'SCHOOL DISTRICT': 'school_taxable_value_amount',
  };
  authorities.sort((a, b) => a.TaxingAuthority.localeCompare(b.TaxingAuthority));
  for (const a of authorities) {
    if (
      !clean(a.TaxingAuthority) ||
      agencies.has(a.TaxingAuthority) ||
      a.TaxArea !== current.TaxArea ||
      a.TotalMillLevy !== authorities[0].TotalMillLevy
    )
      throw Error('Authority conflict');
    agencies.add(a.TaxingAuthority);
  }
  // The authority table is an undated estimate. Attach its rate and bases only
  // when tax area, account and both distinct roll bases agree with the current record.
  if (authorities.length) {
    const general = current.TotalAssessedValue,
      school = current.TotalAssessedValueSch;
    if (
      authorities.some(
        (a) =>
          a.TaxableAssessedValue != null &&
          a.TaxableAssessedValue !== (a.AuthorityType === 'SCHOOL DISTRICT' ? school : general),
      )
    )
      throw Error('Conflicting authority or valuation evidence');
    const aligned =
      authorities.some((a) => a.AuthorityType === 'COUNTY' && a.TaxableAssessedValue === general) &&
      authorities.some(
        (a) => a.AuthorityType === 'SCHOOL DISTRICT' && a.TaxableAssessedValue === school,
      ) &&
      Number.isFinite(general) &&
      Number.isFinite(school);
    if (aligned) {
      const rate = authorities[0].TotalMillLevy;
      if (
        !Number.isFinite(rate) ||
        authorities.some((a) => !Number.isFinite(a.AuthorityMillLevy)) ||
        Math.abs(authorities.reduce((s, a) => s + a.AuthorityMillLevy, 0) - rate) > 0.00001
      )
        throw Error('Inconsistent mill levies');
      currentEntry.tax.millage_rate = rate;
      for (const a of authorities) {
        if (a.TaxableAssessedValue == null) continue;

        const key = bases[a.AuthorityType] ?? 'special_district_taxable_value_amount';
        currentEntry.tax[key] = a.TaxableAssessedValue;
      }
      currentEntry.sources.push('authorities');
    }
  }
  const files = new Map();
  for (const [source, view] of Object.entries(views)) {
    if (!rows[source].length) continue;
    const key = 'file_' + (files.size + 1);
    files.set(source, key);
    const url =
      endpoint(view) +
      '?where=' +
      encodeURIComponent(selector(view, id, p.AccountNo)).replace(/'/g, '%27') +
      '&outFields=%2A&returnGeometry=false&f=json';
    await entity(
      key,
      { name: 'Boulder County ' + view + ' ' + p.AccountNo, original_url: url },
      source,
    );
    await link('property_has_file', 'property', key);
  }
  for (const [year, entry] of years) {
    const name = year === current.TaxYear ? 'tax' : 'tax_' + year;
    await entity(name, entry.tax, ...entry.sources);
    await link('property_has_tax', 'property', name);
    for (const source of entry.sources) await link('tax_has_file', name, files.get(source));
  }
  for (const [i, a] of authorities.entries()) {
    const name = 'tax_authority_' + (i + 1);
    await entity(
      name,
      {
        authority_name: clean(a.TaxingAuthority),
        authority_account_identifier: null,
        authority_category: categories[a.AuthorityType] ?? null,
      },
      'authorities',
    );
    // The schema provides a single direct authority link of each kind.
    if (a.AuthorityType === 'COUNTY') {
      await link('property_has_tax_authority', 'property', name);
      if (currentEntry.sources.includes('authorities'))
        await link('tax_has_authority', 'tax', name);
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
    if (!parts[1].includes('t')) continue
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
