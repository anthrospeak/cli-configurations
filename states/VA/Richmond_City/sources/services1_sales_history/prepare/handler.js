// Richmond City Assessor, ProVal snapshot. The feature's property street
// has no locality or ZIP. Parcel numbers are fixed-width, space-padded text.
const url =
  'https://services1.arcgis.com/k3vhq11XkBNeeOfM/arcgis/rest/services/AssessorProValGPINRecTransPublish/FeatureServer/0/query'
const valid = (id) =>
  typeof id === 'string' && /^[CEWNS](?!0{10}$)\d{10}$/.test(id)
const query = (id) => ({
  where: ["parcel_id='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  returnCentroid: ['false'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (s) => s?.trim().replace(/\s+/g, ' ').toUpperCase() || ''
const positive = (n) => Number.isSafeInteger(n) && n > 0
const invalid =
  /\b(?:UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PO BOX|P O BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR)\b/
function address(text) {
  const line = clean(text).replace(/\.(?= |$)/g, '')
  const unit =
    /(?: (?:UNIT |APT |STE |SUITE |# ?))([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = parts.shift()
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre =
    parts.length > 2 && direction.test(parts[0]) ? parts.shift() : null
  const post =
    parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.pop()
  const type =
    {
      ROAD: 'Rd',
      STREET: 'St',
      DRIVE: 'Dr',
      LANE: 'Ln',
      AVENUE: 'Ave',
      COURT: 'Ct',
      CIRCLE: 'Cir',
      BOULEVARD: 'Blvd',
      HIGHWAY: 'Hwy',
      PLACE: 'Pl',
      TERRACE: 'Ter',
      PARKWAY: 'Pkwy',
      TURNPIKE: 'Tpke',
      TRAIL: 'Trl',
    }[suffix] ||
    'Rd St Dr Ln Ave Ct Cir Blvd Hwy Pl Ter Pkwy Tpke Trl Way Aly Mews Walk Plz Row Sq Loop Run Pike Path Rdg Park Grv Cres Pt'
      .split(' ')
      .find((t) => t.toUpperCase() === suffix)
  const name = parts.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !type ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    invalid.test(name) ||
    parts.some((p) => direction.test(p)) ||
    (unit && (invalid.test(unit[1]) || /^0+$/.test(unit[1])))
  )
    throw Error('Missing or ambiguous Richmond City situs')
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    city_name: null,
    county_name: 'Richmond city',
    state_code: 'VA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
}
function read(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw Error('Missing or truncated Richmond City record')
  const point = data.features[0].geometry
  if (
    data.spatialReference?.wkid !== 4326 ||
    !point ||
    !(
      point.x > -77.61 &&
      point.x < -77.38 &&
      point.y > 37.44 &&
      point.y < 37.61
    ) ||
    data.features.some(
      (f) => f.geometry?.x !== point.x || f.geometry.y !== point.y,
    )
  )
    throw Error('Missing or conflicting Richmond City location')
  const location = {
    latitude: point.y,
    longitude: point.x,
    lot: null,
    block: null,
    section: null,
    range: null,
    township: null,
  }
  const rows = data.features.map((f) => f.attributes)
  const r = rows[0],
    site = address(r.prop_street)
  for (const x of rows) {
    if (
      x.parcel_id?.trim() !== id ||
      !positive(x.lrsn) ||
      !positive(x.gisParcelID) ||
      x.lrsn !== r.lrsn ||
      x.gisParcelID !== r.gisParcelID ||
      JSON.stringify(address(x.prop_street)) !== JSON.stringify(site)
    )
      throw Error('Conflicting parcel or property street')
  }

  const seen = new Set()
  for (const s of rows) {
    if (
      !positive(s.OBJECTID2) ||
      seen.has(s.OBJECTID2) ||
      s.join_parcel_id?.trim() !== id ||
      s.join_lrsn !== s.lrsn ||
      s.ParcelID !== s.gisParcelID ||
      s.join_gisParcelID !== s.gisParcelID
    )
      throw Error('Conflicting transfer identifiers')
    seen.add(s.OBJECTID2)
    if (
      !positive(s.sale_date) ||
      ![4, 5].includes((s.sale_date % 86400000) / 3600000) ||
      s.sale_date > Date.UTC(2024, 9, 22) ||
      (s.sale_price != null &&
        (!Number.isSafeInteger(s.sale_price) || s.sale_price < 0))
    )
      throw Error('Invalid sale date or amount')
  }
  const sales = rows
    .sort((a, b) => b.sale_date - a.sale_date || a.OBJECTID2 - b.OBJECTID2)
    .map((s) => {
      // Eastern midnight appears at 04:00 or 05:00 UTC on the same date.
      const item = {
        ownership_transfer_date: new Date(s.sale_date)
          .toISOString()
          .slice(0, 10),
      }
      // Assemblages and multiple-parcel transactions have no allocated price.
      if (
        s.sale_price > 0 &&
        clean(s.val_code_1) === '1 - VALID SALE' &&
        clean(s.val_code_2) === 'VALID, USE IN RATIO ANALYSIS'
      )
        item.purchase_price_amount = s.sale_price
      return item
    })
  return { r, site, sales, location }
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !valid(id) ||
    Array.isArray(input) ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(input).length !== 1 ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a Richmond City parcel_id string is accepted')
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (reply.status !== 200) throw Error('ProVal HTTP ' + reply.status)
  read(reply.json(), id)
  await tools.capture.save('parcel', reply)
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
