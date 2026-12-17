const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const suffixes = 'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(' ')
function street(text) {
  const words = clean(text).toUpperCase().replace(/\./g, '').split(' ')
  const aliases = { STREET: 'ST', ROAD: 'RD', DRIVE: 'DR', TRAIL: 'TRL', COVE: 'CV', COURT: 'CT',
    LANE: 'LN', BOULEVARD: 'BLVD', AVENUE: 'AVE', CIRCLE: 'CIR', PARKWAY: 'PKWY', PLACE: 'PL' }
  const last = words.length - 1
  words[last] = aliases[words[last]] || words[last]
  if (words.length > 3) words[1] = ({ N: 'NORTH', S: 'SOUTH', E: 'EAST', W: 'WEST' })[words[1]] || words[1]
  return words.join(' ')
}

async function context({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, name: type + '_' + from + '_' + to, from, to })
  const request = key => input.captures.captures.find(c => c.name === key)?.request
  const sources = new Set()
  async function cite(key, entity, type = entity) {
    const name = 'source_http_request_' + key
    if (!sources.has(key)) {
      await writeJson(name, request(key))
      if (input.capture_documents) await link('source_http_request_has_source_document', name, input.capture_documents[key])
      sources.add(key)
    }
    await link(type + '_has_source_http_request', entity, name)
  }
  const data = JSON.parse(await readCapture('situs'))
  const r = data.features?.[0]?.attributes
  const id = r?.PARCEL_NO
  if (typeof id !== 'string' || !/^[A-Z0-9-]{12}$/.test(id) || data.features.length !== 1 || data.exceededTransferLimit ||
      request('situs').multiValueQueryString.where[0] !== "PARCEL_NO='" + id + "'" ||
      (input.parcel && input.parcel.parcel_identifier !== id) || r.ST !== 'GA')
    throw Error('Situs parcel mismatch')
  const line = [r.HOUSE_NUMB, r.PRE_DIRECT, r.STREETNAME, r.POST_TYPE, r.POST_DIR].map(clean).filter(Boolean).join(' ')
  const seeded = input.address?.unnormalized_address
  if (seeded && street(seeded.split(',')[0]) !== street(line)) throw Error('Seed address conflict')
  const suffix = suffixes.find(x => x.toUpperCase() === clean(r.POST_TYPE))
  if (!r.HOUSE_NUMB || !r.STREETNAME || !r.POSTALCITY || !/^\d{5}$/.test(r.ZIP) || clean(r.UNIT) ||
      street(line) !== street(r.FULLADDRES) || (clean(r.POST_TYPE) && !suffix))
    throw Error('Unsupported or ambiguous Henry County address')
  const address = {
    street_number: clean(r.HOUSE_NUMB), street_name: clean(r.STREETNAME), street_suffix_type: suffix || null,
    street_pre_directional_text: clean(r.PRE_DIRECT) || null, street_post_directional_text: clean(r.POST_DIR) || null,
    route_number: null, unit_identifier: null, city_name: clean(r.POSTALCITY), county_name: 'Henry',
    postal_code: clean(r.ZIP), plus_four_postal_code: null, state_code: 'GA', country_code: 'US',
  }
  await writeJson('normalized_address', address)
  await cite('situs', 'normalized_address')
  const property = {
    parcel_identifier: id, property_type: 'LandParcel', subdivision: clean(r.SUBDIVISIO) || null,
    property_legal_description_text: [r.LANDLOT_1 && 'Land Lot ' + clean(r.LANDLOT_1), clean(r.LANDDISTRI),
      clean(r.SUBDIVISIO)].filter(Boolean).join(', ') || null,
  }
  if (clean(r.ZONING)) property.zoning = clean(r.ZONING)
  async function saveProperty() {
    await writeJson('property', property)
    await link('property_has_address', 'property', 'normalized_address')
    await cite('situs', 'property')
  }
  return { link, cite, id, r, address, line, property, saveProperty, request }
}

