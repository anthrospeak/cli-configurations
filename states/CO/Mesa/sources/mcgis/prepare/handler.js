const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const valid = (id) => typeof id === 'string' && /^[1-9]\d{3}-\d{3}-\d{2}-\d{3}$/.test(id);
function address(raw) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9 .'/\-]+?)(?: #([A-Z0-9-]+))?, ([A-Z][A-Z '-]*), CO (8\d{4})(?:-(\d{4}))?$/.exec(
      raw,
    );
  if (
    !m ||
    /^9{5}/.test(m[1]) ||
    /^(?:[-0]+)$/.test(m[3]) ||
    /\b(?:UNKNOWN|UNK|UNNAMED|NO NAME|UNASSIGNED|UNADDRESSED|NONE|NO SITE|NO SITUS|NO STREET|ADDRESS|VACANT|MULTIPLE|VARIOUS|TBD|TBA|PENDING|REDACTED|WITHHELD|CONFIDENTIAL|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|UNAVAILABLE|NULL|N A|NA|N\/A|PO BOX|P O BOX|LOT|UNIT|APT|STE|SUITE|BLDG|X{2,})\b/.test(
      raw.replaceAll('.', ''),
    )
  )
    throw Error('Missing or ambiguous Mesa situs');
  const words = m[2].split(' '),
    direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const suffix =
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres Aly'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1));
  if (suffix) words.pop();
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null;
  if (
    !words.length ||
    words.some((w) => direction.test(w) || !/^([A-Z0-9][A-Z0-9'.-]*|\d+\/\d+)$/.test(w)) ||
    (!suffix && !/^HIGHWAY \d+( AND \d+)?$/.test(m[2]))
  )
    throw Error('Unsupported street format');
  return {
    street_number: m[1],
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix || null,
    street_post_directional_text: null,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: m[4],
    state_code: 'CO',
    postal_code: m[5],
    plus_four_postal_code: m[6] || null,
    county_name: 'Mesa',
    country_code: 'US',
  };
}

const layer =
  'https://mcgis.mesacounty.us/arcgis/rest/services/maps/ParcelOnly4Query/MapServer/0/query';
function select(data, id) {
  const a = data.features?.[0]?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.PARCEL_NUM !== id ||
    a.PARCELNUM !== id.replaceAll('-', '') ||
    !/^R\d{6,}$/.test(a.ACCOUNTNO)
  )
    throw Error('Expected one exact Mesa real property');
  const site = address(
    clean(a.LOCATION) +
      ', ' +
      clean(a.SITUS_CITY) +
      ', ' +
      clean(a.SITUS_STATE) +
      ' ' +
      clean(a.SITUS_ZIP),
  );
  for (const [k, v] of Object.entries({
    STRNUMBER: site.street_number,
    STRDIR: site.street_pre_directional_text,
    STRNAME: site.street_name,
    STRMODE: site.street_suffix_type,
    STRUNIT: site.unit_identifier,
  })) {
    if (clean(a[k]) !== clean(v).toUpperCase()) throw Error('Conflicting Mesa situs ' + k);
  }
  return { a, site };
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    !valid(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Only a Mesa parcel_id string is accepted');
  const id = input.parcel_id;
  const reply = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: {
      where: ["PARCEL_NUM='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  });
  if (reply.status !== 200) throw Error('Mesa parcel HTTP ' + reply.status);
  select(reply.json(), id);
  await tools.capture.save('parcel', reply);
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
