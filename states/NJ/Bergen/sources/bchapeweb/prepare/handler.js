function ensure(condition, message) {
  if (!condition) throw Error(message)
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parts(id) {
  ensure(
    typeof id === 'string' &&
      /^02(?:0[1-9]|[1-6]\d|70)_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Bergen PAMS PIN',
  )
  const [district, block, lot, qual = ''] = id.split('_')
  return { district, block, lot, qual }
}
function site(line, municipality) {
  let text = clean(line).toUpperCase().replace(/\./g, '')
  const unit = text.match(
    /\s+(?:#\s*|(?:APT|UNIT|SUITE|STE)\s+#?)([A-Z0-9-]+)$/,
  )
  if (unit) text = text.slice(0, unit.index)
  const match = text.match(/^([1-9]\d*[A-Z]?(?:-[1-9]\d*[A-Z]?)?)\s+(.+)$/)
  ensure(
    match &&
      !/\b(?:UNKNOWN|TBD|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
        text,
      ),
    'Missing or ambiguous property location',
  )
  const tokens = match[2].split(' ')
  const dirs = {
    NORTH: 'N',
    SOUTH: 'S',
    WEST: 'W',
    EAST: 'E',
    N: 'N',
    S: 'S',
    E: 'E',
    W: 'W',
    NW: 'NW',
    NE: 'NE',
    SE: 'SE',
    SW: 'SW',
  }
  const suffix = {
    ST: 'St',
    STREET: 'St',
    RD: 'Rd',
    ROAD: 'Rd',
    AVE: 'Ave',
    AV: 'Ave',
    AVENUE: 'Ave',
    LN: 'Ln',
    LANE: 'Ln',
    DR: 'Dr',
    DRIVE: 'Dr',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    PL: 'Pl',
    PLACE: 'Pl',
    MEWS: 'Mews',
    TER: 'Ter',
    TERRACE: 'Ter',
    CT: 'Ct',
    COURT: 'Ct',
    WAY: 'Way',
    HWY: 'Hwy',
    PKWY: 'Pkwy',
    PLAZA: 'Plz',
    PLZ: 'Plz',
    TRL: 'Trl',
    OVAL: 'Oval',
  }
  const post =
    tokens.length > 2 && dirs[tokens.at(-1)] ? dirs[tokens.pop()] : null
  const end =
    tokens.length > 1 && suffix[tokens.at(-1)] ? suffix[tokens.pop()] : null
  const pre = tokens.length > 1 && dirs[tokens[0]] ? dirs[tokens.shift()] : null
  const name = tokens.join(' ')
  ensure(
    /^[A-Z0-9' -]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/^(NA|N A|NOT AVAILABLE|NOT APPLICABLE|TBA|TEST|NO NAME)$/.test(name) &&
      !/^(?:UNKNOWN|NA|NONE|0+)$/.test(unit?.[1] || ''),
    'Invalid property address',
  )
  ensure(
    /^[A-Z][A-Z .'-]+$/.test(municipality) &&
      !/^(UNKNOWN|NONE|NA)$/.test(municipality),
    'Invalid district',
  )
  return {
    country_code: 'US',
    state_code: 'NJ',
    county_name: 'Bergen',
    municipality_name: municipality,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: match[1],
    street_name: name,
    street_suffix_type: end,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}

function date(y, m, d) {
  const value = y + '-' + m + '-' + d
  ensure(
    /^\d{4}-\d\d-\d\d$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value &&
      !['1900-01-01', '1970-01-01'].includes(value),
    'Invalid or sentinel deed date',
  )
  return value
}

// County of Bergen, Department of Planning and Engineering. Parcel Viewer, PARCELS layer.
const url =
  'https://bchapeweb.co.bergen.nj.us/arcgis/rest/services/parcelviewer_MIL1/MapServer/1/query'
const query = (id) => ({
  url,
  method: 'GET',
  multiValueQueryString: {
    where: ["PAMS_PIN='" + id + "'"],
    returnGeometry: ['false'],
    outFields: ['*'],
    f: ['json'],
  },
})
function parcel(data, id) {
  const { district, block, lot, qual } = parts(id)
  ensure(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected one Bergen feature',
  )
  const a = data.features[0].attributes
  ensure(
    a.PAMS_PIN === id &&
      a.PAMS_PIN_1 === id &&
      a.MUN === district &&
      (!clean(a.CCDD) || clean(a.CCDD) === district) &&
      a.BLOCK === block &&
      a.BLOCK_1 === block &&
      a.LOT === lot &&
      a.LOT_1 === lot &&
      clean(a.QCODE) === qual &&
      clean(a.QUAL) === qual,
    'Conflicting parcel identifiers',
  )
  const town = clean(a.TOWN).toUpperCase()
  ensure(
    !clean(a.TOWN_1) || clean(a.TOWN_1).toUpperCase() === town,
    'Conflicting municipalities',
  )
  const address = site(a.STREET, town)
  ensure(
    clean(a.STNUM) && clean(a.STNAME) && !clean(a.STNOTE),
    'Incomplete street fields',
  )
  const detail = site(
    [a.STNUM, a.STDIR, a.STNAME].filter(clean).join(' '),
    town,
  )
  const apt = clean(a.APT)
    .toUpperCase()
    .replace(/^(?:(?:APT|UNIT|STE|SUITE)\s+)?#?/, '')
  if (apt) {
    ensure(
      /^[A-Z0-9-]+$/.test(apt) && !/^(0+|UNKNOWN|NA|NONE|TBD)$/.test(apt),
      'Invalid APT',
    )
    for (const s of [address, detail]) {
      ensure(
        !s.unit_identifier || s.unit_identifier === apt,
        'Conflicting apartment numbers',
      )
      s.unit_identifier = apt
    }
  }
  ensure(
    JSON.stringify(address) === JSON.stringify(detail),
    'STREET and component address disagree',
  )
  const acreage = clean(a.ACRES).match(/^(\d+(?:\.\d+)?)\s*AC$/i)
  const acres = acreage ? Number(acreage[1]) : null
  let sale = null
  if (a.SALE_DATE || a.SALE_VAL) {
    const match = clean(a.SALE_DATE).match(
      /^(\d\d?)\/(\d\d?)\/((?:18|19|20)\d\d)$/,
    )
    ensure(
      match &&
        (a.SALE_VAL == null ||
          (Number.isSafeInteger(a.SALE_VAL) && a.SALE_VAL >= 0)),
      'Invalid reported sale',
    )
    sale = {
      ownership_transfer_date: date(
        match[3],
        match[1].padStart(2, '0'),
        match[2].padStart(2, '0'),
      ),
    }
    if (
      a.SALE_VAL > 1 &&
      !clean(a.ADDL_LOTS) &&
      !clean(a.ADDL_LOTS2) &&
      !clean(a.NOTES)
    )
      sale.purchase_price_amount = a.SALE_VAL
  }
  return { address, a, acres, sale }
}

async function acquireParcel({ input, params, tools }) {
  ensure(
    input &&
      !Array.isArray(input) &&
      Object.keys(input).join() === 'parcel_id' &&
      !Object.keys(params || {}).length,
    'Only parcel_id is accepted',
  )
  const id = input.parcel_id
  parts(id)
  async function get(name, request) {
    const r = await tools.http.request(request)
    ensure(r.status === 200, name + ' HTTP ' + r.status)
    await tools.capture.save(name, r)
    return r
  }

  const { sale } = parcel((await get('parcel', query(id))).json(), id)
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
