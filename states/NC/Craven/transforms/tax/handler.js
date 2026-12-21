const required = ['parcels', 'roll'];
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const placeholder =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    VIEW: 'Vw',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);

function siteAddress(raw) {
  if (
    typeof raw !== 'string' ||
    /[\r\n]/.test(raw) ||
    placeholder.test(clean(raw))
  )
    throw invalid;
  const marker = / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/;
  const line = clean(raw),
    unit = marker.exec(line)?.[1] || null;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) ? words.shift() : null;
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const type = suffix(words.at(-1));
  if (type) words.pop();
  const name = words.join(' ');
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    !type ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    words.some((w) => direction.test(w)) ||
    /\b(?:BOX|LOT|BLDG|APT|STE|UNIT|SUITE|TRLR|AND|OR|RD|DR|LN|AVE|CT)\b/.test(
      name,
    ) ||
    /^0+$/.test(unit)
  )
    throw invalid;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Craven',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number:
      type === 'Hwy'
        ? (/^(?:NC|US) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null)
        : null,
  };
}
function traceAddress(ctx, source, key, site) {
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'unit_identifier',
    'street_pre_directional_text',
    'street_post_directional_text',
    'route_number',
  ])
    if (site[field])
      ctx.map(source, ['features', 0, 'attributes', key], {
        entity: 'normalized_address',
        field,
      });
}
function sameRequest(actual, expected) {
  if (!expected?.multiValueQueryString) return false;
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    actual.body == null &&
    actual.json == null &&
    actual.headers == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) =>
        Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}

const invalid = Symbol('invalid'),
  transient = Symbol('transient');
function evidence(ctx, name, expected) {
  const capture = ctx.input.captures.captures.find((c) => c.name === name);
  if (!sameRequest(capture?.request, expected)) throw invalid;
  const text = ctx.readCaptureBytes(name).toString();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw invalid;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) throw transient;
  if (!data || data.error || data.exceededTransferLimit) throw invalid;
  return data;
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures))
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const names = archive.captures.map((c) => c?.name).sort();
  if (
    names.length !== required.length ||
    names.some((n, i) => n !== required[i])
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (names.some((n) => !ctx.input.capture_documents?.[n]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  let record;
  try {
    record = verify(ctx, archive);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');
    if (e === transient) return ctx.retry('SOURCE_TEMPORARY');
    throw e;
  }
  if (record.skip === 'NO_SITUS') return ctx.skip('NO_SITUS');
  if (record.skip === 'NO_ACTIVE_TAX') return ctx.skip('NO_ACTIVE_TAX');
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const req = (n) => 'source_http_request_' + n;
  for (const c of archive.captures) {
    await ctx.writeJson(req(c.name), c.request);
    await link(
      'source_http_request_has_source_document',
      req(c.name),
      ctx.input.capture_documents[c.name],
    );
  }
  async function entity(type, value, source = required[0], name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, req(source));
    return name;
  }
  await write(ctx, record, entity, link);
}
// The six-character map segment includes significant spaces.
const valid = (id) =>
  typeof id === 'string' &&
  /^[1-9]-[A-Z0-9][A-Z0-9 -]{5}-[A-Z0-9][A-Z0-9-]{0,7}$/.test(id);
const layers = {
  parcels: [
    '19',
    'PID',
    'PID,FULLADD,PASTNU,PASTDR,PASTNA,PASTAB,LEGDES,PACREA,PAZONE,totval,totlnd,totbld',
  ],
  roll: [
    '17',
    'PID',
    'PID,TaxYear,TaxRoll_IsActive,RealValue,MarketValue,BuildingAndObxfValue,RealExclusionValue,PersonalValue,CountyAmountBilled,CityAmountBilled',
  ],
};

function request(name, id) {
  const [layer, key, fields] = layers[name];
  return {
    url:
      'https://gis.cravencountync.gov/arcgis/rest/services/mMaps/Property/MapServer/' +
      layer +
      '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: [String(name === 'parcels')],
      ...(name === 'parcels'
        ? { outSR: ['4326'], resultRecordCount: ['2'] }
        : {
            orderByFields: [
              name === 'roll'
                ? 'TaxYear DESC'
                : 'SALE_DATE ASC,STBOOK ASC,STPAGE ASC',
            ],
          }),
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features)
  )
    return false;
  const [, key, fields] = layers[name];
  if (name === 'parcels' && data.features.length !== 1) return false;
  return data.features.every(
    (f) =>
      f?.attributes?.[key] === id &&
      Object.keys(f.attributes).sort().join() ===
        fields.split(',').sort().join(),
  );
}
// ArcGIS outer rings are clockwise. Do not publish holes as standalone parcels.
function boundaries(data) {
  const rings = data.features[0].geometry?.rings;
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length
  )
    return null;
  const polygons = [];
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !p.every(Number.isFinite) ||
          p[0] < -77.7 ||
          p[0] > -76.2 ||
          p[1] < 34.5 ||
          p[1] > 35.6,
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return null;
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1]);
    if (area <= 0) return null;
    polygons.push(
      ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    );
  }
  return polygons;
}
function interior(polygon) {
  let lo = Infinity,
    hi = -Infinity;
  for (const p of polygon) {
    lo = Math.min(lo, p.latitude);
    hi = Math.max(hi, p.latitude);
  }
  const latitude = (lo + hi) / 2;
  const xs = [];
  for (let i = 1; i < polygon.length; i++) {
    const a = polygon[i - 1],
      b = polygon[i];
    if (a.latitude > latitude !== b.latitude > latitude)
      xs.push(
        a.longitude +
          ((b.longitude - a.longitude) * (latitude - a.latitude)) /
            (b.latitude - a.latitude),
      );
  }
  xs.sort((a, b) => a - b);
  if (!xs.length || xs.length % 2) return null;
  let width = 0,
    longitude;
  for (let i = 0; i < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > width) {
      width = xs[i + 1] - xs[i];
      longitude = (xs[i] + xs[i + 1]) / 2;
    }
  }
  return width > 0 ? { longitude, latitude } : null;
}

