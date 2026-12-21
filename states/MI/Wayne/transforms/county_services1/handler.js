const endpoint =
  'https://services1.arcgis.com/b6rkZNtCd6Mx2gvB/arcgis/rest/services/Parcels_AssessmentData/FeatureServer/0/query';
const key = 'pnum';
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
  const printed = clean(r.Address);
  const match = printed.match(/ (?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9-]+)$/);
  const parts = (match ? printed.slice(0, match.index) : printed).split(' ');
  const number = parts.shift();
  const dir = /^(N|E|S|W|NE|NW|SE|SW)$/.test(parts[0]) ? parts.shift() : null;
  const type =
    parts.length > 1 &&
    /^(ST|STREET|AVE|AVENUE|BLVD|BOULEVARD|RD|ROAD|LN|LANE|CT|COURT|DR|DRIVE|PL|PLACE|TER|HWY|CIR|PKWY|WAY|TRL)$/.test(
      parts.at(-1),
    )
      ? parts.pop()
      : null;
  const a = site(number, parts.join(' '), dir, type, match?.[1], null, null);
  if (r.Muni?.trim()) {
    const muni = clean(r.Muni);
    if (/^(NONE|UNKNOWN|NULL|NA|TBD|UNASSIGNED)$/.test(muni)) throw Error('Invalid municipality');
    a.municipality_name = muni;
  }
  return a;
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
    q.returnGeometry?.[0] !== 'true' ||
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
    await emit('file', { name: 'Wayne County parcel ' + id, original_url });
    await link('property_has_address', 'property', 'normalized_address');
    await link('property_has_location', 'property', 'location');
    await link('property_has_file', 'property', 'file');
  }

  if (r.pnum2 != null && r.pnum2 !== id) throw invalidSourceRecord;
  const code = clean(r.PropertyClass);
  if (/^[1234]0[12]$/.test(code)) {
    property.property_usage_type = {
      1: 'Agricultural',
      2: 'Commercial',
      3: 'Industrial',
      4: 'Residential',
    }[code[0]];
    property.build_status = code[2] === '1' ? 'Improved' : 'VacantLand';
  }
  const rings = d.features[0].geometry?.rings;
  if (d.spatialReference?.wkid !== 4326 || !rings?.length) throw invalidSourceRecord;
  for (const ring of rings) {
    if (
      ring.length < 4 ||
      ring.some(([x, y]) => !(x > -84 && x < -82 && y > 41 && y < 43)) ||
      ring[0][0] !== ring.at(-1)[0] ||
      ring[0][1] !== ring.at(-1)[1]
    )
      throw invalidSourceRecord;
  }
  const coords = rings.flat();
  function middle(axis) {
    const values = coords.map((p) => p[axis]);
    return (Math.min(...values) + Math.max(...values)) / 2;
  }
  location.longitude = middle(0);
  location.latitude = middle(1);
  await publish();
  await emit('parcel', { parcel_identifier: id });
  await link('property_has_parcel', 'property', 'parcel');
  // A single polygon cannot express holes or disjoint parts.
  if (rings.length === 1) {
    await emit('geometry', {
      polygon: rings[0].map(([longitude, latitude]) => ({ longitude, latitude })),
    });
    await link('parcel_has_geometry', 'parcel', 'geometry');
  }
  if (r.Acerage != null) {
    if (!Number.isFinite(r.Acerage) || r.Acerage <= 0) throw Error('Invalid acreage');
    await emit('lot', {
      lot_type: r.Acerage > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_size_acre: r.Acerage,
      lot_area_sqft: Math.round(r.Acerage * 43560),
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    });
    await link('property_has_lot', 'property', 'lot');
  }
  // The county viewer labels MBOR amounts but this layer does not date the roll.
  if (r.mborASS != null || r.mborTAX != null) {
    const tax = {
      tax_year: null,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    for (const [field, value] of [
      ['property_assessed_value_amount', r.mborASS],
      ['property_taxable_value_amount', r.mborTAX],
    ]) {
      if (value == null) continue;
      if (!Number.isFinite(value) || value < 0) throw Error('Invalid MBOR value');
      tax[field] = value;
    }
    await emit('tax', tax);
    await link('property_has_tax', 'property', 'tax');
    if (/^\d{5}$/.test(r.SchoolDistrict)) {
      await emit('tax_jurisdiction', {
        jurisdiction_type: 'School District',
        jurisdiction_name: 'School District ' + r.SchoolDistrict,
      });
      await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction');
      if (
        /^\d+(?:\.\d+)?$/.test(r.Homestead) &&
        Number(r.Homestead) > 0 &&
        Number(r.Homestead) <= 100
      ) {
        await emit('tax_exemption', { exemption_type: 'Homestead' });
        await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', 'tax_exemption');
      }
    }
  }
  const owner = clean(r.OwnerName);
  if (
    !owner ||
    /\b(?:UNKNOWN|TRUST|ESTATE|ET AL|AND|NONE|NULL|TBD|HEIRS|DECEASED)\b|[&/]/.test(owner)
  )
    return;
  let type;
  if (/\b(?:INC|LLC|LLP|LTD|CORP|CORPORATION|COMPANY|LP)\.?$/.test(owner)) {
    await emit('company', { name: r.OwnerName.trim(), sunbiz_document_number: null });
    type = 'company';
  } else {
    const person = owner.match(
      /^([A-Z]+(?:['-][A-Z]+)*),\s*([A-Z]+(?:['-][A-Z]+)*)(?: ([A-Z]+))?$/,
    );
    if (!person || /^(JR|SR|II|III|IV)$/.test(person[3])) return;
    const title = (s) =>
      s ? s.toLowerCase().replace(/(^|[-'])[a-z]/g, (a) => a.toUpperCase()) : null;
    await emit('person', {
      first_name: title(person[2]),
      last_name: title(person[1]),
      middle_name: title(person[3]),
      prefix_name: null,
      suffix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    });
    type = 'person';
  }
  await link(type + '_has_property', type, 'property');
  // Owner fields are used solely for an independently linked mailing address.
  const zip = clean(r.OwnerZip).match(/^(\d{5})(?:-(\d{4}))?$/);
  const city = clean(r.OwnerCity),
    state = clean(r.OwnerState);
  if (
    !zip ||
    (state === 'MI' && !/^4[89]/.test(zip[1])) ||
    !/^([A-Z]{2})$/.test(state) ||
    !/^([A-Z][A-Z '-]*)$/.test(city) ||
    /^(UNKNOWN|NULL|NONE|TBD|NA)$/.test(city) ||
    !r.OwnerAddress
  )
    return;
  let mail;
  try {
    mail = address({ Address: r.OwnerAddress });
  } catch {
    return;
  }
  delete mail.county_name;
  mail.state_code = state;
  mail.city_name = city;
  mail.postal_code = zip[1];
  mail.plus_four_postal_code = zip[2] || null;
  await emit('normalized_address', mail, '_mail');
  await link(type + '_has_mailing_address', type, 'normalized_address_mail');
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
