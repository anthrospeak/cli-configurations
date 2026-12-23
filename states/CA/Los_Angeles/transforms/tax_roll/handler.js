// Los Angeles County Assessor, https://www.arcgis.com/home/item.html?id=0d3ac33a76e1495bb7fc522a8085729c
const LAYER = 'https://services.arcgis.com/RmCCgQtiZLDCtblq/arcgis/rest/services/Assessor%20Parcel%20Data%20Roll%202026/FeatureServer/0';
const FIELDS = 'SitusZIP,AIN,RollYear,AssessorID,UseType,UseCodeDescChar1,UseCodeDescChar2,YearBuilt,SQFTmain,Units,Roll_LandValue,Roll_ImpValue,Roll_totLandImp,Roll_HomeOwnersExemp,Roll_RealEstateExemp,Roll_FixtureValue,Roll_FixtureExemp,Roll_PersPropValue,Roll_PersPropExemp,Roll_TotalValue,Roll_TotalExemption,netTaxableValue,ParcelBoundaryDescription,SitusHouseNo,SitusFraction,SitusDirection,SitusStreet,SitusUnit,SitusCity,SitusZIP5,rowID,CENTER_LAT,CENTER_LON,OBJECTID';
const PAGE = 8000;

function pageQuery(base, last) {
  return { where: last ? base + ' AND OBJECTID > ' + last : base, outFields: FIELDS,
    returnGeometry: 'false', orderByFields: 'OBJECTID ASC', resultType: 'standard', resultRecordCount: String(PAGE) };
}
const TAX_HEADER = 'AIN,Roll Year,Land Value,Improvement Value,Total Value Land Improvement,Home Owners Exemption,Real Estate Exemption,Fixture Value,Fixture Exemption,Personal Property Value,Personal Property Exemption,Total Value,Total Exemption,Taxable Value,Row ID,OBJECTID';

