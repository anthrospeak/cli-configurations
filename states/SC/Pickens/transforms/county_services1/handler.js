const url =
  'https://services1.arcgis.com/59960rq18IxUcAVI/arcgis/rest/services/ArcReaderData/FeatureServer/2/query';
const validId = (id) =>
  typeof id === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}-\d{4}$/.test(id);
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw invalidSourceRecord;
  const f = data.features[0],
    p = f.attributes;
  if (
    p.PIN !== id ||
    p.STATUS !== 'A' ||
    !/^0*$/.test(String(p.PINEXT ?? '').trim())
  )
    throw invalidSourceRecord;
  return f;
}
function supportedPlace(city, zip) {
  const places = {
    CENTRAL: ['29630'],
    CLEMSON: ['29631', '29634'],
    CLEVELAND: ['29635'],
    EASLEY: ['29640', '29642'],
    GREENVILLE: ['29611'],
    LIBERTY: ['29657'],
    MARIETTA: ['29661'],
    NORRIS: ['29667'],
    PENDLETON: ['29670'],
    PICKENS: ['29671'],
    POWDERSVILLE: ['29642'],
    'SIX MILE': ['29682'],
    SUNSET: ['29685'],
  };
  return Object.hasOwn(places, city) && places[city].includes(zip);
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:INVALID|MASKED|CONFIDENTIAL|NOT DISCLOSED|NOT ASSIGNED|UNDISCLOSED|WITHHELD|NO LOCATION|REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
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
    county_name: 'Pickens',
  };
}

function situs(p) {
  const city = clean(p.LOCCITY),
    code = String(p.LOCZIP ?? '').trim();
  if (
    typeof p.LOCADD !== 'string' ||
    !/^296\d{2}(?:\d{4})?$/.test(code) ||
    !supportedPlace(city, code.slice(0, 5))
  )
    throw Error('Missing or inconsistent location city or ZIP');
  const zip = code
    .replace(/^(\d{5})0000$/, '$1')
    .replace(/^(\d{5})(\d{4})$/, '$1-$2');
  return siteOf({ street: p.LOCADD, city, zip, state: 'SC' });
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures;
  const req = captures[0]?.request;
  const where = req?.multiValueQueryString?.where;
  const id = /^PIN='([^']+)'$/.exec(where?.[0])?.[1];
  if (
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    where?.length !== 1 ||
    captures[0].path !== 'captures/parcel.json' ||
    captures[0].type !== 'json' ||
    Object.keys(req).sort().join() !== 'method,multiValueQueryString,url' ||
    Object.keys(req.multiValueQueryString).length !== 6 ||
    !Object.entries({
      outFields: '*',
      returnGeometry: 'true',
      returnCentroid: 'true',
      outSR: '4326',
      f: 'json',
    }).every(
      ([key, v]) =>
        JSON.stringify(req.multiValueQueryString[key]) === JSON.stringify([v]),
    ) ||
    input.captures.sourceUrl !==
      url +
        '?where=PIN%3D%27' +
        id +
        '%27&outFields=*&returnGeometry=true&returnCentroid=true&outSR=4326&f=json' ||
    !validId(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (k) => k != null && k !== id,
    )
  )
    throw invalidSourceRecord;
  const {
    attributes: p,
    geometry,
    centroid,
  } = parcel(JSON.parse(await readCapture('parcel')), id);

  const address = situs(p);
  let seq = 0;
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + ++seq, type, from, to });
  await writeJson('source_http_request', req);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  );
  async function emit(type, value, key = type) {
    await writeJson(key, value);
    await link(type + '_has_source_http_request', key, 'source_http_request');
  }
  await emit('normalized_address', address);
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };

  if (Number.isInteger(p.BLDGS) && p.BLDGS > 0)
    property.build_status = 'Improved';
  for (const [key, value] of [
    ['subdivision', p.SubDivisio],
    ['zoning', p.ZONINGCODE],
  ]) {
    if (clean(value) && !invalid.test(clean(value)))
      property[key] = clean(value);
  }
  await emit('property', property);
  await link('property_has_address', 'property', 'normalized_address');
  if (
    centroid &&
    !(
      centroid.x > -83.1 &&
      centroid.x < -82.4 &&
      centroid.y > 34.6 &&
      centroid.y < 35.2
    )
  )
    throw Error('Invalid parcel centroid');
  await emit('location', {
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
    latitude: centroid?.y ?? null,
    longitude: centroid?.x ?? null,
  });
  await link('property_has_location', 'property', 'location');
  await emit('file', {
    name: 'Pickens County GIS parcel ' + id,
    original_url:
      url +
      '?where=PIN%3D%27' +
      id +
      '%27&outFields=%2A&returnGeometry=true&returnCentroid=true&outSR=4326&f=json',
  });
  await link('property_has_file', 'property', 'file');
  await emit('parcel', { parcel_identifier: id });
  await link('property_has_parcel', 'property', 'parcel');
  const rings = geometry?.rings;
  if (rings?.length === 1) {
    const ring = rings[0];
    if (
      ring.length < 4 ||
      ring.some(
        ([x, y]) => !(x > -83.1 && x < -82.4 && y > 34.6 && y < 35.2),
      ) ||
      ring[0][0] !== ring.at(-1)[0] ||
      ring[0][1] !== ring.at(-1)[1]
    )
      throw invalidSourceRecord;
    await emit('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    });
    await link('parcel_has_geometry', 'parcel', 'geometry');
  }
  // Recorded acreage and computed map area are distinct. Prefer the reported lot size.
  const acres = p.ACRES > 0 ? p.ACRES : p.CalcAcres;
  if (Number.isFinite(acres) && acres > 0) {
    await emit('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type:
        acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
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
  const seen = new Map();
  for (const role of ['NAME1', 'NAME2']) {
    const raw = clean(p[role])
      .replace(/,$/, '')
      .replace(/ ET ?AL$/, '');
    if (
      !raw ||
      /\b(?:TRUST|TRUSTEE|HEIRS|UNKNOWN|ESTATE|C\/O|NONE|UNASSIGNED|VACANT)\b/.test(
        raw,
      )
    )
      continue;
    const company = /\b(?:LLC|INC|LP|CORP|LTD|COMPANY)$/.test(raw);
    const type = company ? 'company' : 'person';
    const name = raw;
    const person =
      /^([A-Z][A-Z'-]+) ([A-Z][A-Z'-]+)(?: ([A-Z]+?))?(?: (JR|SR|II|III|IV))?$/.exec(
        name,
      );
    if (
      !company &&
      (!person ||
        /\b(?:BANK|INC|ENTERPRISES|ASSOCIATION|LLC|CHURCH|AGENCY|COMPANY|COUNTY|STATE|CITY|BUILDERS|PROPERTIES|HOLDINGS|INVESTMENTS|REALTY|CO|FAMILY|AND)\b/.test(
          name,
        ))
    )
      continue;
    const title = (v) =>
      v?.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase()) ||
      null;
    const suffixes = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' };
    if (!seen.has(name)) {
      const key = type + '_' + (seen.size + 1);
      await emit(
        type,
        company
          ? { name, sunbiz_document_number: null }
          : {
              first_name: title(person[2]),
              last_name: title(person[1]),
              middle_name: suffixes[person[3]] ? null : title(person[3]),
              suffix_name: suffixes[person[4] || person[3]] || null,
              prefix_name: null,
              birth_date: null,
              us_citizenship_status: null,
              veteran_status: null,
            },
        key,
      );
      seen.set(name, key);
    } else continue;
    const key = seen.get(name);
    await link(type + '_has_property', key, 'property');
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
