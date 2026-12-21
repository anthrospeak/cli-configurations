// Kershaw County GIS Department, public 2025 Permits, layer 0.
// Issue_Date is an ArcGIS DateOnly field. No local timezone conversion.
const url =
  'https://services6.arcgis.com/kyYrMHheB5jkAnFA/arcgis/rest/services/2025_Permits/FeatureServer/0/query';
function date(x) {
  if (
    typeof x !== 'string' ||
    !/^2025-\d\d-\d\d$/.test(x) ||
    !Number.isFinite(Date.parse(x)) ||
    new Date(x).toISOString().slice(0, 10) !== x
  )
    throw invalidSourceRecord;
  return x;
}
const kinds = {
  'Accessory Structure': ['GeneralBuilding'],
  'Accessory Structure - Flood': ['GeneralBuilding'],
  'Single Family Residence': ['ResidentialConstruction'],
  'Residential Addition': ['BuildingAddition', 'Addition'],
  'Residential Swimming Pool': ['PoolSpaInstallation'],
  'Exterior Renovation (Roof/Window/Door/Siding)': [
    'ExteriorOpeningsAndFinishes',
    'Alteration',
  ],
  'Alteration/Renovation': ['GeneralBuilding', 'Alteration'],
  'Commercial Alteration/Renovation': ['CommercialConstruction', 'Alteration'],
  'Foundation Repair': ['GeneralBuilding', 'Repair'],
  'Residential Electrical': ['Electrical'],
  'Commercial Electrical': ['Electrical'],
  'Residential Plumbing': ['Plumbing'],
  'Commercial Plumbing': ['Plumbing'],
  'Residential Mechanical': ['MechanicalHVAC'],
  'Commercial Mechanical': ['MechanicalHVAC'],
  'Manufactured Home': ['MobileHomeRV'],
  'Manufactured Home Moving': ['StructureMove'],
  'Manufactured Home Demolition': ['Demolition', 'Remove'],
  Dock: ['DockAndShore'],
};
function key(a) {
  if (
    !Number.isSafeInteger(a.ObjectId) ||
    a.ObjectId < 1 ||
    !Number.isSafeInteger(a.Permit__) ||
    !/^202[45]\d{5}$/.test(String(a.Permit__))
  )
    throw Error('Invalid permit identifiers');
  return {
    issued: date(a.Issue_Date),
    object_id: String(a.ObjectId),
    permit_number: String(a.Permit__),
  };
}
function filter(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issued,object_id,permit_number' ||
    typeof row.object_id !== 'string' ||
    !/^[1-9]\d{0,8}$/.test(row.object_id) ||
    typeof row.permit_number !== 'string' ||
    !/^202[45]\d{5}$/.test(row.permit_number)
  )
    throw invalidSourceRecord;
  return (
    'ObjectId = ' +
    row.object_id +
    ' AND Permit__ = ' +
    row.permit_number +
    " AND Issue_Date = DATE '" +
    date(row.issued) +
    "'"
  );
}
const query = (where, fields = '*') => ({
  where: [where],
  outFields: [fields],
  returnGeometry: ['false'],
  orderByFields: ['ObjectId'],
  f: ['json'],
});
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes);
}
function detail(data, where) {
  const rows = features(data);
  if (
    rows.length !== 1 ||
    filter(key(rows[0])) !== where ||
    !Object.hasOwn(kinds, rows[0].Report_Code)
  )
    throw invalidSourceRecord;
  return rows[0];
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'SC') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:SC |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:SC |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '');
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw invalidSourceRecord;
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw invalidSourceRecord;
  if (a.property_type === 'condo' && !unit && !inline)
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Kershaw',
  };
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [c, ...others] = input.captures.captures;
  const r = c?.request;
  if (
    others.length ||
    c?.name !== 'permit' ||
    c.type !== 'json' ||
    c.path !== 'captures/permit.json' ||
    r?.method !== 'GET' ||
    r.url !== url ||
    Object.keys(r).length !== 3
  )
    throw invalidSourceRecord;
  const q = r.multiValueQueryString;
  const a = detail(JSON.parse(await readCapture(c.name)), q.where?.[0]);
  const expected = query(filter(key(a)));
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => JSON.stringify(expected[k]) !== JSON.stringify(q[k]),
    )
  )
    throw Error('Permit request mismatch');
  const parcel = a.Parcel_Number;
  if (
    typeof parcel !== 'string' ||
    !/^(?!000-00-00-000$)\d{3}-\d{2}-[A-Z0-9]{2}-\d{3}[A-Z]?(?:(?:-| )[A-Z][A-Z0-9]{1,5})?$/.test(
      parcel,
    )
  )
    throw invalidSourceRecord;
  // The combined permit address often ends with a locality. Never infer
  // one from the parcel number or use a ZIP from another service.
  const line = clean(a.Permit_Address___Parcel);
  const city =
    / (LIBERTY HILL|HEATH SPRINGS|CAMDEN|ELGIN|LUGOFF|CASSATT|KERSHAW|BETHUNE|RIDGEWAY|WESTVILLE|REMBERT|JEFFERSON|BISHOPVILLE)$/.exec(
      line,
    );
  const street = (city ? line.slice(0, city.index) : line).replace(
    / (WEST|EAST|NORTH|SOUTH)$/,
    (_, v) => ' ' + v[0],
  );
  const site = siteOf({ street, city: city?.[1], state: 'SC' });
  const [type, action] = kinds[a.Report_Code];
  const permit = {
    permit_number: String(a.Permit__),
    permit_issue_date: a.Issue_Date,
    improvement_type: type,
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  };
  if (action) permit.improvement_action = action;
  if (a.Permit_Fee != null && a.Permit_Fee !== '') {
    if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(a.Permit_Fee))
      throw Error('Malformed permit fee');
    permit.fee = Number(a.Permit_Fee.replace(/[$,]/g, ''));
  }
  // Valuation is not a fee. Total SF alone cannot identify a room, living
  // area or structure. Keep those measurements in the original document.
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_to_' + to, type, from, to });
  async function emit(type, data) {
    await writeJson(type, data);
    await link(type + '_has_source_http_request', type, 'source_http_request');
  }
  await writeJson('source_http_request', r);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  );
  await emit('normalized_address', site);
  await emit('property_improvement', permit);
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  );
  await emit('parcel', { parcel_identifier: parcel });
  await link(
    'parcel_has_property_improvement',
    'parcel',
    'property_improvement',
  );
  await emit('property', {
    parcel_identifier: parcel,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  });
  await link(
    'property_has_property_improvement',
    'property',
    'property_improvement',
  );
  const original_url =
    url +
    '?' +
    Object.entries(expected)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0])
            .replaceAll("'", '%27')
            .replaceAll('*', '%2A'),
      )
      .join('&');
  await emit('file', {
    name: 'Kershaw County GIS 2025 Permits ' + a.Permit__ + ' ' + a.Report_Code,
    original_url,
    file_format: null,
  });
  await link('property_improvement_has_file', 'property_improvement', 'file');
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
