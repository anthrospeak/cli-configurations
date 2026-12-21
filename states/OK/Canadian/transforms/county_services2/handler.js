// Canadian County Assessor, Parcel Data (External), public item 7bbc6322290241a891f237dc43ed16bd.
const url =
  'https://services2.arcgis.com/0NjdXxmJp53hZWPd/arcgis/rest/services/ParcelDataService_2_view/FeatureServer/3/query';
const valid = (id) =>
  typeof id === 'string' && /^[0-9]{6}-[A-Z0-9]{6}-[A-Z0-9]{6}$/.test(id) && /[1-9A-Z]/.test(id);
const query = (id) => ({
  where: ["parcel_id='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
function record(data, id) {
  // A geographic parcel ID is not necessarily unique in the assessor's data.
  const a = data?.features?.[0]?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.parcel_id !== id ||
    !/^\d{9}$/.test(a.account) ||
    typeof a.account !== 'string' ||
    typeof a.situs !== 'string' ||
    !/^[1-9]\d*[A-Z]?\s+\S/i.test(a.situs.trim())
  )
    throw invalidSourceRecord;
  return a;
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNKNOWN|UNASSIGNED|UNNAMED|UNAVAILABLE|UNADDRESSED|UNDETERMINED|UNDEFINED|UNLOCATED|UNK|NO NAME|NO ADDRESS|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NO STREET|MISSING|NONE|NONAME|NULL|TBD|TBA|NA|N A|VACANT|MULTIPLE|VARIOUS|PENDING|TEST|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Ct Cv Dr Expy Fwy Gln Grv Hts Holw Hwy Ln Lndg Loop Mnr Park Pass Path Pkwy Pl Pt Rd Rdg Run Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const aliases = {
  AVENUE: 'Ave',
  STREET: 'St',
  COURT: 'Ct',
  CIRCLE: 'Cir',
  LANE: 'Ln',
  BOULEVARD: 'Blvd',
  DRIVE: 'Dr',
  PLACE: 'Pl',
  ROAD: 'Rd',
  PARKWAY: 'Pkwy',
  TRAIL: 'Trl',
  TERRACE: 'Ter',
};
function address(line, city, zip, state, site) {
  line = clean(line).replace(/\./g, '');
  city = clean(city);
  zip = clean(zip);
  if (!site) zip = zip.replace(/^(\d{5})-(?:0000)?$/, '$1');
  if (site && city === 'UNINCORPORATED') city = '';
  if (
    invalid.test(line) ||
    invalid.test(city) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && (!/^\d{5}(-\d{4})?$/.test(zip) || /^00000/.test(zip))) ||
    (site && zip && !/^7[34]\d{3}$/.test(zip)) ||
    !/^[A-Z]{2}$/.test(state)
  )
    throw invalidSourceRecord;
  const unit = line.match(/ (?:APT|UNIT|STE|SUITE|#)[: ]*#?([A-Z0-9]+(?:-[A-Z0-9]+)?)$/);
  if (unit) line = line.slice(0, unit.index);
  const words = line.split(' ');
  const number = words.shift();
  const pre = direction.test(words[0]) ? words.shift() : null;
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const last = words.at(-1);
  const suffix = aliases[last] || types.find((t) => t.toUpperCase() === last);
  if (suffix) words.pop();
  const name = words.join(' ');
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    words.some((w) => direction.test(w)) ||
    /\b(?:PO BOX|P O BOX|UNIT|APT|SUITE|STE|LOT|BLDG|TRLR|BOX|AND|OR|ADDRESS)\b/.test(name) ||
    (!suffix && !/^(?:(?:ST|STATE|US|OK) )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (unit && /^0+$/.test(unit[1]))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit?.[1] || null,
    route_number: null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    county_name: site ? 'Canadian' : undefined,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
  };
}

function valuation(a) {
  for (const key of [
    'land_val',
    'bldg_val',
    'outbldg_val',
    'mh_val',
    'total_val',
    'total_assess',
    'taxable_val',
    'other_ex_amount',
    'hs_ex_amount',
    'tax_rate',
  ])
    if (a[key] != null && (!Number.isFinite(a[key]) || a[key] < 0)) throw Error('Invalid value: ' + key);
  const buildings = [a.bldg_val, a.outbldg_val, a.mh_val];
  const improvements = buildings.every(Number.isFinite) ? buildings.reduce((s, x) => s + x, 0) : null;
  const exemption =
    a.hs_ex_amount != null && a.other_ex_amount != null ? a.hs_ex_amount + a.other_ex_amount : null;
  if (
    improvements != null &&
    a.land_val != null &&
    a.total_val != null &&
    a.total_val !== improvements + a.land_val
  )
    throw Error('Conflicting appraisal components');
  if (
    exemption != null &&
    a.total_assess != null &&
    a.taxable_val != null &&
    Math.max(0, a.total_assess - exemption) !== a.taxable_val
  )
    throw Error('Conflicting net assessment');
  if (
    a.total_assess == null &&
    a.total_val == null &&
    a.land_val == null &&
    a.taxable_val == null &&
    improvements == null
  )
    return null;
  // This layer has no roll year. Frozen years describe an exemption, not the assessment.
  return {
    tax_year: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
    property_building_amount: improvements,
    property_land_amount: a.land_val ?? undefined,
    property_market_value_amount: a.total_val ?? undefined,
    property_assessed_value_amount: a.total_assess ?? undefined,
    property_taxable_value_amount: a.taxable_val ?? undefined,
    property_exemption_amount: exemption ?? undefined,
    millage_rate: a.tax_rate ?? undefined,
  };
}

function owner(a) {
  const n = clean(a.owners_name);
  if (
    !n ||
    invalid.test(n) ||
    clean(a.mail_info) ||
    /\b(?:TRUST|TRUSTEE|ESTATE|C\/O|ET UX|ET VIR)\b/.test(n)
  )
    return;
  if (
    /\b(?:LLC|INC|CORP|LP|LLP|LTD)\.?$/.test(n) &&
    !/\b(?:LLC|INC|CORP|LP|LLP|LTD)\.? (?:&|AND) /.test(n)
  )
    return ['company', { name: n, sunbiz_document_number: null }];
  const person = /^([A-Z]+), *([A-Z]+)(?: ([A-Z]+))?$/.exec(n.replace(/ ET ?AL\.?$/, ''));
  if (!person || /\b(?:JR|SR|II|III|IV|TR|LLC|INC|LTD|CORP)\b/.test(n)) return;
  const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null);
  return [
    'person',
    {
      last_name: title(person[1]),
      first_name: title(person[2]),
      middle_name: title(person[3]),
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ];
}

async function mapPreparedRecord({ input, readCapture, writeRelationship, writeJson }) {
  const captures = input.captures.captures;
  const request = captures[0]?.request;
  const data = JSON.parse(await readCapture('parcel'));
  const id = data.features?.[0]?.attributes?.parcel_id;
  const a = record(data, id);
  const q = request?.multiValueQueryString;
  if (
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    request.url !== url ||
    request.method !== 'GET' ||
    Object.keys(q || {}).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(([key, v]) => JSON.stringify(q[key]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  const source =
    url + '?where=parcel_id%3D%27' + id + '%27&outFields=*&returnGeometry=true&outSR=4326&f=json';
  if (input.captures.sourceUrl !== source) throw invalidSourceRecord;
  const situs = address(a.situs, a.situs_city, a.situs_zip, 'OK', true);
  const tax = valuation(a);
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to });
  async function emit(type, value, name = type) {
    await writeJson(name, value);
    await link(type + '_has_source_http_request', name, 'source_http_request');
    return name;
  }
  await writeJson('source_http_request', request);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  );
  const usage = {
    RA: 'Agricultural',
    UA: 'Agricultural',
    UR: 'Residential',
    RR: 'Residential',
    UC: 'Commercial',
    RC: 'Commercial',
  };
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    ownership_estate_type: 'FeeSimple',
    property_legal_description_text: a.legal?.trim() || null,
    subdivision: a.subdiv_name?.trim() || undefined,
    property_usage_type: usage[a.prop_class],
    build_status: tax?.property_building_amount > 0 ? 'Improved' : undefined,
  });
  await link('property_has_address', 'property', await emit('normalized_address', situs));
  await link('property_has_parcel', 'property', await emit('parcel', { parcel_identifier: id }));
  await link(
    'property_has_file',
    'property',
    await emit('file', {
      name: 'Canadian County Assessor parcel ' + id,
      original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
    }),
  );
  const pos = (v, end = '') => (Number.isInteger(v) && v > 0 ? String(v) + end : null);
  // The assessor defines all townships as north and ranges as west.
  const lotLabel = /\b(?:LT|LOT)\s+([0-9]+(?:-[A-Z0-9]+)+)\b/.exec(a.legal || '')?.[1];
  if (lotLabel && a.subdiv_lot && Number(lotLabel.split('-')[0]) !== a.subdiv_lot)
    throw Error('Conflicting subdivision lot');
  const location = {
    township: pos(a.township, 'N'),
    range: pos(a.range, 'W'),
    section: pos(a.section),
    block: pos(a.subdiv_block),
    lot: lotLabel || pos(a.subdiv_lot),
  };
  if (Object.values(location).some(Boolean))
    await link('property_has_location', 'property', await emit('location', location));
  if (a.parcel_size_units === 'Acres' && Number.isFinite(a.parcel_size) && a.parcel_size > 0) {
    const ac = a.parcel_size;
    await link(
      'property_has_lot',
      'property',
      await emit('lot', {
        lot_size_acre: ac,
        lot_area_sqft: Math.round(ac * 43560) || null,
        lot_type: ac > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
      }),
    );
  }
  if (tax) await link('property_has_tax', 'property', await emit('tax', tax));
  const rings = data.features[0].geometry?.rings;
  if (
    data.spatialReference?.wkid !== 4326 ||
    !rings?.length ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw invalidSourceRecord;
  // Nested and multipart rings cannot be losslessly represented by one Elephant polygon.
  if (rings.length === 1) {
    const ring = rings[0];
    if (ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)))
      throw invalidSourceRecord;
    const polygon = ring.map(([longitude, latitude]) => {
      if (
        !(
          Number.isFinite(longitude) &&
          longitude > -99 &&
          longitude < -97 &&
          Number.isFinite(latitude) &&
          latitude > 35 &&
          latitude < 36
        )
      )
        throw invalidSourceRecord;
      return { latitude, longitude };
    });
    await link('parcel_has_geometry', 'parcel', await emit('geometry', { polygon }));
  }
  const party = owner(a);
  if (party) {
    const [kind, value] = party;
    await link(kind + '_has_property', await emit(kind, value), 'property');
    let mail;
    if (!clean(a.mail_info2) && a.mail_city && a.mail_state && a.mail_zip) {
      try {
        mail = address(a.mail_address, a.mail_city, a.mail_zip, clean(a.mail_state), false);
      } catch {
        /* Ambiguous forwarding or mailing line remains in the capture. */
      }
    }
    if (mail)
      await link(
        kind + '_has_mailing_address',
        kind,
        await emit('normalized_address', mail, 'normalized_address_mail'),
      );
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
