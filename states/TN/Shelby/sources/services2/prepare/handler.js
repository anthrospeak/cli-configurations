// City of Memphis Open Data, DPD Building Permits (issued permits).
const url =
  'https://services2.arcgis.com/saWmpKJIUAjyyNVc/arcgis/rest/services/DPD_Building_Permits/FeatureServer/0/query'
const oid = 'ObjectId'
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
  if (a.property_type === 'condo' && !unit && !inline) throw Error('Condo unit missing')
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
    county_name: 'Shelby',
  }
}

function date(ms) {
  if (
    !Number.isSafeInteger(ms) ||
    ms < Date.UTC(2021, 0, 1) ||
    ms >= Date.UTC(2100, 0, 1) ||
    ![0, 5, 6].includes((ms % 86400000) / 3600000)
  )
    throw Error('Invalid Memphis issue date')
  return new Date(ms).toISOString().slice(0, 10)
}
function identity(a) {
  const { ObjectId, Record_ID, GlobalID, Issued_Date } = a
  if (
    !Number.isSafeInteger(ObjectId) ||
    ObjectId <= 0 ||
    typeof Record_ID !== 'string' ||
    !/^(?:RES|COM)-(?:NEW|ADD|ALT|ACC)-\d{2}-\d{6}$/.test(Record_ID) ||
    typeof GlobalID !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(GlobalID)
  )
    throw Error('Invalid permit identifiers')
  date(Issued_Date)
  return { ObjectId: String(ObjectId), Record_ID, GlobalID, Issued_Date }
}
function validate(a) {
  const row = identity(a)
  if (
    row.Record_ID.split('-')[0] !== a.Sub_Type ||
    row.Record_ID.split('-')[1] !== a.Construction_Type ||
    a.State !== 'TN' ||
    typeof a.City !== 'string' ||
    !clean(a.City) ||
    typeof a.Address !== 'string' ||
    typeof a.ZIP_Code !== 'string' ||
    !/^38[01]\d\d$/.test(a.ZIP_Code) ||
    !Number.isFinite(a.Latitude) ||
    !Number.isFinite(a.Longitude) ||
    a.Latitude < 34.99 ||
    a.Latitude > 35.42 ||
    a.Longitude < -90.34 ||
    a.Longitude > -89.62
  )
    throw Error('Inconsistent permit or location')
  const site = siteOf({ street: a.Address, city: a.City, state: a.State, zip: a.ZIP_Code })
  return { a, row, site }
}
const query = (row) => ({
  where: ['ObjectId=' + row.ObjectId + " AND Record_ID='" + row.Record_ID + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
function select(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.objectIdFieldName !== oid ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected a single complete DPD permit')
  return validate(data.features[0].attributes)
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
  const where = "Issued_Date >= DATE '" + from + "' AND Issued_Date < DATE '" + end + "'"
  const rows = []
  let total = 0,
    last = 0
  while (true) {
    const r = await request(tools, {
      where: [where],
      outFields: ['*'],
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
        date(a.Issued_Date) < from ||
        date(a.Issued_Date) > to
      )
        throw Error('Unexpected issue date or unstable ordering')
      last = a[oid]
      total++
      // Report unsupported permits as list gaps.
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
    gaps:
      total === rows.length
        ? []
        : [total - rows.length + ' unsupported identifiers, dates or sites'],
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
  if (Object.keys(input).some((k) => input[k] !== row[k])) throw Error('Modified list row')
  const r = await request(tools, query(row))
  if (JSON.stringify(select(r.json()).row) !== JSON.stringify(row))
    throw Error('Permit differs from list')
  await tools.capture.save('permit-' + row.GlobalID.toLowerCase() + '-' + row.Issued_Date, r)
}
