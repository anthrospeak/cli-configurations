const endpoint =
  'https://maps.madisonal.gov/server/rest/services/Development_Dashboard_Base_MIL1/MapServer/1/query'
const parcelPattern = /^\d{2}-\d{2}-\d{2}-\d-\d{3}-\d{3}\.\d{3}(?:-CONDO)?$/
function query(id) {
  return {
    where: ["ParcelNum='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function transfer(data, id) {
  const row = data.features?.[0]?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !row ||
    row.ParcelNum !== id ||
    !/^\d+$/.test(row.PIN) ||
    typeof row.PIN !== 'string'
  )
    throw invalidSourceRecord;
  const { DeedType: type, DeedBook: book, DeedPage: page, DeedDate: date } = row
  if (
    !Number.isSafeInteger(date) ||
    date % 86400000 !== 0 ||
    date <= Date.UTC(1900, 0, 1) ||
    date === 0 ||
    !Number.isInteger(row.TaxYear) ||
    date >= Date.UTC(row.TaxYear + 1, 0, 1) ||
    !['DEED', 'WARR', 'SURV', 'QCD', 'SWD', 'QUIT'].includes(type) ||
    ![book, page].every(
      (x) =>
        typeof x === 'string' && /^[A-Z0-9-]+$/.test(x) && !/^(?:0+|NONE|NULL|NA|UNKNOWN)$/.test(x),
    )
  )
    throw invalidSourceRecord;
  return row
}
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (v) => clean(v).toUpperCase()
const optional = (v) =>
  !clean(v) || /^(?:N\/?A|NONE|NULL|UNKNOWN|0+)$/.test(upper(v)) ? null : clean(v)
const placeholder =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNDETERMINED|UNDEFINED|NOT AVAILABLE|PENDING|UNAVAILABLE|UNNAMED|UNADDRESSED|TBD|TBA|NO ADDRESS|NO NAME|NO SITUS|NOT ASSIGNED|NONE|NULL|INVALID|VACANT|TEST|NA|N\/A|MULTIPLE|UNDEVELOPED|BOX|PRIVATE ROAD)\b/
function address(value, city = '') {
  const s = upper(value)
    .replace(/\./g, '')
    .replace(/\bU S HWY\b/g, 'US HWY')
    .replace(/^([1-9]\d*[A-Z]?) #([A-Z0-9-]+) (.+)$/, '$1 $3 UNIT $2')
  const m =
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#|UNIT |APT |SUITE |STE )\s*#?([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      s,
    )
  if (
    !m ||
    placeholder.test(s) ||
    placeholder.test(upper(city)) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(upper(city))) ||
    /^(?:0+|UNK|TBD|NA|NONE|NULL)$/.test(m[3])
  )
    throw Error('Missing or placeholder situs')
  const parts = m[2].split(' '),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const full = {
    AVENUE: 'AVE',
    ROAD: 'RD',
    STREET: 'ST',
    LANE: 'LN',
    DRIVE: 'DR',
    COURT: 'CT',
    CIRCLE: 'CIR',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
    VILLAGE: 'VLG',
  }
  const suffix =
    'Ave Rd St Ln Dr Ct Cir Blvd Pl Pkwy Ter Trl Hwy Vlg Way Cv Loop Path Pass Run Trce Xing Sq Pt Aly Row Walk Rdg Grv Bnd Gln Hts'
      .split(' ')
      .find((x) => upper(x) === (full[parts.at(-1)] || parts.at(-1)))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG|TRLR|AND|OR|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    (!suffix && !/^(?:STATE|CO|COUNTY|US|AL) (?:HWY|RD|ROAD|HIGHWAY) \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: upper(city) || null,
    county_name: 'Madison',
    state_code: 'AL',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function location(lot, block, str, legal) {
  const plat = /^LOT\s+([A-Z0-9-]+)(?:\s+(?:BLOCK|BLK)\s+([A-Z0-9-]+))?\b/.exec(upper(legal))
  if (plat) {
    const norm = (value) => upper(value).replace(/^0+(?=\d)/, '')
    if (
      (optional(lot) && norm(lot) !== norm(plat[1])) ||
      (optional(block) && plat[2] && norm(block) !== norm(plat[2]))
    )
      throw invalidSourceRecord;
    lot = optional(lot) || plat[1]
    block = optional(block) || plat[2]
  }
  const parsed = /^(\d{1,2})-(\d{1,2}[NS])-(\d{1,2}[EW])$/.exec(upper(str))
  const printed = /\bSEC(?:TION)?\s*(\d{1,2})[ -]+T(\d{1,2}[NS])[ -]+R(\d{1,2}[EW])\b/.exec(
    upper(legal),
  )
  if (
    parsed &&
    printed &&
    [1, 2, 3].some((i) => parsed[i].replace(/^0/, '') !== printed[i].replace(/^0/, ''))
  )
    throw Error('Conflicting survey location')
  const parts = parsed || printed || /^(\d{1,2})-(\d{1,2})-(\d{1,2}[EW])$/.exec(upper(str))
  return {
    lot: optional(lot),
    block: optional(block),
    section: parts?.[1] || null,
    township: parts?.[2] || null,
    range: parts?.[3] || null,
  }
}
async function context({ input, writeJson, writeRelationship, readCapture }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const requests = new Map()
  const key = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of input.captures.captures) {
    if (requests.has(name) || !input.capture_documents?.[name])
      throw Error('Missing or duplicate capture')
    requests.set(name, request)
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[name])
  }
  async function emit(type, id, data, ...sources) {
    await writeJson(id, data)
    for (const source of sources) await link(type + '_has_source_http_request', id, key(source))
  }
  async function put(type, fields, ...sources) {
    await emit(type, type, fields, ...sources)
    if (type !== 'property')
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        type,
      )
  }
  return { requests, link, emit, put, readCapture }
}
async function mapPreparedRecord(ctx) {
  const { requests, readCapture, put, link } = await context(ctx)
  const req = requests.get('parcel'),
    q = req?.multiValueQueryString
  const id = /^ParcelNum='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    requests.size !== 1 ||
    req?.method !== 'GET' ||
    req.url !== endpoint ||
    !id ||
    !parcelPattern.test(id) ||
    Object.keys(q).length !== 4 ||
    Object.entries(query(id)).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  const r = transfer(JSON.parse(await readCapture('parcel')), id)
  const site = address(r.PropertyAddress)
  const legal = optional(r.PropertyDescription)
  const unit = /^UNIT\s+([A-Z0-9-]+)\b/i.exec(legal)?.[1]
  if (unit && unit !== site.unit_identifier) throw invalidSourceRecord;
  const loc = location(r.SubLot, r.SubBlock, null, legal)
  await put(
    'property',
    {
      parcel_identifier: r.ParcelNum,
      property_type: 'LandParcel',
      property_legal_description_text: legal,
      subdivision: optional(r.Subdivision) || undefined,
    },
    'parcel',
  )
  await put('normalized_address', site, 'parcel')
  if (Object.values(loc).some(Boolean)) await put('location', loc, 'parcel')
  const url =
    endpoint +
    '?where=' +
    encodeURIComponent(q.where[0]).replace(/'/g, '%27') +
    '&outFields=%2A&returnGeometry=false&f=json'
  await put(
    'file',
    {
      name:
        'City of Madison GIS – Madison County parcel ' +
        r.ParcelNum +
        ' deed ' +
        r.DeedBook +
        ' / ' +
        r.DeedPage,
      original_url: url,
    },
    'parcel',
  )
  await put(
    'sales_history',
    { ownership_transfer_date: new Date(r.DeedDate).toISOString().slice(0, 10) },
    'parcel',
  )
  await link('sales_history_has_file', 'sales_history', 'file')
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
