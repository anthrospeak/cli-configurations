const base = 'https://services.arcgis.com/ewjSqmSyHJnkfBLL/ArcGIS/rest/services/';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
function addressOf(situs, city) {
  const suffixes =
    'Blvd Pike Vw Cv Hwy Est Ave Rdg Cir Trl Way Aly Pkwy Cmn Dr Pt Hts Rd Ter Bnd Cres St Ln Park Gdns Gln Pl Path Vis Run Xing Pass Mnr Sq Ct Loop Grv'.split(
      ' ',
    );

  const placeholder =
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|PENDING|UNNAMED|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|NO LOCATION|UNINCORPORATED|N A|NA|UNIT|APT|SUITE|STE|LOT|SPACE|BOX)\b/;
  const parts = clean(situs).split(' ');
  const number = parts.shift();
  const dir = /^(?:N|E|W|S|NE|NW|SE|SW)$/.test(parts[0]) ? parts.shift() : null;
  const suffixFor = (code) => suffixes.find((s) => s.toUpperCase() === code);
  const town = clean(city);

  const suffix = suffixFor(parts.pop());
  const name = parts.join(' ');
  if (
    !/^[1-9]\d*$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9' -]*$/.test(name) ||
    !/^[A-Z][A-Z' -]+$/.test(town) ||
    placeholder.test(name) ||
    placeholder.test(town) ||
    /^(?:N|E|W|S|NE|NW|SE|SW)\b/.test(town)
  )
    throw Error('Missing or ambiguous property situs');
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Weld',
    city_name: town,
    street_number: number,
    street_pre_directional_text: dir || null,
    street_name: name,
    street_suffix_type: suffix,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    postal_code: null,
    plus_four_postal_code: null,
  };
}
async function acquireParcel({ input, tools }) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    typeof input.parcel_id !== 'string' ||
    !/^(?!0{12})\d{12}$/.test(input.parcel_id)
  )
    throw Error('Expected only parcel_id as a twelve-digit Weld parcel string');
  const id = input.parcel_id;
  async function layer(name, path, key, value = id) {
    const reply = await tools.http.request({
      url: base + path + '/query',
      method: 'GET',
      multiValueQueryString: {
        where: [key + "='" + value + "'"],
        outFields: ['*'],
        returnGeometry: [name === 'sales' ? 'true' : 'false'],
        outSR: ['4326'],
        f: ['json'],
      },
    });
    if (reply.status !== 200) throw Error(name + ' HTTP ' + reply.status);
    const data = reply.json();
    if (
      data.error ||
      data.exceededTransferLimit ||
      !data.features?.length ||
      data.features.some((f) => f.attributes[key] !== value)
    )
      throw Error('Incomplete or mismatched ' + name);
    await tools.capture.save(name, reply);
    return data.features.map((f) => f.attributes);
  }

  const points = await layer('sales', 'Sales_Point_open_data/FeatureServer/1', 'PARCELNO');
  const { ACCOUNTNO, PROPERTYADDRESS, PROPERTYCITY } = points[0];
  addressOf(PROPERTYADDRESS, clean(PROPERTYCITY));
  if (
    !/^R\d+$/.test(ACCOUNTNO) ||
    points.some(
      (r) =>
        r.ACCOUNTNO !== ACCOUNTNO ||
        clean(r.PROPERTYADDRESS) !== clean(PROPERTYADDRESS) ||
        clean(r.PROPERTYCITY) !== clean(PROPERTYCITY),
    )
  )
    throw Error('Ambiguous sales account or property address');
  // The Weld assessor sales table is indexed by the account printed on the sale points.
  await layer('ledger', 'Sales2/FeatureServer/18', 'accountno', ACCOUNTNO);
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
