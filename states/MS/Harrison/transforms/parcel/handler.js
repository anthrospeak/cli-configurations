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
function address(number, pre, name, type, post, unit) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    /^\d+ /.test(name) ||
    /^(?:STREET|ROAD|DRIVE|LANE|HIGHWAY|UNKN|TBD|TO BE DETERMINED|NOT ON FILE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(
      name,
    ) ||
    /\b(?:RD|DR|ST|LN|WAY|BLVD|CT|AVE|ROAD|DRIVE|LANE|STREET) \d/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit].some((x) => placeholder.test(x.replaceAll('.', ''))) ||
    /\b(?:P\.? O\.? BOX|P\.?O\.? BOX|AND|OR|BLK|BLOCK|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY|BAYOU)$/.test(name) &&
      !/^(?:MS |US |MISSISSIPPI |OLD )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(
        name,
      )) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    /^\d+-\d+$|^[A-Z]-[A-Z]$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit)))
  )
    throw invalid;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: null,
    state_code: 'MS',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number:
      /^(?:MS |US |MISSISSIPPI |OLD )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

// Only the physical address identifies the parcel site.
// Reject block references, ranges and multiple locations rather than choosing a site.
function siteAddress(raw) {
  if (typeof raw !== 'string' || /[\r\n]/.test(raw)) throw invalid;
  const line = clean(raw).replace(/,$/, '').trim();
  const marker =
    / (?:# ?|(?:UNIT|APT|SUITE|STE) #? ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HIGHWAY|HWY|ROUTE) #/.test(line)) throw invalid;
  const unit = marker.exec(line)?.[1] || '';
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : '';
  const post =
    words.length > 2 && direction.test(words.at(-1)) ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(number, pre, words.join(' '), type, post, unit),
    county_name: 'Harrison',
  };
}
function sameRequest(actual, expected) {
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    Object.keys(actual).every((k) =>
      ['method', 'url', 'multiValueQueryString'].includes(k),
    ) &&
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
  const capture = ctx.input.captures.captures[0];
  if (!sameRequest(capture?.request, expected)) throw invalid;
  const text = ctx.readCaptureBytes(name).toString();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw invalid;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) throw transient;
  if (!Array.isArray(data)) throw invalid;
  return data;
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(
        ([k, v]) =>
          encodeURIComponent(k) +
          '=' +
          encodeURIComponent(v[0]).replace(/'/g, '%27'),
      )
      .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures))
    return ctx.block('UNSUPPORTED_ARCHIVE');
  if (archive.captures.length !== 1 || archive.captures[0]?.name !== 'parcels')
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.parcels)
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  let record;
  try {
    record = verify(ctx, archive);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');
    if (e === transient) return ctx.retry('SOURCE_TEMPORARY');
    throw e;
  }
  if (record.skip) return ctx.skip(record.skip);
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const source = 'source_http_request_parcels';
  await ctx.writeJson(source, archive.captures[0].request);
  await link(
    'source_http_request_has_source_document',
    source,
    ctx.input.capture_documents.parcels,
  );
  async function entity(type, value, name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, source);
    return name;
  }
  await write(ctx, record, entity, link);
}

// Mississippi's copy of Harrison County Approved Parcels. Only PHYSADDR is situs.
const isPin = (id) =>
  typeof id === 'string' && /^\d{4}[A-Z]?-\d{2}-\d{3}\.\d{3}$/.test(id);
const columns = ['parcelid', 'physaddr', 'secttownra', 'the_geom'];
function request(id) {
  return {
    method: 'GET',
    url: 'https://data.mmcp.ms.gov/resource/quj8-9rcw.json',
    multiValueQueryString: {
      $select: [columns.join(',')],
      parcelid: [id],
      $limit: ['2'],
    },
  };
}

function exact(rows, id) {
  return (
    Array.isArray(rows) &&
    rows.length === 1 &&
    rows[0]?.parcelid === id &&
    Object.keys(rows[0]).every((key) => columns.includes(key))
  );
}