function address(street, city, zip) {
  if (typeof street !== 'string' || (city != null && typeof city !== 'string')) return null;
  const parts = String(street || '').trim().toUpperCase().replace(/[.,]/g, '').split(/\s+/);
  const abbreviations = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', STREET: 'ST',
    AVENUE: 'AVE', BOULEVARD: 'BLVD', DRIVE: 'DR', ROAD: 'RD', COURT: 'CT', PLACE: 'PL',
    LANE: 'LN', CIRCLE: 'CIR', TERRACE: 'TER', HIGHWAY: 'HWY', PARKWAY: 'PKWY', TRAIL: 'TRL' };
  const number = /^\d+[A-Z]?(?:-\d+[A-Z]?)?$/.test(parts[0]) ? parts.shift() : null;
  const unitAt = parts.findIndex(s => /^(?:(?:UNIT|APT|STE|SUITE|APARTMENT)$|#)/.test(s));
  const unit = unitAt >= 0 ? parts.splice(unitAt).join(' ').replace(/^(UNIT|APARTMENT|APT|STE|SUITE|#)\s*/, '') : null;
  if (unitAt >= 0 && !unit) return null;
  if (parts.length > 1) {
    parts[0] = abbreviations[parts[0]] || parts[0];
    const last = parts.length - 1;
    parts[last] = abbreviations[parts[last]] || parts[last];
  }
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = direction.test(parts[0]) ? parts.shift() : null;
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null;
  const suffix = ['Ave', 'St', 'Blvd', 'Dr', 'Rd', 'Ct', 'Way', 'Pl', 'Ln', 'Cir', 'Ter', 'Hwy', 'Pkwy', 'Trl']
    .find(s => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix) parts.pop();
  const postal = /^(\d{5})(?:-(\d{4}))?$/.exec(zip);
  return {
    street_number: number, street_pre_directional_text: pre, street_name: parts.join(' ') || null,
    street_suffix_type: suffix || null, street_post_directional_text: post,
    unit_identifier: unit || null, route_number: null,
    city_name: city?.toUpperCase().replace(/\s+CA$/, '').trim() || null,
    county_name: 'Los Angeles', state_code: 'CA', country_code: 'US',
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null,
  };
}

function parcelDetail(a) {
  const text = value => typeof value === 'string' || Number.isSafeInteger(value) ? String(value).trim() : '';
  const postal = /^(\d{5})(?:-\d{4})?$/.exec(text(a.SitusZIP) || text(a.SitusZIP5));
  if (!/^[1-9]\d*$/.test(text(a.SitusHouseNo)) || text(a.SitusFraction) || !/^(?:N|NE|NW|S|SE|SW|W|E)?$/.test(text(a.SitusDirection)) ||
      !text(a.SitusStreet) || !/^.+ CA$/.test(text(a.SitusCity)) || !postal || (text(a.SitusZIP5) && text(a.SitusZIP5) !== postal[1])) return null;
  const unit = text(a.SitusUnit).replace(/^(?:(?:UNIT|APT|APARTMENT|STE|SUITE|NO\.?)\s+|#\s*)/i, '').trim();
  if (text(a.SitusUnit) && !/^[A-Z0-9][A-Z0-9-]*$/i.test(unit)) return null;
  const situs = address([text(a.SitusHouseNo), text(a.SitusDirection), text(a.SitusStreet), unit && '#' + unit].filter(Boolean).join(' '), text(a.SitusCity), text(a.SitusZIP) || text(a.SitusZIP5));
  if (!situs?.street_name || !/[A-Z]/.test(situs.street_name) ||
      /^(?:UNKNOWN|NONE|NULL|N\/A|UNASSIGNED|VACANT|NO (?:SITUS|ADDRESS))$/.test(situs.street_name) ||
      !situs.city_name || (situs.unit_identifier || '') !== unit.toUpperCase()) return null;
  const positive = v => /^\d+$/.test(v) && Number.isSafeInteger(+v) && +v > 0 ? +v : null;
  const building = positive(text(a.SQFTmain));
  if (!building && text(a.UseType) !== 'VAC') return null;
  const legal = text(a.ParcelBoundaryDescription) || null;
  const property = {
    parcel_identifier: text(a.AIN), property_legal_description_text: legal,
    property_type: building ? 'Building' : 'LandParcel',
    property_structure_built_year: positive(text(a.YearBuilt)), number_of_units: positive(text(a.Units)), zoning: null,
  };
  if (text(a.UseCodeDescChar1) === 'Residential' || /family residence|apartment/i.test(text(a.UseCodeDescChar2))) property.property_usage_type = 'Residential';
  if (property.property_structure_built_year && building) property.build_status = 'Improved';
  const tract = /^(TRACT\s+(?:NO\.?|#)\s*\d+)\b/i.exec(legal) ||
    /^([A-Z][A-Z .'-]+?)\s+LOT\s+\w+\s+BLK\b/i.exec(legal);
  if (tract) property.subdivision = tract[1];
  const location = {
    latitude: +a.CENTER_LAT > 0 && +a.CENTER_LAT <= 90 ? +a.CENTER_LAT : null,
    longitude: +a.CENTER_LON < 0 && +a.CENTER_LON >= -180 ? +a.CENTER_LON : null,
    township: null, range: null, section: null,
    block: /\b(?:BLK|BLOCK)\s+([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null,
    lot: /\bLOT\s+([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null,
  };
  return { property, situs, location };
}

function assessment(year, values) {
  if (values.length !== 12 || values.some(v => !Number.isSafeInteger(v) || v < 0)) return null;
  const [land, building, real, homeowner, realExempt, fixtures, fixtureExempt, personal, personalExempt,
    total, exempt, taxable] = values;
  if (land + building !== real || real + fixtures + personal !== total ||
      homeowner + realExempt + fixtureExempt + personalExempt !== exempt || total - exempt !== taxable) return null;
  const tax = { tax_year: year, property_land_amount: land, property_building_amount: building,
    monthly_tax_amount: null, period_start_date: null, period_end_date: null };
  if (!fixtures && !personal) {
    tax.property_assessed_value_amount = real;
    if (!fixtureExempt && !personalExempt) {
      tax.property_exemption_amount = exempt;
      tax.property_taxable_value_amount = taxable;
    }
  }
  return tax;
}

function currentRequest(request, a) {
  const q = request.multiValueQueryString;
  if (request.url !== LAYER + '/query' || !q || Object.values(q).some(v => !Array.isArray(v) || v.length !== 1 || typeof v[0] !== 'string'))
    return false;
  const shape = /^RollYear='2026'(?: AND AIN IN \(('\d{10}'(?:,'\d{10}'){0,99})\))?(?: AND OBJECTID > ([1-9]\d*))?$/.exec(q.where?.[0]);
  if (!shape || (shape[1] && !shape[1].split(',').includes("'" + a.AIN + "'")) ||
      (shape[2] && Number(shape[2]) >= a.OBJECTID)) return false;
  const expected = { f: 'json', ...pageQuery(q.where[0], 0) };
  return Object.keys(q).length === Object.keys(expected).length &&
    Object.entries(expected).every(([k, v]) => q[k]?.[0] === v);
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const caps = input.captures?.captures, ain = input.parcel?.parcel_identifier;
  const assembly = input.captures?.assembly;
  if (!Array.isArray(caps) || !caps.length || caps.length > 5 || typeof ain !== 'string' || !/^\d{10}$/.test(ain) ||
      input.captures.request_identifier !== ain || assembly?.record_key !== ain ||
      assembly.dataset !== 'parcel_rolls' || assembly.assembler !== 'roll_by_ain' ||
      new Set(caps.map(c => c.name)).size !== caps.length) return reject('INVALID_SOURCE_EVIDENCE');
  const formatted = ain.slice(0, 4) + '-' + ain.slice(4, 7) + '-' + ain.slice(7);
  const years = new Map();
  let detail;
  for (const { name, request, provenance: p } of caps) {
    if (p?.kind !== 'extract' || p.source_id !== name || p.selector !== 'AIN=' + ain ||
        request?.method !== 'GET' || p.original_request?.method !== 'GET' || p.original_request.url !== request.url)
      return reject('INVALID_SOURCE_EVIDENCE');
    const raw = await readCapture(name);
    if (name === 'roll_2026') {
      let a;
      try { a = JSON.parse(raw); } catch { return reject('INVALID_SOURCE_EVIDENCE'); }
      if (a?.AIN !== ain || a.AssessorID !== formatted || a.RollYear !== '2026' || a.rowID !== '2026' + ain ||
          !Number.isSafeInteger(a.OBJECTID) || a.OBJECTID < 1 || !currentRequest(request, a) ||
          !currentRequest(p.original_request, a) || p.original_request.multiValueQueryString.where[0] !== request.multiValueQueryString.where[0] ||
          !/^page-\d{4}$/.test(p.original_name) || !Number.isSafeInteger(p.row) || p.row < 0 || p.row >= PAGE)
        return reject('INVALID_SOURCE_EVIDENCE');
      detail = parcelDetail(a);
      years.set(2026, { name, tax: assessment(2026, [
        a.Roll_LandValue, a.Roll_ImpValue, a.Roll_totLandImp, a.Roll_HomeOwnersExemp, a.Roll_RealEstateExemp,
        a.Roll_FixtureValue, a.Roll_FixtureExemp, a.Roll_PersPropValue, a.Roll_PersPropExemp,
        a.Roll_TotalValue, a.Roll_TotalExemption, a.netTaxableValue,
      ]) });
      continue;
    }
    const start = [2006, 2011, 2016, 2021].find(y => name === 'roll_' + y + '_' + (y + 4));
    const url = 'https://apps.gis.lacounty.gov/static/hub/Assessor/Assessor_Parcel_Roll_' + start + '_' + (start + 4) + '.zip';
    const lines = raw.split(/\r?\n/);
    if (!start || request.url !== url || request.multiValueQueryString || p.original_request.multiValueQueryString ||
        p.member !== 'Parcel_Data_0.csv' || p.original_name !== 'roll' ||
        lines.pop() !== '' || lines.length < 2 || lines.length > 6 || !Array.isArray(p.lines) ||
        p.lines.length !== lines.length || p.lines[0] !== 1 || new Set(p.lines).size !== lines.length ||
        p.lines.some(n => !Number.isSafeInteger(n) || n < 1) || lines.shift() !== TAX_HEADER)
      return reject('INVALID_SOURCE_EVIDENCE');
    for (const line of lines) {
      const r = line.split(','), year = Number(r[1]);
      if (r.length !== 16 || r[0] !== ain || !/^\d{4}$/.test(r[1]) || year < start || year >= start + 5 ||
          r[14] !== r[1] + ain || !/^[1-9]\d*$/.test(r[15]) || years.has(year) ||
          r.slice(2, 14).some(v => !/^\d+$/.test(v))) return reject('INVALID_SOURCE_EVIDENCE');
      years.set(year, { name, tax: assessment(year, r.slice(2, 14).map(Number)) });
    }
  }
  if (!detail) return reject('MISSING_OR_AMBIGUOUS_PARCEL_DETAIL');
  if ([...years.values()].some(r => !r.tax)) return reject('INCONSISTENT_ANNUAL_ROLL');

  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }
  const evidence = (entity, key, name = 'roll_2026') =>
    link(entity + '_has_source_http_request', key, 'source_http_request_' + name);
  for (const { name, request } of caps) {
    const source = 'source_http_request_' + name;
    await writeJson(source, request);
    if (input.capture_documents?.[name])
      await link('source_http_request_has_source_document', source, input.capture_documents[name]);
  }
  await writeJson('property', detail.property);
  await evidence('property', 'property');
  await writeJson('normalized_address', detail.situs);
  await link('property_has_address', 'property', 'normalized_address');
  await evidence('normalized_address', 'normalized_address');
  await writeJson('location', detail.location);
  await link('property_has_location', 'property', 'location');
  await evidence('location', 'location');
  for (const { name, request } of caps) {
    const file = 'file_' + name;
    const current = name === 'roll_2026';
    const url = current ? LAYER : request.url;
    await writeJson(file, { name: current ? 'Parcel_Data_2026.json' : url.split('/').pop(), original_url: url });
    await link('property_has_file', 'property', file);
    await evidence('file', file, name);
  }
  for (const { name, tax } of years.values()) {
    const key = 'tax_' + tax.tax_year;
    await writeJson(key, tax);
    await link('property_has_tax', 'property', key);
    await link('tax_has_file', key, 'file_' + name);
    await evidence('tax', key, name);
  }
}
