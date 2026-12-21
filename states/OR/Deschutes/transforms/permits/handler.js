// City of Bend Permitting Table. ApplicationNumber is the city's tracking
// number. Use the published UTC issue day as an additional consistency check.
const source = 'bend';
const url =
  'https://services5.arcgis.com/JisFYcK2mIVg9ueP/arcgis/rest/services/Permitting_Table/FeatureServer/0/query';
const fields =
  'ApplicationNumber,ApplicationDate,IssueDate,DateFinaled,TypeDesc,StatusDesc,Address,TAXLOT';
const valid = (id) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9./_-]{0,19}$/.test(id);
function day(value) {
  if (!Number.isSafeInteger(value)) return null;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) && d.getUTCFullYear() >= 1900 && d.getUTCFullYear() <= 9998
    ? d.toISOString().slice(0, 10)
    : null;
}
const date = (s) =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && day(Date.parse(s)) === s;
function windowFilter(from, to) {
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  return "IssueDate >= DATE '" + from + "' AND IssueDate < DATE '" + next + "'";
}
function request(id, issued) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["ApplicationNumber='" + id + "' AND " + windowFilter(issued, issued)],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id, issued) {
  if (
    !valid(id) ||
    !date(issued) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false;
  const a = data.features[0]?.attributes;
  return (
    a?.ApplicationNumber === id &&
    day(a.IssueDate) === issued &&
    Object.keys(a).length === fields.split(',').length &&
    fields.split(',').every((k) => Object.hasOwn(a, k))
  );
}

const invalid = Symbol('invalid evidence');
function text(value) {
  if (value == null) return '';
  if (typeof value !== 'string' || /[\r\n]/.test(value)) throw invalid;
  return value.trim().replace(/ +/g, ' ').toUpperCase();
}
function matches(capture, expected, href) {
  const actual = capture.request,
    q = actual?.multiValueQueryString,
    wanted = expected.multiValueQueryString;
  if (
    !q ||
    actual.method !== 'GET' ||
    actual.url !== url ||
    Object.keys(actual).length !== 3 ||
    Object.keys(q).length !== Object.keys(wanted).length ||
    Object.keys(wanted).some((k) => JSON.stringify(q[k]) !== JSON.stringify(wanted[k]))
  )
    return false;
  const query = Object.entries(wanted)
    .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27'))
    .join('&');
  return typeof href === 'string' && href.replace(/\+/g, '%20') === url + '?' + query;
}
function address(line, city, zip, unit = '', expectedName = null) {
  const match = / (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line);
  if (match && unit && match[1] !== unit) throw invalid;
  const identifier = match?.[1] || unit || null;
  const words = (match ? line.slice(0, match.index) : line).split(' ');
  const number = words.shift(),
    direction = /^(N|S|W|E|NE|NW|SE|SW)$/;
  const pre = direction.test(words[0]) ? words.shift() : null;
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const suffix =
    'Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pl Rd St Ter Trl Way Pkwy Path Sq Run Plz Xing Pass Pt Cmn Rdg Bnd Vw Hts Cres'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1));
  const hasType = words.join(' ') !== expectedName;
  if (hasType && !suffix) throw invalid;
  if (hasType) words.pop();
  const street = words.join(' ');
  if (
    !/[A-Z]/.test(street) ||
    !/^[1-9][0-9]{0,5}[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNKNOWN|UNNAMED|TBD|VACANT|NONE|NULL|LOT|UNIT|APT|STE|SUITE|BLDG|PO BOX|P O BOX|AND|[0-9]+)\b/.test(
      street,
    ) ||
    (identifier &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(identifier) ||
        /^(0+|UNKNOWN|NONE|TBD|NULL)$/.test(identifier))) ||
    (city && (!/^[A-Z][A-Z '-]*$/.test(city) || /^(UNKNOWN|NONE|NULL|TBD)$/.test(city))) ||
    (zip && !/^97\d{3}(-\d{4})?$/.test(zip))
  )
    throw invalid;
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: street,
    street_suffix_type: hasType ? suffix : null,
    street_post_directional_text: post,
    unit_identifier: identifier,
    route_number: null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    county_name: 'Deschutes',
    state_code: 'OR',
    country_code: 'US',
  };
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures)) return ctx.block('UNSUPPORTED_ARCHIVE');
  const [c] = archive.captures;
  if (
    archive.captures.length !== 1 ||
    c?.name !== source ||
    c.type !== 'json' ||
    c.path !== 'captures/' + source + '.json'
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.[source]) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const raw = await ctx.readCapture(source);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return ctx.reject('INVALID_JSON');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('SOURCE_TEMPORARY');
  const entities = [],
    links = [];
  const link = (type, from, to) => links.push({ name: 'rel_' + from + '_' + to, type, from, to });
  function add(type, value, paths, name = type) {
    entities.push({ name, value, paths });
    link(type + '_has_source_http_request', name, 'source_http_request');
    return name;
  }
  let reason;
  try {
    reason = prepareRecord({ data, archive, c, parcel: ctx.input.parcel, add, link });
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');
    throw e;
  }
  if (reason) return ctx.skip(reason);
  link(
    'source_http_request_has_source_document',
    'source_http_request',
    ctx.input.capture_documents[source],
  );
  for (const { name, value, paths } of entities) {
    for (const [field, path] of Object.entries(paths))
      if (value[field] != null) ctx.map(source, path, { entity: name, field });
  }
  await ctx.writeJson('source_http_request', c.request);
  for (const { name, value } of entities) await ctx.writeJson(name, value);
  for (const rel of links) await ctx.writeRelationship(rel);
}

