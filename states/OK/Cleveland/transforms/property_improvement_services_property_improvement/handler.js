// City of Norman Single Family Permits 2018, item ce0b4b16556b4543b77b99d0e4702e69.
const url =
  'https://services.arcgis.com/rt1leD4Hj3sLGHNL/arcgis/rest/services/Single_Family_Permits_2018/FeatureServer/0/query';
const day = (d) =>
  typeof d === 'string' && /^2018-\d\d-\d\d$/.test(d) && new Date(d).toISOString().slice(0, 10) === d;
const query = (r) => ({
  where: [
    'FID=' + r.fid + " AND PERMIT_NUM='" + r.permit_number + "' AND ISSUED=DATE '" + r.issue_date + "'",
  ],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
});
function row(a) {
  if (
    !Number.isSafeInteger(a?.FID) ||
    a.FID <= 0 ||
    typeof a.PERMIT_NUM !== 'string' ||
    !/^[0-9]+$/.test(a.PERMIT_NUM) ||
    !Number.isSafeInteger(a.ISSUED) ||
    a.ISSUED % 86400000 !== 0
  )
    throw Error('Invalid issued permit');
  const issue_date = new Date(a.ISSUED).toISOString().slice(0, 10);
  if (!day(issue_date)) throw Error('Permit outside archive');
  return { fid: String(a.FID), permit_number: a.PERMIT_NUM, issue_date };
}
function records(j) {
  if (j.error || j.exceededTransferLimit || !Array.isArray(j.features))
    throw invalidSourceRecord;
  return j.features.map((f) => f.attributes);
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
const placeholder =
  /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|NO NAME|NO ADDRESS|NO SITUS|NO STREET|NOT ASSIGNED|NOT PROVIDED|NOT FOUND|NO STREET NAME|NONAME|NOT AVAILABLE|NOT APPLICABLE|UNADDRESSED|UNLOCATED|UNDEFINED|UNDETERMINED|MISSING|VACANT|NULL|NONE|NA|N A|UNK|TBA|TBD|PENDING|VARIOUS|MULTIPLE|TEST|X+)\b/;
const direction = (v) => /^(N|S|W|E|NE|NW|SE|SW)$/.test(v);
const suffixes =
  'Ave Blvd Cir Ct Cv Dr Expy Hwy Ln Loop Pkwy Pl Pt Rd Rdg Run Sq St Ter Trce Trl Way Xing Path Pike Pass Bnd Park Vw Vis Mnr'.split(
    ' ',
  );
function address(raw, place, postal, unit = '', state = 'OK', site = true) {
  let line = clean(raw).replace(/\./g, ''),
    city = clean(place),
    zip = clean(postal);
  const u = /,? (?:APT |UNIT |STE |SUITE |#) *#?([A-Z0-9-]+)$/.exec(line);
  if (u) line = line.slice(0, u.index);
  const given = clean(unit);
  unit = given.replace(/^(?:APT |UNIT |STE |SUITE |#) *#?/, '');
  if (given && (!unit || /^(?:APT|UNIT|STE|SUITE)$/.test(unit))) throw invalidSourceRecord;
  if (unit && u && u[1] !== unit) throw invalidSourceRecord;
  unit = unit || u?.[1] || null;
  const words = line.split(' '),
    number = words.shift();
  const pre = direction(words[0]) ? words.shift() : null,
    post = direction(words.at(-1)) ? words.pop() : null;
  const suffix = suffixes.find((x) => x.toUpperCase() === words.at(-1));
  if (suffix) words.pop();
  const name = words.join(' ');
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    placeholder.test(line) ||
    words.some(direction) ||
    /\b(?:PO BOX|P O BOX|BOX|BLDG|UNIT|APT|STE|SUITE|LOT|AND|OR|ADDRESS)\b/.test(name) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^0+$/.test(unit) || placeholder.test(unit))) ||
    (city && (!/^[A-Z][A-Z '-]+$/.test(city) || placeholder.test(city))) ||
    (zip && (!/^\d{5}(-\d{4})?$/.test(zip) || /^00000/.test(zip) || (site && !/^7[34]/.test(zip)))) ||
    !/^[A-Z]{2}$/.test(state)
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    state_code: state,
    country_code: 'US',
    county_name: site ? 'Cleveland' : undefined,
  };
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    { name, request } = captures[0];
  const rows = records(JSON.parse(await readCapture('permit')));
  if (
    rows.length !== 1 ||
    captures.length !== 1 ||
    name !== 'permit' ||
    request.method !== 'GET' ||
    request.url !== url
  )
    throw invalidSourceRecord;
  const a = rows[0],
    r = row(a),
    expected = query(r),
    q = request.multiValueQueryString;
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k]))
  )
    throw Error('Permit request mismatch');
  const source =
    url +
    '?where=' +
    encodeURIComponent(expected.where[0]).replace(/'/g, '%27').replace(/%20/g, '+') +
    '&outFields=*&returnGeometry=false&f=json';
  if (input.captures.sourceUrl !== source) throw invalidSourceRecord;
  const geocoded = [a.House, a.StPreDir, a.StPreType, a.StName, a.StType, a.StDir]
    .map(clean)
    .filter(Boolean)
    .join(' ');
  const street = clean(a.ADDRESS),
    parts = [a.STREET_NUM, a.DIRECTION, a.STREET_NAM, a.STREET_TYP, a.POST_DIR]
      .map(clean)
      .filter(Boolean)
      .join(' ');
  if (
    street !== geocoded ||
    clean(a.Country) !== 'USA' ||
    (clean(a.State) && clean(a.State) !== 'OKLAHOMA') ||
    street !== parts ||
    clean(a.ARC_Single) !== street ||
    clean(a.StAddr) !== street ||
    clean(a.SubAddUnit) ||
    clean(a.SubAddType) ||
    clean(a.City) !== 'NORMAN' ||
    (clean(a.County) && !/^CLEVELAND( COUNTY)?$/.test(clean(a.County))) ||
    (clean(a.StateAbbr) && clean(a.StateAbbr) !== 'OK') ||
    clean(a.Match_addr) !== street + ', ' + clean(a.City)
  )
    throw invalidSourceRecord;
  const site = address(street, a.City, a.ZIP);
  if (!/^1 FAMILY, NEW CONSTRUCTION(?:-\d+)?$/.test(clean(a.PERMIT_TYP)))
    throw Error('Unsupported permit classification');
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  await writeJson('source_http_request', request);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  );
  async function emit(type, data, edge) {
    await writeJson(type, data);
    await link(type + '_has_source_http_request', type, 'source_http_request');
    if (edge) await link('property_improvement_has_' + edge, 'property_improvement', type);
  }
  const company = clean(a.CONTRACTOR);
  await emit('property_improvement', {
    permit_number: r.permit_number,
    permit_issue_date: r.issue_date,
    improvement_status: 'Permitted',
    improvement_type: 'ResidentialConstruction',
    improvement_action: 'New',
    completion_date: null,
    contractor_type: null,
  });
  await emit('normalized_address', site, 'address');
  await emit(
    'file',
    {
      name: 'Norman issued single family permit ' + r.permit_number,
      original_url: input.captures.sourceUrl.replace('*', '%2A'),
    },
    'file',
  );
  if (
    /\b(?:LLC|INC|LP|LTD|CORP|COMPANY|CONSTRUCTION|BUILDERS|HOMES(?: OF [A-Z ]+)?)\.?$/.test(company) &&
    !/[;\/]|\bET AL\b/.test(company)
  )
    await emit('company', { name: a.CONTRACTOR.trim(), sunbiz_document_number: null }, 'contractor');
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
