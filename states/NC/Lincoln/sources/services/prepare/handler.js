const endpoint =
  'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
function address(raw) {
  const line = clean(raw)
  if (
    typeof raw !== 'string' ||
    /\b(?:UNKNOWN|UNK|NULL|NONE|NA|TBD|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO NAME|MULTIPLE|VACANT|UNDEFINED|NOT AVAILABLE|NO SITUS|PO BOX|P O BOX|AND|OR)\b/.test(
      line,
    )
  )
    throw Error('Missing or ambiguous situs')
  const unit = / (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    dir = /^(N|S|W|E|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    last === 'TR'
      ? 'Trl'
      : 'St Rd Ave Dr Ln Cir Ct Blvd Trl Hwy Way Pl Ter Path Loop Pkwy Ext Run Aly Cv Pt Bnd Sq'
          .split(' ')
          .find((s) => s.toUpperCase() === last)
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|BOX)\b/.test(name) ||
    /^(?:0+|-+)$/.test(unit?.[1])
  )
    throw Error('Invalid street, number or unit')
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Lincoln',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected exactly one Lincoln parcel')
  const p = data.features[0].attributes
  if (
    !/^[1-9]\d{9}(?:\d{3})?$/.test(id) ||
    p.parno !== id ||
    p.stcntyfips !== '37109' ||
    p.cntyname !== 'Lincoln' ||
    p.stfips !== '37' ||
    p.cntyfips !== '109' ||
    p.nparno !== '37109_' + id ||
    p.sstate !== 'NC'
  )
    throw Error('Conflicting parcel or jurisdiction')
  if (!['Y', 'N'].includes(p.struct)) throw Error('Uncertain structure status')
  const site = address(p.siteadd)
  const unit = clean(p.sunit).replace(/^(?:UNIT |APT |SUITE |STE |#)\s*/, '')
  if (unit) {
    if (
      !/^[A-Z0-9-]+$/.test(unit) ||
      /^(?:0+|-+|NA|UNK|UNKNOWN|NONE|NULL|TBD)$/.test(unit) ||
      (site.unit_identifier && site.unit_identifier !== unit)
    )
      throw Error('Conflicting unit')
    site.unit_identifier = unit
  }
  const city = clean(p.scity),
    zip = clean(p.szip)
  if (
    city &&
    (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:UNK|UNKNOWN|NULL|NONE|NA|TBD|UNASSIGNED)$/.test(city))
  )
    throw Error('Invalid situs city')
  if (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) throw Error('Invalid situs ZIP')
  site.city_name = city || null
  site.postal_code = zip.slice(0, 5) || null
  site.plus_four_postal_code = zip.replace('-', '').slice(5) || null
  for (const [raw, expected] of [
    [p.saddno, site.street_number],
    [p.saddpref, site.street_pre_directional_text],
    [p.saddstname, site.street_name],
    [p.saddstsuf, site.street_post_directional_text],
    [p.saddsttyp, site.street_suffix_type],
  ]) {
    if (clean(raw) && clean(raw) !== clean(expected)) throw Error('Conflicting dedicated situs field')
  }
  if (clean(p.saddstr) && clean(p.saddstr) !== clean(p.siteadd).replace(/^\S+ /, ''))
    throw Error('Conflicting dedicated street')
  return { p, site: { ...site, county_name: 'Lincoln' } }
}

function lastSale(p) {
  // Only the published Last Sale Date can support a transfer.
  const printed = clean(p.saledatetx)
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(printed)
  const text = m ? m[3] + '-' + m[1] + '-' + m[2] : null
  const stamp =
    Number.isSafeInteger(p.saledate) && p.saledate !== 0
      ? new Date(p.saledate).toISOString().slice(0, 10)
      : null
  if ((printed && !text) || (text && stamp && text !== stamp))
    throw Error('Invalid or conflicting sale date')
  const date = text || stamp
  if (
    !date ||
    date <= '1900-01-01' ||
    date >= '2100-01-01' ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    return null
  return date
}
async function acquireParcel({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^[1-9]\d{9}(?:\d{3})?$/.test(input.parcel_id)
  )
    throw Error('Expected only a Lincoln PIN as parcel_id')
  const id = input.parcel_id
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: ["stcntyfips='37109' AND parno='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('OneMap HTTP ' + response.status)
  const { p } = parcel(response.json(), id)
  lastSale(p)
  await tools.capture.save('parcel', response)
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
