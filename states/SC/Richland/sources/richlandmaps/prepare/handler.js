// Richland's GIS identifies real estate by R + dashed tax map number.
function parcelId(value) {
  const m =
    typeof value === 'string' && /^R?(\d{5})-?(\d{2})-?(\d{2}[A-Z]?)$/.exec(value.trim().toUpperCase())
  if (!m) throw Error('Expected a Richland tax map number as a string')
  return 'R' + m.slice(1).join('-')
}

const clean = (s) => s.trim().toUpperCase().replace(/\s+/g, ' ')
function street(s) {
  const words = {
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    DRIVE: 'DR',
    LANE: 'LN',
    COURT: 'CT',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    TRAIL: 'TRL',
    PLACE: 'PL',
  }
  return clean(s)
    .replace(/\./g, '')
    .replace(/\b[A-Z]+$/, (w) => words[w] || w)
}
async function acquireParcel({ input, tools }) {
  if (!input || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'parcel_id'))
    throw Error('Expected only parcel_id')
  const id = parcelId(input.parcel_id)
  const gis = await tools.http.get('https://richlandmaps.com/apps/api/GetParcelData.php?taxId=' + id)
  if (gis.status !== 200) throw Error('Richland GIS HTTP ' + gis.status)
  const $ = tools.cheerio.load(gis.text(), { xmlMode: true })
  if ($('Parcel').length !== 1) throw Error('Expected one GIS parcel')
  const field = (k) => {
    const el = $('Parcel > ' + k)
    if (el.length > 1) throw Error('Ambiguous GIS field ' + k)
    return el.text().trim()
  }
  const site = street(field('Address'))
  if (field('TMS') !== id || field('OptedOut') !== '0' || !site || !field('Address_Nu'))
    throw Error('Missing, restricted or mismatched parcel')
  const slug = clean(field('Zillow_Addr')).match(/^(\d+[A-Z]?)-(.+?)-([A-Z '\-]+)-SC-(\d{5})$/)
  if (
    !slug ||
    slug[1] !== field('Address_Nu') ||
    !Number.parseInt(slug[1], 10) ||
    !field('Address_Na') ||
    street(slug[1] + ' ' + slug[2]) !== site ||
    street([field('Address_Nu'), field('Address_Di'), field('Address_Na')].join(' ')) !== site ||
    /\b(UNKNOWN|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|VACANT|NO ADDRESS|N\/A|NOT AVAILABLE)\b/.test(
      site + ' ' + slug[3],
    ) ||
    !/[A-Z]/.test(slug[3]) ||
    /^(00000|99999)$/.test(slug[4])
  )
    throw Error('Missing or inconsistent GIS situs')
  await tools.capture.save('parcel', gis)
  const layer = await tools.http.get(
    'https://richlandmaps.com/apps/api/layers/GetParcels.php?geomtype=none&addwkt=1&addcentroid=1&where=tms%3D' +
      id,
  )
  if (layer.status !== 200) throw Error('Richland parcel layer HTTP ' + layer.status)
  const rows = layer.json().data
  if (
    rows?.length !== 1 ||
    rows[0].TMS !== id ||
    !field('GID') ||
    rows[0].gid !== field('GID') ||
    street(rows[0].Situs) !== site ||
    rows[0].optedout !== 'false'
  )
    throw Error('Ambiguous or conflicting GIS layer')
  await tools.capture.save('layer', layer)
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
