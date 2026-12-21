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

// The Community "My Property" search labels REALKEY as Property ID.
const endpoint = 'https://community.spatialest.com/ga/cherokee/data/ajaxcalls/db/getData.php';
const form = (id) => 'qtype=assessment_info&field=prc_search%3Aid&value=' + id;
function record(rows, id) {
  if (!Array.isArray(rows) || rows.length !== 1) throw Error('Expected a single Cherokee assessment');
  const d = rows[0];
  if (
    d.REALKEY !== id ||
    d.property_i !== id ||
    typeof d.PARCEL_NO !== 'string' ||
    !/^\d{2}[A-Z]\d{2}[A-Z]?\d{3}[A-Z]?$/.test(d.PARCEL_NO)
  )
    throw Error('Conflicting property ID or missing tax parcel number');
  if (
    !Array.isArray(d.imprv) ||
    !Array.isArray(d.saleshistory) ||
    d.imprv.some((b) => b.REALKEY !== id) ||
    d.saleshistory.some((s) => s.id !== id)
  )
    throw Error('Wrong building or transfer record');
  return { d, address: situs(d.FullAddress) };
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
  const res = await tools.http.request({
    url: endpoint,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form(id),
  });
  if (res.status !== 200) throw Error('Community assessment HTTP ' + res.status);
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
