const layer =
  'https://maps.clermontauditor.org/arcgis/rest/services/Parcels/ParcelsWMAS/MapServer/0/query'
const pinPattern = /^\d{6}\.\d{3}\.$/
const query = (id) => ({
  where: ["PIN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
const tidy = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcel(data, id) {
  if (
    !pinPattern.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1
  )
    throw Error('Missing or ambiguous parcel')
  const a = data.features[0].attributes
  if (
    a.PIN !== id ||
    !Number.isSafeInteger(a.ADRNO) ||
    a.ADRNO <= 0 ||
    tidy(a.ADRADD) ||
    !tidy(a.ADRSTR) ||
    !tidy(a.ADRSUF) ||
    (tidy(a.ADRDIR) && !/^(?:N|NW|S|SW|E|NE|W|SE)$/.test(tidy(a.ADRDIR)))
  )
    throw Error('Parcel or address conflict')
  const line = [a.ADRNO, a.ADRDIR, a.ADRSTR, a.ADRSUF]
    .map(tidy)
    .filter(Boolean)
    .join(' ')
  if (tidy(a.FULLADDR) && tidy(a.FULLADDR) !== line)
    throw Error('Full address conflict')
  const site = address(line)
  if (
    site.street_name !== tidy(a.ADRSTR) ||
    site.street_pre_directional_text !== (tidy(a.ADRDIR) || null)
  )
    throw Error('Ambiguous street components')
  return { a, site }
}
function address(line, unit = '') {
  const parsed =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 '-]+?)(?: (?:APT |UNIT |STE |SUITE |# *)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !parsed ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|UNNAMED|VACANT|NONE|NULL|NA|NO ADDRESS|PENDING|UNAVAILABLE|NOT ASSIGNED|MULTIPLE|UNDETERMINED|UNDEFINED|NOT AVAILABLE|NO SITUS|NO STREET|UNDEVELOPED|UNADDRESSED)\b/.test(
      line + ' ' + unit,
    )
  )
    throw Error('Invalid street or unit')
  const words = parsed[2].split(' ')
  const dir = (w) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(w)
  const post = dir(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    {
      AV: 'AVE',
      AVENUE: 'AVE',
      BOULEVARD: 'BLVD',
      DRIVE: 'DR',
      ROAD: 'RD',
      STREET: 'ST',
      LANE: 'LN',
      COURT: 'CT',
      PLACE: 'PL',
      CIRCLE: 'CIR',
      PARKWAY: 'PKWY',
      TERRACE: 'TER',
      TRAIL: 'TRL',
    }[last] || last
  if (
    !/^(ST|RD|DR|LN|AVE|BLVD|CT|PL|CIR|PKWY|TER|TRL|WAY|LOOP|RDG|XING|SQ|RUN|BND|PLZ|HWY|GRV|HL|VW|PT|GLN|PASS|PATH|WALK|PIKE|CV|PARK|HTS|LK|MNR|CRK|LNDG|ROW|ALY)$/.test(
      suffix,
    )
  )
    throw Error('Unclear street suffix')
  const pre = words.length > 1 && dir(words[0]) ? words.shift() : null
  if (
    !words.length ||
    words.some(dir) ||
    !/[A-Z]/.test(words.join('')) ||
    /\b(?:APT|UNIT|SUITE|STE|AND|OR|\d+)\b/.test(words.join(' '))
  )
    throw Error('Unclear street')
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      /^0+$/.test(unit) ||
      (parsed[3] && unit !== parsed[3]))
  )
    throw Error('Unit conflict')
  const supplied = unit || parsed[3] || null
  if (
    supplied &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(supplied) || /^0+$/.test(supplied))
  )
    throw Error('Unit invalid')
  return {
    street_number: parsed[1],
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: supplied,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Clermont',
    state_code: 'OH',
    country_code: 'US',
  }
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof id !== 'string' ||
    !pinPattern.test(id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected parcel_id only, in DDDDDD.DDD. format')
  const reply = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (reply.status !== 200) throw Error('GIS HTTP ' + reply.status)
  parcel(reply.json(), id)
  await tools.capture.save('source', reply)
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
