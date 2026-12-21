// City of Norman GIS, Cleveland County Ownership October 2023, ArcGIS item 43d7c30dee0e4ebe86979309b2a06e34.
const url =
  'https://services.arcgis.com/rt1leD4Hj3sLGHNL/arcgis/rest/services/Cleveland_County_Ownership_October_2023/FeatureServer/28/query';
const valid = (id) => typeof id === 'string' && /^R(?!0000000)\d{7}$/.test(id);
const query = (id) => ({
  where: ["ACCOUNT='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
function select(data, id) {
  const a = data?.features?.[0]?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.ACCOUNT !== id ||
    !Number.isSafeInteger(a.OBJECTID) ||
    clean(a.ACCOUNT_DELETED_DATE)
  )
    throw invalidSourceRecord;
  const site = address(a.LOCATIONADDRESS, a.LOCATIONCITY, a.LOCATIONZIP, a.UNIT);
  if (
    site.street_number !== clean(a.HOUSE_NUM) ||
    site.street_name !== clean(a.STREET_NAME) ||
    clean(site.street_pre_directional_text) !== clean(a.DIRECTION) ||
    clean(site.street_suffix_type) !== clean(a.STREET_SUFFIX)
  )
    throw invalidSourceRecord;
  return { a, site };
}
function sold(value) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(value);
  if (!m) throw Error('Missing last sale date');
  const date = m[3] + '-' + m[1] + '-' + m[2];
  if (date < '1900-01-02' || date > '2023-10-31' || new Date(date).toISOString().slice(0, 10) !== date)
    throw invalidSourceRecord;
  return date;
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
    { request, name } = captures[0];
  const data = JSON.parse(await readCapture('parcel')),
    id = data.features?.[0]?.attributes?.ACCOUNT;
  const { a, site } = select(data, id),
    q = request.multiValueQueryString,
    expected = query(id);
  if (
    captures.length !== 1 ||
    name !== 'parcel' ||
    request.url !== url ||
    request.method !== 'GET' ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k])) ||
    input.captures.sourceUrl !==
      url + '?where=ACCOUNT%3D%27' + id + '%27&outFields=*&returnGeometry=true&outSR=4326&f=json'
  )
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  await writeJson('source_http_request', request);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  );
  async function emit(type, body, key = type) {
    await writeJson(key, body);
    await link(type + '_has_source_http_request', key, 'source_http_request');
    return key;
  }
  const legal = a.LEGALDESCRIPTION?.trim() || null;
  const vacant = clean(a.VACANT_LAND) === '-1',
    built = Number(a.BUILDINGS) > 0;
  if (built && vacant) throw Error('Conflicting building and vacancy flags');
  const usage = ['Residential', 'Commercial', 'Agricultural', 'Industrial'].includes(a.ACCOUNT_TYPE)
    ? a.ACCOUNT_TYPE
    : undefined;
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
    property_usage_type: usage,
    build_status: built ? 'Improved' : vacant ? 'VacantLand' : undefined,
    subdivision: a.SUBDIVISION_DESCRIPTION?.trim() || undefined,
  });
  await link('property_has_address', 'property', await emit('normalized_address', site));
  await link(
    'property_has_file',
    'property',
    await emit('file', {
      name: 'Cleveland County Ownership October 2023 ' + id,
      original_url: input.captures.sourceUrl.replace('*', '%2A'),
    }),
  );
  const plss = /^(\d{1,2})[- ]+(\d{1,2}[NS]?)[- ]+(\d{1,2}[WE])\b/.exec(legal || '');
  const plat = /\b(?:LT|LOT)\s+(\w+)\s+(?:BLK|BLOCK)\s+(\w+)\b/.exec(legal || '');
  const blocks = [...(legal || '').matchAll(/\b(?:BLK|BLOCK)\s+([A-Z0-9]+)\b(?![-,&]|\s+AND\b)/g)];
  const location = {
    section: plss?.[1] || null,
    township: plss?.[2] || null,
    range: plss?.[3] || null,
    lot: plat?.[1] || null,
    block: blocks.length === 1 ? blocks[0][1] : null,
  };
  if (a.Point_X != null || a.Point_Y != null) {
    if (
      !Number.isFinite(a.Point_X) ||
      !Number.isFinite(a.Point_Y) ||
      a.Point_X <= -98 ||
      a.Point_X >= -96.9 ||
      a.Point_Y <= 34.8 ||
      a.Point_Y >= 35.6
    )
      throw Error('Invalid parcel point');
    location.longitude = a.Point_X;
    location.latitude = a.Point_Y;
  }
  if (Object.values(location).some(Boolean))
    await link('property_has_location', 'property', await emit('location', location));
  if (clean(a.LAST_SALE_DATE))
    await link(
      'property_has_sales_history',
      'property',
      await emit('sales_history', { ownership_transfer_date: sold(a.LAST_SALE_DATE) }),
    );
  await link('property_has_parcel', 'property', await emit('parcel', { parcel_identifier: id }));
  const rings = data.features[0].geometry?.rings;
  if (
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !rings?.length
  )
    throw invalidSourceRecord;
  // A single polygon entity cannot encode interior holes or disjoint rings.
  if (rings.length === 1) {
    const ring = rings[0];
    if (ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)))
      throw invalidSourceRecord;
    const polygon = ring.map(([longitude, latitude]) => {
      if (
        !Number.isFinite(longitude) ||
        !Number.isFinite(latitude) ||
        longitude <= -98 ||
        longitude >= -96.9 ||
        latitude <= 34.8 ||
        latitude >= 35.6
      )
        throw invalidSourceRecord;
      return { longitude, latitude };
    });
    await link('parcel_has_geometry', 'parcel', await emit('geometry', { polygon }));
  }
  const acres = a.LAND_TOTAL_ACRES,
    area = Number(a.LAND_TOTAL_SQ_FOOT);
  if (acres > 0 || area > 0) {
    if (
      !Number.isFinite(acres) ||
      acres < 0 ||
      !Number.isInteger(area) ||
      area < 0 ||
      (acres > 0 && area > 0 && Math.abs(acres * 43560 - area) > 220)
    )
      throw invalidSourceRecord;
    await link(
      'property_has_lot',
      'property',
      await emit('lot', {
        lot_size_acre: acres || null,
        lot_area_sqft: area || null,
        lot_type:
          (area || acres * 43560) > 10890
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
      }),
    );
  }
  const owners = [...new Set([a.OWNER1, a.OWNER2, a.OWNER3].map(clean).filter(Boolean))];
  for (const [i, n] of owners.entries()) {
    if (placeholder.test(n) || /\b(?:TRUST|TRUSTEE|TRT|TRTEES|TR|ESTATE|ET AL|C\/O|ET UX)\b/.test(n))
      continue;
    let type, person;
    if (
      (/\b(?:LLC|INC|CORP|LP|LLP|LTD)\.?$/.test(n) || /^ASSOCIATES IN [A-Z ]+$/.test(n)) &&
      !/[;/]|\b(?:LLC|INC|CORP|LP|LLP|LTD)\b.* (?:&|AND) /.test(n)
    ) {
      type = 'company';
      person = { name: n, sunbiz_document_number: null };
    } else {
      const match = /^([A-Z'-]+), *([A-Z'-]+)(?: ([A-Z'-]+(?: [A-Z'-]+)?))?$/.exec(n);
      if (!match || /\b(?:AND|OR|JR|SR|II|III|IV|LLC|INC|LTD|CORP)\b/.test(n)) continue;
      const title = (s) => (s ? s.toLowerCase().replace(/\b[a-z]/g, (v) => v.toUpperCase()) : null);
      type = 'person';
      person = {
        first_name: title(match[2]),
        middle_name: title(match[3]),
        last_name: title(match[1]),
        suffix_name: null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      };
    }
    const key = await emit(type, person, type + '_' + i);
    await link(type + '_has_property', key, 'property');
    if (
      !i &&
      owners.length === 1 &&
      !clean(a.BILLING_ADDRESS2) &&
      !clean(a.BILLING_ADDRESS3) &&
      clean(a.BILLING_STATE) &&
      clean(a.BILLING_CITY) &&
      clean(a.BILLING_ZIPCODE)
    ) {
      let mail;
      try {
        mail = address(
          a.BILLING_ADDRESS1,
          a.BILLING_CITY,
          a.BILLING_ZIPCODE,
          '',
          clean(a.BILLING_STATE),
          false,
        );
      } catch {
        /* A conflicting or non-street mailing line stays in the capture. */
      }
      if (mail)
        await link(
          type + '_has_mailing_address',
          key,
          await emit('normalized_address', mail, 'normalized_address_mail'),
        );
    }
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
