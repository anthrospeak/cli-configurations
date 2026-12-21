const required = ['permit'];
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
function address(number, pre, name, type, post, unit, city, zip, state) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    /^(?:STREET|ROAD|DRIVE|LANE|HIGHWAY|UNKN|TBD|TO BE DETERMINED|NOT ON FILE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(
      name,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => placeholder.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:IN |US |INDIANA )?(?:HWY|HIGHWAY|ROUTE|RT|RTE) \d+[A-Z]?$/.test(
        name,
      )) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalid;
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
      /^(?:IN |US |INDIANA )?(?:HWY|HIGHWAY|ROUTE|RT|RTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

function siteAddress(street, csz) {
  if (typeof street !== 'string' || /[\r\n]/.test(street.trim())) throw invalid;
  const place =
    csz == null
      ? null
      : /^([A-Z][A-Z '-]+),? IN (\d{5}(?:-\d{4})?)$/.exec(clean(csz));
  if (
    csz != null &&
    (!place || typeof csz !== 'string' || /^0{5}/.test(place[2]))
  )
    throw invalid;
  const marker =
    /(?:^| )(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const line = clean(street),
    unit = marker.exec(line)?.[1] || '';
  if (
    /^\d+-\d+$|^[A-Z]-[A-Z]$/.test(unit) ||
    /\b(?:RD|ST|DR|LN|CT|AVE|BLVD) +\d/.test(line)
  )
    throw invalid;
  if (/\b(?:HIGHWAY|HWY|ROUTE|RT|RTE) #/.test(line)) throw invalid;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : '';
  const post =
    words.length > 2 && direction.test(words.at(-1)) ? words.pop() : '';
  const type = words.length > 1 && suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit,
      place?.[1] || '',
      place?.[2] || '',
      'IN',
    ),
    county_name: 'St. Joseph',
  };
}
function traceAddress(ctx, source, street, site) {
  for (const field of [
    'street_name',
    'street_number',
    'street_suffix_type',
    'unit_identifier',
    'street_pre_directional_text',
    'street_post_directional_text',
    'route_number',
  ])
    if (site[field])
      ctx.map(source, ['features', 0, 'attributes', street], {
        entity: 'normalized_address',
        field,
      });
  if (site.city_name)
    for (const field of [
      'city_name',
      'state_code',
      'postal_code',
      'plus_four_postal_code',
    ])
      if (site[field])
        ctx.map(
          source,
          [
            'features',
            0,
            'attributes',
            field === 'city_name'
              ? 'PROP_CITY'
              : field === 'state_code'
                ? 'PROP_STATE'
                : 'PROP_ZIP',
          ],
          {
            entity: 'normalized_address',
            field,
          },
        );
}
function sameRequest(actual, expected) {
  if (!expected?.multiValueQueryString) return false;
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    Object.keys(actual).length === 3 &&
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
  if (record.skip) return ctx.skip(record.skip);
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
const localPin = (id) =>
  typeof id === 'string' && /^\d{3}-\d{4}-\d{4,6}$/.test(id);
const url =
  'https://services.arcgis.com/OjftlhRHkAABcyiF/arcgis/rest/services/active_permits_gdb2/FeatureServer/1/query';
const validNumber = (n) => typeof n === 'string' && /^[A-Z]{2}\d{8}$/.test(n);
const projection = 'PermitNumber,PermitDate,PIN,Address,PermitType';
function request(number) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["PermitNumber='" + number + "'"],
      outFields: [projection],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function detail(data, number) {
  const a = data?.features?.[0]?.attributes;
  return (
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    !data.exceededTransferLimit &&
    a?.PermitNumber === number &&
    Object.keys(a).sort().join() === projection.split(',').sort().join()
  );
}
function day(t) {
  if (
    !Number.isSafeInteger(t) ||
    t % 86400000 !== 0 ||
    t < Date.UTC(1900, 0, 1) ||
    t >= Date.UTC(2100, 0, 1)
  )
    throw invalid;
  return new Date(t).toISOString().slice(0, 10);
}

function verify(ctx, archive) {
  const number = archive.request_identifier;
  if (!validNumber(number)) throw invalid;
  const req = request(number),
    data = evidence(ctx, 'permit', req);
  if (!detail(data, number)) throw invalid;
  const a = data.features[0].attributes;
  if (
    !localPin(a.PIN) ||
    typeof a.PermitType !== 'string' ||
    !a.PermitType.trim()
  )
    throw invalid;
  // St. Joseph County describes this feed as permits issued. It gives
  // no completion, contractor, or separate project status evidence.
  const date = day(a.PermitDate);
  if (a.PermitDate > Date.now()) throw invalid;
  const site = siteAddress(a.Address, null);
  const types = {
    Construction: 'GeneralBuilding',
    Electric: 'Electrical',
    HVAC: 'MechanicalHVAC',
    Plumbing: 'Plumbing',
    Demolition: 'Demolition',
    Roofing: 'Roofing',
  };
  if (!Object.hasOwn(types, a.PermitType))
    return { skip: 'UNSUPPORTED_PERMIT_TYPE' };
  return {
    site,
    pin: a.PIN,
    job: {
      permit_number: number,
      permit_issue_date: date,
      improvement_type: types[a.PermitType],
      improvement_status: null,
      completion_date: null,
      contractor_type: null,
    },
    file: {
      name: 'St. Joseph County active permit ' + number,
      original_url: href(req),
      document_type: 'BuildingPermit',
    },
  };
}
async function write(ctx, { site, job, pin, file }, entity, link) {
  traceAddress(ctx, 'permit', 'Address', site);
  for (const [key, field] of [
    ['PermitNumber', 'permit_number'],
    ['PermitType', 'improvement_type'],
    ['PermitDate', 'permit_issue_date'],
  ])
    ctx.map('permit', ['features', 0, 'attributes', key], {
      entity: 'property_improvement',
      field,
    });
  ctx.map('permit', ['features', 0, 'attributes', 'PIN'], {
    entity: 'parcel',
    field: 'parcel_identifier',
  });
  const id = await entity('property_improvement', job);
  await link(
    'parcel_has_property_improvement',
    await entity('parcel', { parcel_identifier: pin }),
    id,
  );
  await link(
    'property_improvement_has_address',
    id,
    await entity('normalized_address', site),
  );
  await link('property_improvement_has_file', id, await entity('file', file));
}
