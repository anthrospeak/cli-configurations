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
export async function fetch({ input, tools }) {
  const ids = [
    input.parcel_id,
    input.parcel?.parcel_identifier,
    input.parcel?.parcel_id,
    input.request_identifier,
    input.property_seed?.parcel_id,
    input.parcel?.request_identifier,
  ]
    .filter((x) => x != null)
    .map(parcelId)
  if (
    new Set(ids).size !== 1 ||
    (input.county && !/^Richland( County)?$/i.test(input.county)) ||
    (input.state_code && input.state_code !== 'SC')
  )
    throw Error('Missing or conflicting parcel')
  const id = ids[0]
  const gis = await tools.http.get('https://richlandmaps.com/apps/api/GetParcelData.php?taxId=' + id)
  if (gis.status !== 200) throw Error('Richland GIS HTTP ' + gis.status)
  const $ = tools.cheerio.load(gis.text(), { xmlMode: true })
  const field = (k) =>
    $('Parcel > ' + k)
      .text()
      .trim()
  const site = street(field('Address'))
  if (field('TMS') !== id || field('OptedOut') !== '0' || !site || !field('Address_Nu'))
    throw Error('Missing, restricted or mismatched parcel')
  const slug = clean(field('Zillow_Addr')).match(/^(\d+[A-Z]?)-(.+?)-([A-Z '\-]+)-SC-(\d{5})$/)
  if (!slug || street(slug[1] + ' ' + slug[2]) !== site) throw Error('GIS situs mismatch')
  // Check both the normalized and legacy full-address seed formats.
  for (const seed of [input.normalized_address, input.address, input.unnormalized_address]) {
    if (!seed) continue
    if (
      seed.unit_identifier ||
      (seed.state_code && clean(seed.state_code) !== 'SC') ||
      (seed.county_jurisdiction && !/^RICHLAND( COUNTY)?$/.test(clean(seed.county_jurisdiction))) ||
      (seed.city_name && clean(seed.city_name) !== slug[3]) ||
      (seed.postal_code && String(seed.postal_code) !== slug[4])
    )
      throw Error('Conflicting seed locality or unit')
    if (seed.street_number != null && String(seed.street_number) !== slug[1])
      throw Error('Conflicting seed house number')
    if (
      seed.street_name &&
      street(
        [
          slug[1],
          seed.street_pre_directional_text,
          seed.street_name,
          seed.street_suffix_type,
          seed.street_post_directional_text,
        ]
          .filter(Boolean)
          .join(' '),
      ) !== site
    )
      throw Error('Conflicting seed street')
    const full = typeof seed === 'string' ? seed : seed.full_address
    if (full) {
      let line = clean(full.replace(/,/g, ' '))
        .replace(/ SOUTH CAROLINA\b/, ' SC')
        .replace(/ \d{5}-\d{4}$/, (m) => m.slice(0, 6))
      for (const part of [slug[4], 'SC', slug[3]])
        if (line.endsWith(' ' + part)) line = line.slice(0, -part.length - 1)
      if (street(line) !== site) throw Error('Conflicting full address')
    }
  }
  await tools.capture.save('parcel', gis)
  // Search the free newspaper archive by exact dashed TMS, including
  // repeat publications. Transform verifies each notice independently.
  const notices = await tools.http.get(
    'https://kershawhistory.com/wp-json/wp/v2/posts?search=' +
      id.slice(1) +
      '&_fields=link,content.rendered&per_page=100',
  )
  if (notices.status !== 200) throw Error('Public notice archive HTTP ' + notices.status)
  const posts = notices.json()
  if (!Array.isArray(posts) || !posts.length || posts.length >= 100)
    throw Error('Missing or truncated public notice results')
  await tools.capture.save('notices', notices)
}