async function parties(writeJson, link, cite, key, names, target, surnameFirst) {
  let surname
  for (let i = 0; i < names.length; i++) {
    const raw = clean(names[i])
    const org = /\b(LLC|INC|CORP|LP|LTD|TRUST|BANK|COMPANY|CHURCH|AUTHORITY)\b/i.test(raw)
    const type = org ? 'company' : 'person'
    const name = type + '_' + (i + 1)
    if (org) await writeJson(name, { name: raw, sunbiz_document_number: null })
    else {
      const parts = raw.toUpperCase().replace(/[.,]/g, '').split(' ')
      if (parts.some(p => !/^[A-Z]+(?:['-][A-Z]+)*$/.test(p))) throw Error('Ambiguous party')
      const title = p => p.toLowerCase().replace(/(^|[-'])[a-z]/g, m => m.toUpperCase())
      const suffix = /^(JR|SR|II|III|IV)$/.test(parts.at(-1)) ? parts.pop() : null
      if (surnameFirst && surname && (parts.length === 1 || (parts.length === 2 && parts[1].length === 1)))
        parts.unshift(surname)
      if (parts.length < 2) throw Error('Incomplete party name')
      surname = surnameFirst ? parts.shift() : parts.pop()
      await writeJson(name, {
        first_name: title(parts.shift()), middle_name: parts.map(title).join(' ') || null, last_name: title(surname),
        suffix_name: ({ JR: 'Jr.', SR: 'Sr.' })[suffix] || suffix, prefix_name: null, birth_date: null,
        us_citizenship_status: null, veteran_status: null,
      })
    }
    await link(type + '_has_' + target, name, target)
    await cite(key, name, type)
  }
}

export async function handler(helpers) {
  const { writeJson, readCapture } = helpers
  const { link, cite, id, r, line, property, saveProperty, request } = await context(helpers)
  const gis = JSON.parse(await readCapture('county'))
  const feature = gis.features?.[0]
  const a = feature?.attributes
  if (gis.exceededTransferLimit || gis.features?.length !== 1 || a.PARCEL_ID !== id ||
      request('county').multiValueQueryString.where[0] !== "PARCEL_ID='" + id + "'" ||
      street(a.STREET_ADDRESS) !== street(line)) throw Error('County parcel or situs conflict')
  if (clean(a.LOT_NUM)) property.property_legal_description_text =
    ['Lot ' + clean(a.LOT_NUM), a.PHASE && 'Phase ' + clean(a.PHASE), property.property_legal_description_text].filter(Boolean).join(', ')
  if (Number.isFinite(a.BldgActualYearBuilt)) property.property_structure_built_year = new Date(a.BldgActualYearBuilt).getUTCFullYear()
  if (/^R[0-9]/.test(a.LAND_USE_CODE)) property.property_usage_type = 'Residential'
  await saveProperty()
  await cite('county', 'property')
  await writeJson('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await cite('county', 'parcel')
  await cite('county', 'normalized_address')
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
    await cite('county', 'geometry')
  }
  await writeJson('location', location)
  await link('property_has_location', 'property', 'location')
  await cite('county', 'location')
  if (r.ACREAGE_1 > 0) {
    await writeJson('lot', {
      lot_size_acre: r.ACREAGE_1, lot_area_sqft: Math.round(r.ACREAGE_1 * 43560),
      lot_type: r.ACREAGE_1 > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null, lot_width_feet: null, landscaping_features: null, view: null, fencing_type: null,
      fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
    await cite('situs', 'lot')
  }
  const owner = clean(a.OWNER_NAME)
  if (owner) await parties(writeJson, link, cite, 'county',
    /\b(?:LLC|INC|CORP|LTD|TRUST)\b/i.test(owner) ? [owner] : owner.split(/\s+&\s+/), 'property', true)
}
