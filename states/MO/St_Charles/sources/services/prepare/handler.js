const url =
  'https://services.arcgis.com/p44fQSGBTnSRR4hh/arcgis/rest/services/STCH_Parcels_PUBLIC/FeatureServer/0/query'
const validID = (id) =>
  typeof id === 'string' &&
  /^[1-9]-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{2}-[A-Z0-9]{4}\.\d{7}$/.test(id)
const upper = (v) => clean(v).toUpperCase()
function address(line, zip, city, unit = null) {
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+) (RD|AVE|LN|ST|DR|CT|TRL|BLVD|WAY|PKWY|PL|CIR|RUN|PASS|XING|RDG|CV|PATH|TER|SQ|PT|WALK|LOOP|TRCE|PARK|HL|GRV|GLN)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#) *([A-Z0-9-]+))?$/.exec(
      upper(line),
    )
  if (
    !match ||
    !/^[A-Z0-9]/.test(match[3]) ||
    /\b(UNK|UNKNOWN|NONE|UNASSIGNED|NULL|TBD|VACANT|TEST|NA|NOT ASSIGNED|NO ADDRESS|UNNAMED|ADDRESS PENDING|N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE)\b/.test(
      match[3],
    ) ||
    !/^\d{5}(?:-\d{4})?$/.test(zip) ||
    /^00000/.test(zip)
  )
    throw Error('Missing or ambiguous street or ZIP')
  const [, number, pre, name, suffix, post, printed] = match
  if (unit && printed && unit !== printed) throw Error('Conflicting unit')
  unit = unit || printed || null
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      /^(0+|NONE|TBD|UNK|NULL|NA|UNKNOWN)$/.test(unit))
  )
    throw Error('Invalid unit')
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit,
    route_number: null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    city_name: city,
    county_name: 'St. Charles',
    state_code: 'MO',
    country_code: 'US',
  }
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function query(id) {
  return {
    where: ["parcel_id='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function record(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected one complete parcel')
  const a = data.features[0].attributes
  if (!validID(id) || a?.parcel_id !== id || !/^[A-Z0-9]{10}$/.test(a.account))
    throw Error('Missing, inactive or conflicting parcel')
  if (
    a.parcelrepo &&
    ![
      'https://lookups.sccmo.org/assessor/details/' + a.account,
      'https://lookups.sccmo.org/assessor/details/' + a.account + '/1',
    ].includes(a.parcelrepo)
  )
    throw Error('Parcel report account conflict')
  if (a.sketch && !a.sketch.endsWith('/' + a.account + '/1'))
    throw Error('sketch account conflict')
  if (
    upper(a.Legal) !== upper(a.legal_desc) ||
    Number(a.YearBuilt) !== a.year_built
  )
    throw Error('Conflicting parcel data')
  const legal = upper(a.Legal),
    lot = upper(a.LotNumber)
  const line = upper(a.SiteAddres)
  if (
    !upper(a.SitusNumbe) ||
    !upper(a.SitusName) ||
    line !== upper(a.SitusNumbe) + ' ' + upper(a.SitusName) ||
    !/^63[0-3]\d{2}$/.test(clean(a.SitusZip))
  )
    throw Error('Incomplete or conflicting situs')
  const units = [...legal.matchAll(/\bUNIT +#?([A-Z0-9-]+)\b/g)]
  const condo = /\bCONDO(?:MINIUM)?S?\b/.test(legal + ' ' + upper(a.Subdivisio))
  const unit = units[0]?.[1] || null
  // A legal unit must be explicit, singular and corroborated by the assessor's
  // unit/lot field. Never substitute a mailing apartment for that identifier.
  if (
    units.length > 1 ||
    (unit &&
      (unit !== lot ||
        (!legal.endsWith('UNIT ' + unit) &&
          !legal.endsWith('UNIT #' + unit)))) ||
    (!unit && /\bUNITS?\b/.test(legal))
  )
    throw Error('Ambiguous legal unit')
  const site = address(line, clean(a.SitusZip), null, unit)
  if (condo && !site.unit_identifier) throw Error('Unresolved condominium unit')
  const muni = /^(?:CITY|VILLAGE|TOWN) OF ([A-Z .'-]+)$/.exec(
    upper(a.Municipali),
  )
  if (muni) site.municipality_name = muni[1]
  return { a, site, legal, lot, condo }
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    !validID(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only parcel_id accepted')
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  if (response.status !== 200)
    throw Error('Parcel service HTTP ' + response.status)
  record(response.json(), input.parcel_id)
  await tools.capture.save('source', response)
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
