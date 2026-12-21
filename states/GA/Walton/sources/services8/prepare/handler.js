const url =
  'https://services8.arcgis.com/LtjAOW49t0cQdmjH/arcgis/rest/services/Walton_Parcels/FeatureServer/157/query';
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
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
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'GA') {
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    invalid.test([name, unit, city].join(' ')) ||
    /\b(?:P O BOX|PO BOX|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:GA |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw Error('Missing, conflicting or unsupported address');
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
    route_number: null,
  };
}

const valid = (id) => /^[A-Z][A-Z0-9]{7,10}$/.test(id);
const query = (id) => ({
  where: ["Parcel_No='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
function record(data, id) {
  const row = data.features?.[0],
    a = row?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.Parcel_No !== id ||
    a.qPub_Link !==
      'https://qpublic.schneidercorp.com/Application.aspx?App=waltonCountyGA&Layer=Parcels&PageType=Report&KeyValue=' +
        id ||
    (a.no_release != null && a.no_release !== 0)
  )
    throw Error('Expected one public Walton parcel with matching report key');
  return a;
}
function site(a) {
  // City, state and owner ZIP are mailing fields. Only the parcel's own ZIP is eligible.
  const zip = clean(a.zip),
    unit = clean(a.unit),
    kind = clean(a.unittype);
  if (
    !Number.isInteger(a.house_no) ||
    a.house_no <= 0 ||
    clean(a.extension) ||
    (kind && (!unit || !/^(?:UNIT|APT|STE|SUITE|#)$/.test(kind))) ||
    (zip && !/^3\d{4}(-\d{4})?$/.test(zip))
  )
    throw Error('Invalid situs components');
  return {
    ...address(
      String(a.house_no),
      clean(a.stdirect),
      clean(a.street_nam),
      clean(a.sttype),
      clean(a.quad),
      unit,
      null,
      zip,
    ),
    county_name: 'Walton',
  };
}

// WinGAP REALPROP in the CAMA Data Dictionary defines HISTYR1..3 as
// current roll year minus 2, 3 and 4. DATENOW is an edit timestamp.
function annual(a) {
  const prefix = a.Parcel_No.slice(0, 5);
  const map = clean(a.Map);
  const compact = prefix.replace(/^([A-Z]{2})0(\d[A-Z0-9])$/, '$1$2');
  if (
    !map ||
    (map !== prefix && map !== compact) ||
    clean(a.Block) ||
    !/^\d{1,3}$/.test(clean(a.Parcel)) ||
    a.CAMA_Match !== 'YES' ||
    a.no_release !== 0 ||
    a.acctstatus !== -1 ||
    clean(a.Par_Label) !== clean(a.Parcel) + clean(a.SubParcel) ||
    a.Parcel_No !==
      prefix +
        clean(a.Parcel).padStart(3, '0') +
        (clean(a.SubParcel) ? clean(a.SubParcel).padEnd(3, '0') : '')
  )
    throw Error('Unmatched, restricted or conflicting CAMA record');
  const years = [];
  for (let i = 1; i <= 3; i++) {
    const y = a['histyr' + i],
      v = a['histval' + i];
    if (!Number.isInteger(y) || y < 1900 || y > 2100 || y !== a.histyr1 + 1 - i)
      throw Error('Inconsistent valuation year series');
    years.push([y, v]);
  }
  years.unshift([a.histyr1 + 2, a.curr_val], [a.histyr1 + 1, a.prev_val]);
  return years.map(([tax_year, v], i) => {
    if (!Number.isSafeInteger(v) || v <= 0) throw Error('Missing or invalid annual valuation');
    const tax = {
      tax_year,
      property_market_value_amount: v,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    };
    if (i === 0) {
      const parts = [a.a_value, a.p_value, a.fmvres, a.fmvcom, a.fmvacc];
      if (
        !parts.every((x) => Number.isSafeInteger(x) && x >= 0) ||
        parts.reduce((s, x) => s + x, 0) !== v
      )
        throw Error('Current land and improvements do not reconcile');
      tax.property_land_amount = a.a_value + a.p_value;
      // The schema includes improvements, including accessories.
      tax.property_building_amount = a.fmvres + a.fmvcom + a.fmvacc;
    }
    return tax;
  });
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    typeof id !== 'string' ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length ||
    !valid(id)
  )
    throw Error('Expected only a Walton parcel_id string');

  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(id) });
  if (response.status !== 200) throw Error('Walton GIS HTTP ' + response.status);
  const a = record(response.json(), id);
  site(a);
  annual(a);
  await tools.capture.save('parcel', response);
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