function parcelRecord(ctx, id) {
  if (
    !valid(id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    throw invalid;
  const req = request('parcels', id),
    data = evidence(ctx, 'parcels', req);
  if (!exact('parcels', data, id)) throw invalid;
  const a = data.features[0].attributes;
  if (a.FULLADD === null || a.FULLADD === '') return { skip: 'NO_SITUS' };
  const site = siteAddress(a.FULLADD);
  if (
    ![a.PASTNU, a.PASTNA, a.PASTDR, a.PASTAB].every(
      (x) => typeof x === 'string',
    ) ||
    clean(a.PASTNU) !== site.street_number ||
    clean(a.PASTNA) !== site.street_name ||
    clean(a.PASTDR) !== (site.street_pre_directional_text || '') ||
    suffix(clean(a.PASTAB)) !== site.street_suffix_type
  )
    throw invalid;
  const polygons = boundaries(data),
    point = polygons && interior(polygons[0]);
  if (!point) throw invalid;
  if ([a.LEGDES, a.PAZONE].some((v) => v !== null && typeof v !== 'string'))
    throw invalid;
  const legal = a.LEGDES?.trim() || null;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  if (a.PAZONE?.trim()) property.zoning = a.PAZONE.trim();
  const location = {
    ...point,
    lot: /^LOT\s+([A-Z0-9-]+)(?:\s|$)/i.exec(legal || '')?.[1] || null,
    block: null,
    section: null,
    range: null,
    township: null,
  };
  const file = { name: 'Craven County parcel ' + id, original_url: href(req) };
  return { a, site, property, location, file, polygons };
}
async function writeParcel(
  ctx,
  { site, property, location, file },
  entity,
  link,
) {
  traceAddress(ctx, 'parcels', 'FULLADD', site);
  const trace = (key, entity, field) =>
    ctx.map('parcels', ['features', 0, 'attributes', key], { entity, field });
  trace('PID', 'property', 'parcel_identifier');
  if (property.property_legal_description_text)
    trace('LEGDES', 'property', 'property_legal_description_text');
  if (property.zoning) trace('PAZONE', 'property', 'zoning');
  if (location.lot) trace('LEGDES', 'location', 'lot');
  for (const field of ['latitude', 'longitude'])
    ctx.map('parcels', ['features', 0, 'geometry', 'rings', 0], {
      entity: 'location',
      field,
    });
  await entity('property', property);
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', site),
  );
  await link(
    'property_has_location',
    'property',
    await entity('location', location),
  );
  await link('property_has_file', 'property', await entity('file', file));
}
const money = (v) =>
  Number.isFinite(v) &&
  v >= 0 &&
  v <= 1e12 &&
  Math.abs(v * 100 - Math.round(v * 100)) < 0.0001;
function verify(ctx, archive) {
  const key = archive.request_identifier;
  const id = ctx.input.parcel?.parcel_identifier;
  if (!valid(id) || typeof key !== 'string') throw invalid;
  const assembly = archive.assembly;
  if (
    assembly?.record_key !== key ||
    assembly.dataset !== 'assessments' ||
    assembly.assembler !== 'by_pid' ||
    !Array.isArray(assembly.sources) ||
    assembly.sources.length !== 2
  )
    throw invalid;
  for (const c of archive.captures) {
    const source = assembly.sources.find((s) => s?.source_id === c.name);
    const p = c.provenance;
    if (
      !source ||
      p?.source_id !== c.name ||
      p.original_name !== c.name ||
      p.input_key !== source.key ||
      !/^[a-f0-9]{64}$/.test(source.sha256) ||
      p.input_sha256 !== source.sha256 ||
      !sameRequest(p.original_request, request(c.name, id))
    )
      throw invalid;
  }

  const r = parcelRecord(ctx, id);
  const req = request('roll', id);
  const data = evidence(ctx, 'roll', req);
  if (!exact('roll', data, id)) throw invalid;

  if (key !== id) throw invalid;
  const years = new Set();
  r.taxes = [];
  for (const [i, { attributes: a }] of data.features.entries()) {
    if (![0, 1].includes(a.TaxRoll_IsActive)) throw invalid;
    if (!a.TaxRoll_IsActive) continue;
    const y = a.TaxYear;
    if (!Number.isInteger(y) || y < 1900 || y > 2100 || years.has(y))
      throw invalid;
    years.add(y);
    for (const [k, v] of Object.entries(a))
      if (k !== 'PID' && v !== null && !money(v)) throw invalid;
    if (a.RealValue == null && a.MarketValue == null) throw invalid;
    const value = {
      tax_year: y,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_building_amount: a.BuildingAndObxfValue,
    };
    const fields = {
      TaxYear: 'tax_year',
      BuildingAndObxfValue: 'property_building_amount',
    };
    for (const [k, field] of [
      ['RealValue', 'property_assessed_value_amount'],
      ['MarketValue', 'property_market_value_amount'],
      ['RealExclusionValue', 'property_exemption_amount'],
    ]) {
      if (a[k] != null) {
        value[field] = a[k];
        fields[k] = field;
      }
    }
    // Exclude mixed personal-property bills and outstanding balances.
    if (
      a.PersonalValue === 0 &&
      a.CountyAmountBilled != null &&
      a.CityAmountBilled != null
    ) {
      value.yearly_tax_amount =
        Math.round((a.CountyAmountBilled + a.CityAmountBilled) * 100) / 100;
      fields.CountyAmountBilled = fields.CityAmountBilled = 'yearly_tax_amount';
    }
    r.taxes.push({ i, value, fields });
  }
  if (!r.taxes.length) return { skip: 'NO_ACTIVE_TAX' };
  r.rollFile = {
    name: 'Craven County real property tax roll ' + id,
    original_url: href(req),
  };
  return r;
}
async function write(ctx, r, entity, link) {
  await writeParcel(ctx, r, entity, link);
  const file = await entity('file', r.rollFile, 'roll', 'file_roll');
  await link('property_has_file', 'property', file);
  for (const { i, value, fields } of r.taxes) {
    const name = 'tax_' + value.tax_year;
    for (const [k, field] of Object.entries(fields))
      if (value[field] != null)
        ctx.map('roll', ['features', i, 'attributes', k], {
          entity: name,
          field,
        });
    await link(
      'property_has_tax',
      'property',
      await entity('tax', value, 'roll', name),
    );
    await link('tax_has_file', name, file);
  }
}
