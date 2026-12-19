const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{7}$/
const missing =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw Error('Invalid Chatham situs or conflicting unit')
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) && !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name))
  )
    throw Error('Ambiguous street')
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Chatham',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const service =
  'https://services3.arcgis.com/YgrExeJfxG5F4At7/arcgis/rest/services/Commercial_and_Residential_Permits_WFL1/FeatureServer/'
const layers = [0, 2] // the other two layers are heatmap duplicates
const prefix = (layer) => (layer === 2 ? 'USER_' : '')
const dateField = (layer) => prefix(layer) + 'Permit_License_Issued_Date'
const numberField = (layer) => prefix(layer) + 'Record__'
const url = (layer) => service + layer + '/query'
function key(a, layer) {
  return {
    request_identifier: a[numberField(layer)],
    OBJECTID: a.OBJECTID,
    [dateField(layer)]: a[dateField(layer)],
  }
}
function identity(row) {
  const layer = Object.hasOwn(row || {}, dateField(2)) ? 2 : 0
  const issued = row?.[dateField(layer)],
    number = row?.request_identifier
  if (
    Object.keys(row || {})
      .sort()
      .join() !== ['OBJECTID', 'request_identifier', dateField(layer)].sort().join() ||
    typeof number !== 'string' ||
    !/^BP-\d{2,4}-\d+$/.test(number) ||
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID < 1 ||
    !Number.isSafeInteger(issued) ||
    issued < Date.UTC(2022, 0, 1) ||
    issued >= Date.UTC(2100, 0, 1)
  )
    throw Error('Expected original issued permit row')
  return {
    layer,
    issued,
    number,
    where: 'OBJECTID=' + row.OBJECTID + ' AND ' + numberField(layer) + "='" + number + "'",
  }
}
// Chatham civil day, using US daylight saving boundaries since 2007.
// The hosted feature service stores UTC instants.
function localDate(t) {
  if (!Number.isSafeInteger(t) || t < Date.UTC(1901, 0, 1)) throw Error('Missing permit date')
  const y = new Date(t).getUTCFullYear()
  const sunday = (month, day, hour) =>
    Date.UTC(y, month, day + ((7 - new Date(Date.UTC(y, month, day)).getUTCDay()) % 7), hour)
  const offset = t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5
  return new Date(t - offset * 3600000).toISOString().slice(0, 10)
}
function permit(data, layer) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one building permit')
  const a = data.features[0].attributes
  const get = (k) => a[prefix(layer) + k]
  const record = key(a, layer)
  const { issued, number } = identity(record)
  const address = /^([^,]+), ([^,]+), (?:NORTH CAROLINA|NC) (\d{5}(?:-\d{4})?)$/.exec(clean(get('Address')))
  if (
    !address ||
    !clean(get('Record_Type')).startsWith(layer === 2 ? 'RESIDENTIAL ' : 'COMMERCIAL ') ||
    !clean(get('Record_Type')).includes('PERMIT')
  )
    throw Error('Missing building permit or physical address')
  const site = street(...address.slice(1))
  // A geocoder match can rule out conflicts, but never supplies missing facts.
  if (layer === 0 && clean(a.Match_addr) && a.Status === 'M') {
    const geo = /^([^,]+), ([^,]+), (?:NC |NORTH CAROLINA )?(\d{5}(?:-\d{4})?)$/.exec(clean(a.Match_addr))
    if (!geo) throw Error('Unclear commercial permit match')
    const check = street(...geo.slice(1))
    for (const k of Object.keys(site)) {
      if (check[k] !== site[k] && (k !== 'plus_four_postal_code' || (check[k] && site[k])))
        throw Error('Commercial permit address conflict')
    }
  }
  const mbl = get('Mbl')
  if (mbl != null && (!Number.isSafeInteger(mbl) || mbl < 1 || mbl > 9999999))
    throw Error('Invalid permit parcel')
  const parcel = mbl ? String(mbl).padStart(7, '0') : null
  const submitted = get('Date_Submitted')
  if (submitted != null && (submitted > issued || !Number.isSafeInteger(submitted)))
    throw Error('Conflicting permit dates')
  const project = clean(get('Project_Type'))
  const status = clean(get('Record_Status'))
  const action = /ADDITION/.test(project)
    ? 'Addition'
    : /REPLACEMENT/.test(project)
      ? 'Replacement'
      : /\bNEW\b/.test(project)
        ? 'New'
        : /ALTERATION/.test(project)
          ? 'Alteration'
          : null
  const improvement = {
    permit_number: number,
    permit_issue_date: localDate(issued),
    application_received_date: submitted == null ? null : localDate(submitted),
    improvement_type:
      action === 'Addition'
        ? 'BuildingAddition'
        : layer === 2
          ? 'ResidentialConstruction'
          : 'CommercialConstruction',
    improvement_action: action,
    improvement_status:
      {
        COMPLETE: 'Completed',
        COMPLETED: 'Completed',
        ISSUED: 'Permitted',
        CANCELLED: 'Cancelled',
        VOID: 'Cancelled',
      }[status] || null,
    completion_date: null,
    contractor_type: null,
  }
  return { record, site, parcel, improvement, get, project }
}

async function query(tools, layer, where, fields, extra = {}) {
  const r = await tools.http.request({
    url: url(layer),
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
      ...extra,
    },
  })
  if (r.status !== 200) throw Error('Permit HTTP ' + r.status)
  const data = r.json()
  if (data.error || !Array.isArray(data.features)) throw Error('Failed permit query')
  return { r, data }
}
function bound(day) {
  if (
    typeof day !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(day) ||
    new Date(day).toISOString().slice(0, 10) !== day
  )
    throw Error('Expected a calendar date')
  return day + (localDate(Date.parse(day) + 14400000) === day ? ' 04:00:00' : ' 05:00:00')
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || bound(from) > bound(to)) throw Error('Only inclusive issue dates')
  const end = bound(new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10))
  const rows = [],
    seen = new Set()
  for (const layer of layers) {
    const field = dateField(layer)
    const filter = field + " >= TIMESTAMP '" + bound(from) + "' AND " + field + " < TIMESTAMP '" + end + "'"
    let last = 0
    while (true) {
      const { data } = await query(
        tools,
        layer,
        filter + ' AND OBJECTID>' + last,
        ['OBJECTID', numberField(layer), field].join(','),
        { orderByFields: ['OBJECTID ASC'], resultRecordCount: ['1000'] },
      )
      for (const { attributes: a } of data.features) {
        const row = key(a, layer)
        const { issued, number } = identity(row)
        if (a.OBJECTID <= last || localDate(issued) < from || localDate(issued) > to || seen.has(number))
          throw Error('Duplicate or inconsistent permit list')
        last = a.OBJECTID
        seen.add(number)
        rows.push(row)
      }
      if (!data.exceededTransferLimit) break
      if (!data.features.length) throw Error('Truncated permit list')
    }
  }
  return rows
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('No permit parameters')
  const { layer, where, issued } = identity(input)
  const { r, data } = await query(tools, layer, where, '*')
  const check = identity(permit(data, layer).record)
  if (check.where !== where || check.issued !== issued) throw Error('Changed permit row')
  await tools.capture.save('permit', r)
}
