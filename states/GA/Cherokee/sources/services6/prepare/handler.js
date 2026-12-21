function situs(street, city = null, zip = null) {
  if (
    typeof street !== 'string' ||
    /\b(?:UNKNOWN|UNASSIGNED|UNADDRESSED|UNAVAILABLE|TBD|VACANT|NONE|NULL|N A|NO ADDRESS|NOT ASSIGNED|UNNAMED|UNDETERMINED|MULTIPLE|VARIOUS|UNK)\b/i.test(
      street,
    )
  )
    throw Error('Missing or placeholder situs');
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9-]+))?$/.exec(
    street.toUpperCase().trim().replace(/\s+/g, ' '),
  );
  if (!m || !/[A-Z]/.test(m[2]) || /\b(?:APT|UNIT|SUITE|STE|PO BOX|BOX|LOT)\b| \d+$/.test(m[2]))
    throw Error('Ambiguous site or unit');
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

// City of Canton GIS, Property Value with Percentage Change (CC BY-NC-ND 4.0).
// Review the item license and county GIS terms before redistribution.
const endpoint =
  'https://services6.arcgis.com/dpaY3zboICQILFY5/arcgis/rest/services/Property_Value_TY2024/FeatureServer/0/query';
function record(j, id) {
  if (j.error || j.exceededTransferLimit || j.features?.length !== 1)
    throw Error('Expected one Canton property');
  const t = j.features[0].attributes;
  const parcel_identifier = t.TINNoSpace;
  if (
    String(t.PropertyReal_ID) !== id ||
    t.Real_ID_Link?.split('/').at(-1) !== id ||
    typeof parcel_identifier !== 'string' ||
    !/^\d{2}[A-Z]\d{2}[A-Z]?\d{3}[A-Z]?$/.test(parcel_identifier) ||
    t.Tax_Link?.split('map_code=').at(-1)?.replaceAll(' ', '') !== parcel_identifier ||
    [t.TIN, t.parcel_no].some((n) => n?.replaceAll(' ', '') !== parcel_identifier) ||
    !/^\d\d-\d{4}-\d{4}$/.test(t.PIN) ||
    t.PIN !== t.PARCEL_NO2 ||
    t.PIN !== [t.LandDistrict, t.LandLot, t.UniqueID].join('-')
  )
    throw Error('Conflicting Canton identifiers');
  if (typeof t.Property_City !== 'string' || !t.Property_Zip)
    throw Error('Missing property city or ZIP');
  const address = situs(t.Property_Address, t.Property_City.trim(), String(t.Property_Zip));
  return { t, parcel_identifier, address };
}

function selector(input, params) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^[1-9]\d{0,8}$/.test(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only parcel_id as a Cherokee Property ID string');
  return input.parcel_id;
}

async function acquireParcel({ input, tools, params }) {
  const id = selector(input, params);
  const res = await tools.http.get(
    endpoint + '?f=json&outFields=*&returnGeometry=false&where=PropertyReal_ID%3D' + id,
  );
  if (res.status !== 200) throw Error('Canton HTTP ' + res.status);
  record(res.json(), id);
  await tools.capture.save('property', res);
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
