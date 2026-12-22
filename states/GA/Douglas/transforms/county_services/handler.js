const url = 'https://services.arcgis.com/S5A11uZvQ48OH97O/arcgis/rest/services/Parcels_County/FeatureServer/0/query'
const clean = value => String(value ?? '').trim().replace(/\s+/g, ' ')
const validId = id => typeof id === 'string' && /^\d{11}$/.test(id) && !/^0+$/.test(id)

function parcel(data, id) {
  const row = data.features?.[0]
  const a = row?.attributes
  if (!validId(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      a?.PIN !== id || clean(a.STATUS) !== 'ACTIVE' ||
      (clean(a.PIN_WG) && clean(a.PIN_WG) !== id) ||
      clean(a.LL_DIST_SE) !== id.slice(0, 7) || clean(a.PARCEL) !== id.slice(7))
    throw invalidSourceRecord;
  return row
}

const suffixes = 'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(' ')
const expanded = {
  OVERPASS: 'Opas', TERRACE: 'Ter', ROAD: 'Rd', DRIVE: 'Dr', WAY: 'Way', TRAIL: 'Trl',
  STREET: 'St', COURT: 'Ct', LANE: 'Ln', AVENUE: 'Ave', CIRCLE: 'Cir', PARKWAY: 'Pkwy',
  BOULEVARD: 'Blvd', PLACE: 'Pl', HIGHWAY: 'Hwy', CROSSING: 'Xing', RIDGE: 'Rdg',
}
const suffix = s => expanded[s] || suffixes.find(x => x.toUpperCase() === s)
const placeholder = /\b(UNKNOWN|UNK|UNKN|TBD|TBA|NULL|NONE|N A|NA|UNNAMED|NO NAME|NONAME|NO STREET|NO ADDRESS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNASSIGNED|PENDING|UNAVAILABLE|UNADDRESSED|UNDEFINED|UNDETERMINED|X+|T\.B\.D|N\.A|UNLISTED|NOT APPLICABLE|NOT KNOWN|NOT PROVIDED|UNKNOWN STREET|UNDEVELOPED|ADDRESS PENDING)\b/

function address(a) {
  const [number, pre, prefix, street, type, post, unitType, unit, city, zip] =
    ['HOUSENUM','PREDIR','PRETYPE','NAME','SUFTYPE','SUFDIR','UNIT','UNITNUM','CITY','ZIPCODE'].map(k => clean(a[k]))
  const line = [number, pre, prefix, street, type, post, unitType, unit].filter(Boolean).join(' ')
  const name = [prefix, street].filter(Boolean).join(' ')
  if (clean(a.ADDRESS) !== line || (clean(a.ADDRESS_WG) && clean(a.ADDRESS_WG) !== line) || clean(a.OTHER) ||
      !/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
      !/[A-Z]/.test(street) || placeholder.test(name) || /\b(LOT|UNIT|APT|SUITE|STE|BLDG)\b/.test(name) ||
      !suffix(type) || ![pre,post].every(v => !v || /^(?:N|S|W|E|NE|NW|SE|SW)$/.test(v)) ||
      (unitType && !/^(?:APT|UNIT|SUITE|STE|#)$/.test(unitType)) || (unitType && !unit) ||
      (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || placeholder.test(unit) || /^0+$/.test(unit))) ||
      clean(a.STATE) !== 'GA' || !/^[A-Z][A-Z '-]+$/.test(city) || placeholder.test(city) || !/^3\d{4}$/.test(zip))
    throw invalidSourceRecord;
  return {
    street_number: number, street_name: name, street_suffix_type: suffix(type),
    street_pre_directional_text: pre || null, street_post_directional_text: post || null,
    unit_identifier: unit || null, city_name: city, postal_code: zip, plus_four_postal_code: null,
    county_name: 'Douglas', state_code: 'GA', country_code: 'US', route_number: null,
  }
}

function centroid(ring) {
  const [lon, lat] = ring[0]
  let x = 0, y = 0, area = 0
  for (let i = 1; i < ring.length; i++) {
    const ax = ring[i-1][0] - lon, ay = ring[i-1][1] - lat
    const bx = ring[i][0] - lon, by = ring[i][1] - lat
    const w = ax * by - bx * ay
    area += w
    x += (ax + bx) * w
    y += (ay + by) * w
  }
  if (!area) throw invalidSourceRecord;
  return { longitude: +(lon + x / (3 * area)).toFixed(7), latitude: +(lat + y / (3 * area)).toFixed(7) }
}

function transfer(a) {
  const date = clean(a.DEED_DATE)
  const price = a.SALEPRICE
  if (price != null && (!Number.isFinite(price) || price < 0)) throw invalidSourceRecord;
  if (!date && !price) return null
  const sale = { ownership_transfer_date: null }
  if (date) {
    const m = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}) ([12]\d{3})$/.exec(date)
    if (!m) throw Error('Unrecognized deed date')
    const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(m[1]) + 1
    const iso = m[3] + '-' + String(month).padStart(2, '0') + '-' + m[2].padStart(2, '0')
    if (new Date(iso).toISOString().slice(0,10) !== iso) throw invalidSourceRecord;
    sale.ownership_transfer_date = iso
  }
  if (price != null) sale.purchase_price_amount = price
  return sale
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [capture, extra] = input.captures.captures
  const where = capture?.request?.multiValueQueryString?.where
  if (extra || capture?.name !== 'parcel' || capture.request.url !== url || where?.length !== 1)
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const row = parcel(data, /^PIN='(\d{11})'$/.exec(where[0])?.[1])
  const a = row.attributes
  const site = address(a)
  const rings = row.geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || rings?.length !== 1 || rings[0].length < 4 ||
      rings[0].some(([x,y]) => !Number.isFinite(x) || !Number.isFinite(y) || x < -86 || x > -83 || y < 32 || y > 35) ||
      rings[0][0].join() !== rings[0].at(-1).join()) throw invalidSourceRecord;
  const ring = rings[0]
  const location = { lot: clean(a.LOT) || null, township: null, range: null, section: null, block: null, ...centroid(ring) }
  const zoning = [['ZONING_COD','Parcel'],['ZONING_GIS','County GIS'],['DV_ZONING_','Douglasville'],['DV_ZONING1','Douglasville description']]
    .filter(([k]) => clean(a[k]) && !/^city$/i.test(clean(a[k])))
    .map(([k,label]) => label + ': ' + clean(a[k])).join(' / ')
  const property = {
    parcel_identifier: a.PIN, property_type: 'LandParcel',
    property_legal_description_text: clean(a.LEGAL_DESC) || null,
    subdivision: clean(a.SUBDIVISIO) || null, zoning: zoning || null,
  }
  const sale = transfer(a)
  const link = (type, from, to) => writeRelationship({ name: [type,from,to].join('_'), type, from, to })
  async function entity(name, fields, type = name) {
    await writeJson(name, fields)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', capture.request)
  if (input.capture_documents)
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents[capture.name])
  await entity('property', property)
  await entity('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await entity('location', location)
  await link('property_has_location', 'property', 'location')
  await entity('parcel', { parcel_identifier: a.PIN })
  await link('property_has_parcel', 'property', 'parcel')
  await entity('geometry', { polygon: ring.map(([longitude,latitude]) => ({ longitude, latitude })) })
  await link('parcel_has_geometry', 'parcel', 'geometry')
  const acres = a.ACREAGE_GI
  if (Number.isFinite(acres) && acres > 0) {
    await entity('lot', {
      lot_size_acre: acres, lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null, lot_width_feet: null, landscaping_features: null, view: null, fencing_type: null,
      fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  if (sale) {
    await entity('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
  }
  const owners = parseOwners(clean(a.OWNER))
  const mailing = mailingAddress(a)
  if (owners.length && mailing) await entity('normalized_address_mail', mailing, 'normalized_address')
  for (const [i, [type, party]] of owners.entries()) {
    const name = type + '_' + (i + 1)
    await entity(name, party, type)
    await link(type + '_has_property', name, 'property')
    if (mailing) await link(type + '_has_mailing_address', name, 'normalized_address_mail')
  }
}

function parseOwners(raw) {
  if (!raw || placeholder.test(raw) || /\b(?:ET AL|ETAL|ESTATE|HEIRS|TRUSTEE|REDACTED)\b/.test(raw)) return []
  if (/\b(?:LLC|INC|CORP|LTD|LLP|LP|COMPANY|CHURCH|AUTHORITY)\.?$/.test(raw))
    return [['company', { name: raw, sunbiz_document_number: null }]]
  const title = s => s.toLowerCase().replace(/(^|[ '-])[a-z]/g, c => c.toUpperCase())
  const people = []
  let last
  for (const fragment of raw.replace(/\./g, '').split(/\s+&\s+/)) {
    const fields = fragment.split(/,\s*/)
    if (fields.length === 2) last = fields.shift()
    else if (!last || fields.length !== 1 || fields[0].includes(' ')) return []
    if (![last, fields[0]].every(s => /^[A-Z]+(?:[ '-][A-Z]+)*$/.test(s))) return []
    const parts = fields[0].split(' ')
    const end = /^(?:JR|SR|II|III|IV)$/.test(parts.at(-1)) ? parts.pop() : null
    if (!parts.length) return []
    people.push(['person', {
      last_name: title(last), first_name: title(parts.shift()), middle_name: parts.map(title).join(' ') || null,
      suffix_name: ({JR:'Jr.', SR:'Sr.'})[end] || end, prefix_name: null,
      birth_date: null, us_citizenship_status: null, veteran_status: null,
    }])
  }
  return people
}

// The owner's separate mailing fields never participate in the property address.
function mailingAddress(a) {
  const lines = [a.MAILADD1,a.MAILADD2,a.MAILADD3].map(clean).filter(Boolean)
  const city = clean(a.MCITY), state = clean(a.MSTATE), zip = clean(a.MZIP)
  if (lines.length !== 1 || !/^[A-Z][A-Z '-]+$/.test(city) || !/^[A-Z]{2}$/.test(state) ||
      !/^\d{5}(?:-\d{4})?$/.test(zip) || placeholder.test(city + ' ' + lines[0])) return null
  const m = /^([1-9]\d*) ([A-Z][A-Z '.-]*) ([A-Z]+)$/.exec(lines[0])
  if (!m || !suffix(m[3]) || /\b(?:N|E|S|W|NE|NW|SE|SW|UNIT|APT|STE)\b/.test(m[2])) return null
  return {
    street_number: m[1], street_name: m[2], street_suffix_type: suffix(m[3]), street_pre_directional_text: null,
    street_post_directional_text: null, unit_identifier: null, route_number: null, city_name: city,
    state_code: state, country_code: 'US', postal_code: zip.slice(0,5), plus_four_postal_code: zip.slice(6) || null,
  }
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
