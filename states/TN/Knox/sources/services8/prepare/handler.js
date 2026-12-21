// Issued permits compiled from Knoxville, Knox County and Farragut.
const url =
  'https://services8.arcgis.com/Ty9G85JMF2cDHlRt/arcgis/rest/services/BuildingPermits/FeatureServer/0/query'
const oid = 'OBJECTID'
const number = 'PERMITNUMBER'
const issuer = 'PERMITSOURCE'
const subdivision = 'SUBDIVISION'
const units = 'NUMBERUNITS'
const validPin = (pin) =>
  typeof pin === 'string' && /^(?!000)\d{3}(?:[A-Z]{2}| {2})?\d{3}(?:\d{2}[A-Z]?)?$/.test(pin)
const date = (value) => {
  if (
    !Number.isSafeInteger(value) ||
    value < Date.UTC(1900, 0, 1) ||
    value >= Date.UTC(2100, 0, 1) ||
    value % 86400000
  )
    throw Error('Expected UTC calendar date')
  return new Date(value).toISOString().slice(0, 10)
}
function identity(a) {
  if (
    !Number.isSafeInteger(a[oid]) ||
    a[oid] < 1 ||
    typeof a[number] !== 'string' ||
    !/^[A-Z0-9][A-Z0-9-]{3,39}$/.test(a[number]) ||
    !validPin(a.PARCELID)
  )
    throw Error('Invalid permit identifiers')
  date(a.DATEISSUED)
  return {
    [oid]: String(a[oid]),
    [number]: a[number],
    PARCELID: a.PARCELID,
    DATEISSUED: a.DATEISSUED,
  }
}
function validate(a) {
  const row = identity(a)
  if (
    !['City of Knoxville', 'Knox County', 'Town of Farragut'].includes(a[issuer]) ||
    a.DROP_ ||
    a.DELETEME ||
    typeof a.ADDRESS !== 'string' ||
    !clean(a.PERMITTYPE) ||
    !clean(a.CLASSWORK)
  )
    throw Error('Unverified permit or jurisdiction')
  const site = siteOf({ street: a.ADDRESS })
  return { row, site }
}
const query = (row) => ({
  where: [
    oid +
      '=' +
      row[oid] +
      ' AND ' +
      number +
      "='" +
      row[number] +
      "' AND PARCELID='" +
      row.PARCELID +
      "' AND DATEISSUED=DATE '" +
      date(row.DATEISSUED) +
      "'",
  ],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function select(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    data.objectIdFieldName !== oid
  )
    throw Error('Expected one complete permit')
  const { attributes: a, geometry } = data.features[0]
  if (
    data.spatialReference?.wkid !== 4326 ||
    !(geometry?.x > -84.36 && geometry.x < -83.63 && geometry.y > 35.78 && geometry.y < 36.22)
  )
    throw Error('Permit point outside Knox area')
  return { ...validate(a), a }
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pike Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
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
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state = 'TN') {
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
    (type && suffix(name.split(' ').at(-1)) === suffix(type)) ||
    (!type && !/^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) \d+(?:-?[A-Z])?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw Error('Missing, conflicting or unsupported address')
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
    route_number: /^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) (\d+(?:-?[A-Z])?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit) throw Error('Conflicting site units')
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw Error('Ambiguous site unit')
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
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
    county_name: 'Knox',
  }
}

async function request(tools, multiValueQueryString) {
  const r = await tools.http.request({ method: 'GET', url, multiValueQueryString })
  if (r.status !== 200) throw Error('Permit service HTTP ' + r.status)
  return r
}
function day(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(value) ||
    date(Date.parse(value)) !== value
  )
    throw Error('Invalid issue date')
  return Date.parse(value)
}
export async function list({ from, to, params, tools, ...extra }) {
  if (Object.keys(params ?? {}).length || Object.keys(extra).length || day(from) > day(to))
    throw Error('Only inclusive issue dates are accepted')
  const end = date(day(to) + 86400000)
  const where = "DATEISSUED >= DATE '" + from + "' AND DATEISSUED < DATE '" + end + "'"
  const rows = []
  let total = 0,
    last = 0
  while (true) {
    const r = await request(tools, {
      where: [where],
      outFields: [
        [
          oid,
          number,
          issuer,
          'PARCELID',
          'ADDRESS',
          'DATEISSUED',
          'DROP_',
          'DELETEME',
          'PERMITTYPE',
          'CLASSWORK',
        ].join(','),
      ],
      returnGeometry: ['false'],
      orderByFields: [oid + ' ASC'],
      resultOffset: [String(total)],
      resultRecordCount: ['1000'],
      f: ['json'],
    })
    const data = r.json()
    if (data.error || !Array.isArray(data.features) || data.objectIdFieldName !== oid)
      throw Error('Invalid issue list')
    for (const { attributes: a } of data.features) {
      if (
        !Number.isSafeInteger(a[oid]) ||
        a[oid] <= last ||
        date(a.DATEISSUED) < from ||
        date(a.DATEISSUED) > to
      )
        throw Error('Unexpected issue date or unstable ordering')
      last = a[oid]
      total++
      // Exclude deleted rows and records without a supported single parcel and situs.
      try {
        rows.push(validate(a).row)
      } catch {
        continue
      }
    }
    if (!data.exceededTransferLimit) break
    if (!data.features.length) throw Error('Incomplete permit page')
  }
  return {
    rows,
    listed_count: rows.length,
    portal_total: total,
    gaps: total === rows.length ? [] : [total - rows.length + ' unsupported or flagged rows'],
  }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    typeof input?.[oid] !== 'string' ||
    !/^[1-9]\d*$/.test(input[oid]) ||
    Object.keys(input).length !== 4
  )
    throw Error('Expected an unchanged permit list row')
  const row = identity({ ...input, [oid]: Number(input[oid]) })
  const r = await request(tools, query(row))
  if (JSON.stringify(select(r.json()).row) !== JSON.stringify(row))
    throw Error('Permit differs from list')
  await tools.capture.save('permit', r)
}
