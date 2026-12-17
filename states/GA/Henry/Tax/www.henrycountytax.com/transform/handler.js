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

async function evidence({ writeJson }, { r, link, cite, request }, key, title) {
  // Preserve the county's Georgia land lot, explicitly qualified by land district.
  // It need not be the smaller subdivision lot or a PLSS section.
  const lot = clean(r.LANDLOT_1) ? 'Land Lot ' + clean(r.LANDLOT_1) + ', ' + clean(r.LANDDISTRI) : null
  await writeJson('location', { lot, township: null, range: null, section: null, block: null })
  await link('property_has_location', 'property', 'location')
  await cite('situs', 'location')
  await writeJson('file', { original_url: request(key).url, name: title, file_format: 'pdf' })
  await link('property_has_file', 'property', 'file')
  await cite(key, 'file')
}

export async function handler(helpers) {
  const { writeJson, readCaptureBytes, ocr } = helpers
  const ctx = await context(helpers)
  const { link, cite, r, saveProperty } = ctx
  if (r.Venue !== 'Henry County' || r.INCORPORAT !== 'No') throw Error('Unconfirmed tax district')
  // The commissioner updates this file in place. Read the year from the page, never the URL.
  const text = clean(ocr(readCaptureBytes('rates')).join(' '))
  const year = text.match(/\b(20\d\d) MILLAGE RATE\b/i)
  const district = text.split(/County \(Unincorporated\)/i)
  if (!year || district.length !== 2) throw Error('Missing tax rate schedule')
  const block = district[1].split(/Stockbridge|McDonough|Locust Grove|Hampton/i)[0]
  const rates = ['County', 'School M & O', 'School Bonds', 'Water', 'Hospital'].map(label => {
    const match = block.match(new RegExp(label + ' (\\d+\\.\\d{3})', 'i'))
    if (!match) throw Error('Unverified levy for ' + label)
    return Number(match[1].replace('.', ''))
  })
  const total = rates.reduce((a, b) => a + b, 0) / 1000
  if (total <= 0 || !block.includes(total.toFixed(3))) throw Error('Combined millage did not reconcile')
  await saveProperty()
  await evidence(helpers, ctx, 'rates', 'Henry County ' + year[1] + ' millage rate schedule')
  await writeJson('tax', { tax_year: Number(year[1]), millage_rate: total,
    property_building_amount: null, monthly_tax_amount: null, period_start_date: null, period_end_date: null })
  await link('property_has_tax', 'property', 'tax')
  await link('tax_has_file', 'tax', 'file')
  await cite('situs', 'tax')
  await cite('rates', 'tax')
  await writeJson('tax_authority', { authority_name: r.Venue, authority_category: 'County', authority_account_identifier: null })
  await link('property_has_tax_authority', 'property', 'tax_authority')
  await link('tax_has_authority', 'tax', 'tax_authority')
  await cite('situs', 'tax_authority')
  await cite('rates', 'tax_authority')
}