function prepareRecord({ data, archive, c, parcel, add, link }) {
  const a = data?.features?.[0]?.attributes,
    id = a?.ApplicationNumber,
    issued = day(a?.IssueDate);
  if (
    !exact(data, id, issued) ||
    !matches(c, request(id, issued), archive.sourceUrl) ||
    (archive.request_identifier != null && archive.request_identifier !== id)
  )
    throw invalid;
  if (!text(a.Address)) return 'NO_SITUS';
  const match = /^([^,]+), ([A-Z][A-Z '-]*), OR (97\d{3}(?:-\d{4})?)$/.exec(text(a.Address));
  if (!match) throw invalid;
  const site = address(match[1], match[2], match[3]);
  const pin = a.TAXLOT;
  if (
    (pin != null && pin !== '' && (typeof pin !== 'string' || !/^[0-9A-Z]{13}$/.test(pin))) ||
    (parcel != null && parcel.parcel_identifier !== pin)
  )
    throw invalid;
  const applied = day(a.ApplicationDate),
    finaled = day(a.DateFinaled);
  if (
    (a.ApplicationDate !== null && (!applied || applied > issued)) ||
    (a.DateFinaled !== null && (!finaled || finaled < issued))
  )
    throw invalid;
  const type = text(a.TypeDesc),
    status = text(a.StatusDesc);
  if (!type || !status) throw invalid;
  const types = new Map([
    ['ELECTRICAL', 'Electrical'],
    ['MECHANICAL', 'MechanicalHVAC'],
    ['PLUMBING', 'Plumbing'],
    ['DEMOLITION', 'Demolition'],
    ['SOLAR', 'Solar'],
    ['ADDITION', 'BuildingAddition'],
    ['FIRE SPRINKLER', 'FireProtectionSystem'],
    ['FIRE ALARM', 'FireProtectionSystem'],
    ['ROOFING', 'Roofing'],
    ['RIGHT OF WAY', 'RightOfWayPermit'],
  ]);
  const actions = new Map([
    ['NEW CONSTRUCTION/INSTALLATION', 'New'],
    ['ADDITION', 'Addition'],
    ['DEMOLITION', 'Remove'],
    ['ALTERATION', 'Alteration'],
    ['REPAIR', 'Repair'],
    ['REPLACEMENT', 'Replacement'],
  ]);
  const statuses = new Map([
    ['ISSUED', 'Permitted'],
    ['PERMIT ISSUED', 'Permitted'],
    ['CANCELLED', 'Cancelled'],
    ['ON HOLD', 'OnHold'],
  ]);
  // DateFinaled is the city's date of completed inspections, not a
  // construction completion or permit closure date.
  const improvement = {
    permit_number: id,
    application_received_date: applied,
    permit_issue_date: issued,
    final_inspection_date: finaled,
    improvement_type: types.get(type) ?? null,
    improvement_action: actions.get(type) ?? null,
    improvement_status: statuses.get(status) ?? null,
    completion_date: null,
    contractor_type: null,
  };
  const attr = (k) => ['features', 0, 'attributes', k];
  add('property_improvement', improvement, {
    permit_number: attr('ApplicationNumber'),
    application_received_date: attr('ApplicationDate'),
    permit_issue_date: attr('IssueDate'),
    final_inspection_date: attr('DateFinaled'),
    improvement_type: attr('TypeDesc'),
    improvement_action: attr('TypeDesc'),
    improvement_status: attr('StatusDesc'),
  });
  const paths = Object.fromEntries(
    Object.keys(site)
      .filter((k) => !['country_code', 'county_name'].includes(k))
      .map((k) => [k, attr('Address')]),
  );
  link(
    'property_improvement_has_address',
    'property_improvement',
    add('normalized_address', site, paths),
  );
  link(
    'property_improvement_has_file',
    'property_improvement',
    add(
      'file',
      { name: 'City of Bend permit ' + id, original_url: archive.sourceUrl },
      { name: attr('ApplicationNumber') },
    ),
  );
  // Bend exposes one site and tax lot even for a multi-site project.
  if (pin)
    link(
      'parcel_has_property_improvement',
      add('parcel', { parcel_identifier: pin }, { parcel_identifier: attr('TAXLOT') }),
      'property_improvement',
    );
}
