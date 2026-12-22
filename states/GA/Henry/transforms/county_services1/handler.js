const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const suffixes = 'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(' ')

function addressFor(number, name, type) {
  const suffix = suffixes.find(x => x.toUpperCase() === type)
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
      /\b(?:UNK|UNKNOWN|UNKN|NO NAME|NONAME|NO STREET|UNASSIGNED|UNNAMED|UNAVAILABLE|VACANT|PENDING|TBD|NONE|NULL|NO ADDRESS|NOT ASSIGNED|NOT AVAILABLE|N A|NA|TBA|UNDETERMINED|UNADDRESSED|UNDEFINED|LOT|UNIT|APT|SUITE|STE)\b/.test(name) ||
      !/[A-Z]/.test(name) || /^(?:X+|T\.?B\.?D\.?|N\.?A\.?)$/.test(name) || !suffix)
    throw invalidSourceRecord;
  return {
    street_number: number, street_name: name, street_suffix_type: suffix,
    street_pre_directional_text: null, street_post_directional_text: null, unit_identifier: null,
    city_name: null, postal_code: null, plus_four_postal_code: null, route_number: null,
    county_name: 'Henry', state_code: 'GA', country_code: 'US',
  }
}

async function evidence({ input, writeJson, writeRelationship }, capture) {
  const link = (type, from, to) => writeRelationship({ type, name: type + '_' + from + '_' + to, from, to })
  const cite = async (name, type = name) => link(type + '_has_source_http_request', name, 'source_http_request')
  await writeJson('source_http_request', capture.request)
  if (input.capture_documents)
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents[capture.name])
  return { link, cite }
}

async function parties(writeJson, link, cite, owner) {
  const names = /\b(?:LLC|INC|CORP|LTD|TRUST)\b/i.test(owner) ? [owner] : owner.split(/\s+&\s+/)
  for (let i = 0; i < names.length; i++) {
    const raw = clean(names[i])
    const org = /\b(LLC|INC|CORP|LP|LTD|TRUST|BANK|COMPANY|CHURCH|AUTHORITY)\b/i.test(raw)
    const type = org ? 'company' : 'person'
    const name = type + '_' + (i + 1)
    if (org) await writeJson(name, { name: raw, sunbiz_document_number: null })
    else {
      const parts = raw.toUpperCase().replace(/[.,]/g, '').split(' ')
      // Omit only the uncertain owner. Its original spelling remains in the capture.
      if (parts.some(p => !/^[A-Z]+(?:['-][A-Z]+)*$/.test(p))) continue
      const title = p => p.toLowerCase().replace(/(^|[-'])[a-z]/g, m => m.toUpperCase())
      const suffix = /^(JR|SR|II|III|IV)$/.test(parts.at(-1)) ? parts.pop() : null
      if (parts.length < 2) continue
      const surname = parts.shift()
      await writeJson(name, {
        first_name: title(parts.shift()), middle_name: parts.map(title).join(' ') || null, last_name: title(surname),
        suffix_name: ({ JR: 'Jr.', SR: 'Sr.' })[suffix] || suffix, prefix_name: null, birth_date: null,
        us_citizenship_status: null, veteran_status: null,
      })
    }
    await link(type + '_has_property', name, 'property')
    await cite(name, type)
  }
}

async function mapPreparedRecord(helpers) {
  const { input, writeJson, readCapture } = helpers
  const [capture, extra] = input.captures.captures
  const gis = JSON.parse(await readCapture('county'))
  const feature = gis.features?.[0]
  const a = feature?.attributes
  const id = a?.PARCEL_ID
  const where = capture?.request?.multiValueQueryString?.where
  if (extra || capture?.name !== 'county' || capture.request.url !== 'https://services1.arcgis.com/W8nsWsU3ZKxVPuk7/arcgis/rest/services/HenryCountyParcels/FeatureServer/0/query' ||
      gis.error || gis.exceededTransferLimit || gis.features?.length !== 1 ||
      typeof id !== 'string' || !/^[A-Z0-9]{3}[A-Z0-9-][0-9]{8}$/.test(id) ||
      where?.length !== 1 || where[0] !== "PARCEL_ID='" + id + "'")
    throw invalidSourceRecord;
  const number = clean(a.STREET_NUM), name = clean(a.STREET_NAME), type = clean(a.STREET_TYPE)
  if (clean(a.UNIT) || clean(a.STREET_ADDRESS) !== [number, name, type].join(' '))
    throw invalidSourceRecord;
  const address = addressFor(number, name, type)
  const property = {
    parcel_identifier: id, property_type: 'LandParcel', subdivision: clean(a.SUBDIVISION_NAME) || null,
    property_legal_description_text: [
      clean(a.LOT_NUM) && 'Lot ' + clean(a.LOT_NUM), clean(a.PHASE) && 'Phase ' + clean(a.PHASE),
      clean(a.LANDLOT) && 'Land Lot ' + clean(a.LANDLOT), clean(a.DISTRICT) && 'District ' + clean(a.DISTRICT),
      clean(a.SUBDIVISION_NAME),
    ].filter(Boolean).join(', ') || null,
  }
  for (const [field, key] of [['BldgActualYearBuilt', 'property_structure_built_year'], ['BldgEYB', 'property_effective_built_year']]) {
    if (Number.isFinite(a[field]) && a[field] !== 0) property[key] = new Date(a[field]).getUTCFullYear()
  }
  if (/^R[0-9]/.test(a.LAND_USE_CODE)) property.property_usage_type = 'Residential'
  const { link, cite } = await evidence(helpers, capture)
  await writeJson('normalized_address', address)
  await writeJson('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  await cite('property')
  await writeJson('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await cite('parcel')
  await cite('normalized_address')
  const location = { lot: clean(a.LOT_NUM) || null, township: null, section: null, block: null, range: null }
  const rings = feature.geometry?.rings
  if (rings?.length === 1 && gis.spatialReference?.wkid === 4326) {
    // The area centroid uses the projected-to-WGS84 parcel polygon.
    let weight = 0, x = 0, y = 0
    const ring = rings[0]
    const [lon, lat] = ring[0]
    for (let i = 1; i < ring.length; i++) {
      const ax = ring[i - 1][0] - lon, ay = ring[i - 1][1] - lat
      const bx = ring[i][0] - lon, by = ring[i][1] - lat
      const w = ax * by - bx * ay
      weight += w
      x += (ax + bx) * w
      y += (ay + by) * w
    }
    if (weight) {
      location.longitude = Number((lon + x / (3 * weight)).toFixed(7))
      location.latitude = Number((lat + y / (3 * weight)).toFixed(7))
    }
    await writeJson('geometry', { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
    await cite('geometry')
  }
  await writeJson('location', location)
  await link('property_has_location', 'property', 'location')
  await cite('location')
  // The layer stores Shape__Area in square feet (native EPSG:2240).
  // ACRES is truncated to whole acres, including zero for smaller lots.
  const acres = a.Shape__Area > 0 ? a.Shape__Area / 43560 : null
  if (Number.isFinite(acres) && acres > 0) {
    await writeJson('lot', {
      lot_size_acre: acres, lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null, lot_width_feet: null, landscaping_features: null, view: null, fencing_type: null,
      fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
    await cite('lot')
  }
  const owner = clean(a.OWNER_NAME)
  if (owner && !/^(?:UNKNOWN|NONE|N\/A|REDACTED|NOT AVAILABLE)$/i.test(owner)) await parties(writeJson, link, cite, owner)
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
