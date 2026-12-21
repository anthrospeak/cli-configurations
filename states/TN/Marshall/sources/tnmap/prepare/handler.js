// Tennessee Comptroller OLG Land Use. Request all parcel attributes except
// the Street View URL, which contains a third-party credential.
const layer =
  'https://tnmap.tn.gov/arcgis/rest/services/ENVIRONMENTAL/COMPTROLLER_OLG_LANDUSE/MapServer/2/query'
const fields =
  'AADT_2015,AADT_2016,AADT_2017,AADT_2018,ACRESINFLOOD,ADDRESS,APPRAISAL,BORDERSRAILROAD,CITY,CMAP,COUNTY,DEVELOPMENTOPPORTUNITIES,EFFYRBLT,ELEC,EMPLOYMENTHUB,FLOODPLAIN,GAS,GISLINK,GOOGLESAT,GP,HOUSEINFLOODPLAIN,IMPVALUE,INTERSTATEACCESSTENMINUTES,LANDVALUE,LINK,LU_ACRES,LU_CLASSIFICATION,MAJORROADFRONTAGE,NUMBUILDINGS,NUMOFCARDS,NUMOFMH,OBJECTID,PARCEL,PEROFPARCELINFLOOD,POPGROWTHAREA,RETAILACCESSFIFTEENMINUTES,SEARCH,STATE,SUBNAME,SUM_SFLA,Shape.STArea(),Shape.STLength(),WATERSEWER,YRBLT,ZIP'
const valid = (id) => typeof id === 'string' && /^059(?!000)\d{3}[ A-Z] [ A-Z] \d{5}$/.test(id)
const query = (id) => ({
  where: [`COUNTY='MARSHALL' AND GISLINK='${id}'`],
  outFields: [fields],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|ALL|VARIOUS|PENDING|NONAME|X+)\b/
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
    county_name: 'Marshall',
  }
}

function select(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected one Marshall land use feature')
  const { attributes: p, geometry } = data.features[0]
  if (
    !p ||
    p.COUNTY !== 'MARSHALL' ||
    p.STATE !== 'TN' ||
    p.GISLINK !== id ||
    p.PARCEL !== id.slice(-5) ||
    clean(p.CMAP) !== id.slice(3, 7).trim() ||
    clean(p.GP) !== id[8].trim() ||
    p.LINK !== 'https://www.assessment.cot.tn.gov/TPAD/Parcel/GIS?GISlink=' + id ||
    Object.hasOwn(p, 'STREETVIEW')
  )
    throw Error('Conflicting Marshall parcel evidence')
  if (
    typeof p.CITY !== 'string' ||
    !clean(p.CITY) ||
    (p.ZIP != null &&
      (typeof p.ZIP !== 'string' || (clean(p.ZIP) && !/^(?:37|38)\d{3}(?:-\d{4})?$/.test(p.ZIP)))) ||
    typeof p.ADDRESS !== 'string'
  )
    throw Error('Incomplete Marshall situs')
  const site = siteOf({
    street: p.ADDRESS,
    city: p.CITY,
    zip: clean(p.ZIP) || null,
    state: p.STATE,
  })
  const rings = geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    !rings?.length ||
    rings.some(
      (ring) =>
        ring.length < 4 ||
        ring[0].join() !== ring.at(-1).join() ||
        ring.some(
          ([x, y]) =>
            !(
              Number.isFinite(x) &&
              Number.isFinite(y) &&
              x > -86.99 &&
              x < -86.53 &&
              y > 35.19 &&
              y < 35.77
            ),
        ),
    )
  )
    throw Error('Missing or conflicting parcel geometry')
  return { p, site, rings }
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !valid(id) ||
    Array.isArray(input) ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(input).length !== 1 ||
    Object.keys(params || {}).length
  )
    throw Error('Only a Marshall GISLINK parcel_id string is accepted')
  const r = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (r.status !== 200) throw Error('Land use HTTP ' + r.status)
  if (/AIza[\w-]{35}/.test(r.text())) throw Error('Unsafe land use response')
  select(r.json(), id)
  await tools.capture.save('landuse', r)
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
