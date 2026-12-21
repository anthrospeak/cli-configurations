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

const base = 'https://cherokeecountyga.gov/cherokeestatus/permit-applications-';
const endpoint = base + 'detail.php';
const types = {
  Building: 'GeneralBuilding',
  Mechanical: 'MechanicalHVAC',
  Electrical: 'Electrical',
  Plumbing: 'Plumbing',
  Driveway: 'DrivewayPermit',
  'Fire Prevention': 'FireProtectionSystem',
  Demolition: 'Demolition',
};
const clean = (s) => s.replace(/\s+/g, ' ').trim();
const validDate = (d) =>
  typeof d === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
const validNumber = (n) => typeof n === 'string' && /^PR\d{11}$/.test(n);
function day(text) {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(text);
  if (!m) throw Error('Missing permit date');
  const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(m[1]) + 1;
  const date = m[3] + '-' + String(month).padStart(2, '0') + '-' + m[2].padStart(2, '0');
  if (!validDate(date)) throw invalidSourceRecord;
  return date;
}
function detail(html, load) {
  // The server can stop while rendering inspection schedules. Require all core permit sections.
  if (!html.includes('end subapplications') || /Fatal error/i.test(html.split('end subapplications')[0]))
    throw Error('Incomplete permit');
  const $ = load(html);
  function values(label) {
    return $('.container span.label')
      .filter((_, e) => clean($(e).text()) === label)
      .toArray()
      .map((e) => clean($(e).parent().clone().find('span.label').remove().end().text()));
  }
  function one(k) {
    const v = values(k);
    if (v.length !== 1) throw Error('Missing or conflicting ' + k);
    return v[0];
  }
  const permit_number = one('Application Number'),
    kind = one('Application Type'),
    date = day(one('Application Started')),
    issued = day(one('Issued'));
  if (
    !validNumber(permit_number) ||
    one('Jurisdiction') !== 'Cherokee County' ||
    !Object.hasOwn(types, kind) ||
    one('Status') !== 'Issued' ||
    issued < date ||
    one('Final')
  )
    throw invalidSourceRecord;
  const site = one('Address:');
  const parts =
    /^(.+) (Ball Ground|Holly Springs|Nelson|Waleska|Acworth|Canton|Woodstock|Jasper|Alpharetta|Roswell|Marietta|Cumming|White|Kennesaw|Talking Rock), GA\s*(3\d{4}(?:-\d{4})?)$/i.exec(
      site,
    );
  if (!parts) throw Error('Unresolved permit site');
  const address = situs(parts[1], parts[2], parts[3]);
  const parcel = one('Parcel:').replace(/ /g, '');
  const ids = /^(\d{2}[A-Z]\d{2}[A-Z]?\d{3}[A-Z]{0,2})(\d{2}-\d{4}-\d{4})$/.exec(parcel);
  if (!ids) throw Error('Unresolved Cherokee tax parcel');
  const improvement = {
    permit_number,
    application_received_date: date,
    permit_issue_date: issued,
    improvement_type: types[kind],
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  };
  const description = one('Description');
  if (/^replac(?:e|ing|ement)\b/i.test(description)) improvement.improvement_action = 'Replacement';
  else if (/^repair(?:ing)?\b/i.test(description) && !/\breplac/i.test(description))
    improvement.improvement_action = 'Repair';
  const contractors = values('Contractor').filter(
    (n) =>
      !n.includes('/') &&
      /\b(?:LLC|INC|CORP|CONSTRUCTION|RENOVATIONS|ELECTRICAL|PLUMBING|HEATING|COOLING|MECHANICAL|ROOFING|BUILDERS)\b/i.test(
        n,
      ),
  );
  return { improvement, parcel_identifier: ids[1], address, kind, contractors };
}

import * as cheerio from 'cheerio';
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const [c, ...others] = input.captures.captures;
  if (others.length || c?.name !== 'permit' || c.request.url !== endpoint || c.request.method !== 'POST')
    throw invalidSourceRecord;
  const { improvement, address, parcel_identifier, contractors } = detail(
    readCaptureBytes('permit').toString(),
    cheerio.load,
  );
  if (
    c.request.body !==
    'application_number=' +
      improvement.permit_number +
      '&d=30&recordstart=0&descript=&contact_name=&street_address=&pin=&map=&filter=dateentered&sortorder=desc&bythis='
  )
    throw invalidSourceRecord;
  const req = 'source_http_request_permit';
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to });
  await writeJson(req, c.request);
  const doc = input.capture_documents?.permit;
  if (doc) await link('source_http_request_has_source_document', req, doc);
  async function entity(type, data, suffix = '') {
    const name = type + suffix;
    await writeJson(name, data);
    await link(type + '_has_source_http_request', name, req);
    return name;
  }
  const key = await entity('property_improvement', improvement);
  await link('property_improvement_has_address', key, await entity('normalized_address', address));
  await link('parcel_has_property_improvement', await entity('parcel', { parcel_identifier }), key);
  await link(
    'property_has_property_improvement',
    await entity('property', {
      parcel_identifier,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    }),
    key,
  );
  for (const [i, name] of contractors.entries())
    await link(
      'property_improvement_has_contractor',
      key,
      await entity('company', { name, sunbiz_document_number: null }, '_' + i),
    );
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