// MultiPolygon members have one outer ring and possibly holes. The target
// represents only filled polygons. Do not flatten interior rings.
function boundary(member) {
  if (!Array.isArray(member) || member.length !== 1) throw invalid;
  const ring = member[0];
  if (
    !Array.isArray(ring) ||
    ring.length < 4 ||
    ring.some(
      (p) =>
        !Array.isArray(p) ||
        p.length !== 2 ||
        !p.every(Number.isFinite) ||
        p[0] < -89.34176 ||
        p[0] > -88.79514 ||
        p[1] < 30.13984 ||
        p[1] > 30.6773,
    ) ||
    ring[0].join() !== ring.at(-1).join()
  )
    throw invalid;
  let area = 0;
  for (let i = 1; i < ring.length; i++)
    area += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1]);
  if (!area) throw invalid;
  return ring.map(([longitude, latitude]) => ({ longitude, latitude }));
}

function verify(ctx, archive) {
  const q = archive.captures[0].request?.multiValueQueryString;
  const id = archive.request_identifier ?? q?.parcelid?.[0];
  if (
    !isPin(id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    throw invalid;
  const req = request(id);
  if (archive.sourceUrl != null && archive.sourceUrl !== href(req))
    throw invalid;
  const rows = evidence(ctx, 'parcels', req);
  if (!exact(rows, id)) throw invalid;
  const { physaddr, secttownra, the_geom: geom } = rows[0];
  if (physaddr != null && typeof physaddr !== 'string') throw invalid;
  if (!clean(physaddr) || /^0+\b/.test(clean(physaddr)))
    return { skip: 'NO_NUMBERED_SITE' };
  const site = siteAddress(physaddr);
  if (
    geom?.type !== 'MultiPolygon' ||
    Object.keys(geom).some((k) => !['type', 'coordinates'].includes(k)) ||
    !Array.isArray(geom.coordinates) ||
    !geom.coordinates.length
  )
    throw invalid;
  const polygons = geom.coordinates.map(boundary);
  if (secttownra != null && typeof secttownra !== 'string') throw invalid;
  const survey = /^S(0[1-9]|[12]\d|3[0-6])-T(\d{2})-R(\d{2})$/.exec(
    clean(secttownra),
  );
  const location = survey &&
    survey[2] !== '00' &&
    survey[3] !== '00' && {
      section: survey[1],
      township: survey[2],
      range: survey[3],
      block: null,
      lot: null,
    };
  const file = {
    name: 'Harrison County MS Approved Parcels ' + id,
    original_url: href(req),
  };
  return { id, site, polygons, location, file };
}

async function write(
  ctx,
  { id, site, polygons, location, file },
  entity,
  link,
) {
  const trace = (k, entity, field) =>
    ctx.map('parcels', [0, k], { entity, field });
  trace('parcelid', 'property', 'parcel_identifier');
  trace('parcelid', 'parcel', 'parcel_identifier');
  await entity('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  });
  for (const [field, v] of Object.entries(site))
    if (v && !['country_code', 'county_name', 'state_code'].includes(field))
      trace('physaddr', 'normalized_address', field);
  await link(
    'property_has_address',
    'property',
    await entity('normalized_address', site),
  );
  await link('property_has_file', 'property', await entity('file', file));
  if (location) {
    for (const field of ['section', 'township', 'range'])
      trace('secttownra', 'location', field);
    await link(
      'property_has_location',
      'property',
      await entity('location', location),
    );
  }
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: id }),
  );
  for (const [i, polygon] of polygons.entries()) {
    const name = 'geometry_' + i;
    ctx.map('parcels', [0, 'the_geom', 'coordinates', i, 0], {
      entity: name,
      field: 'polygon',
    });
    await link(
      'parcel_has_geometry',
      'parcel',
      await entity('geometry', { polygon }, name),
    );
  }
}
