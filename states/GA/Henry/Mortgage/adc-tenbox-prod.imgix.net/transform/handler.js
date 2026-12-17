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

function dateOf(value) {
  if (!value) return null
  const words = value.match(/^([A-Za-z]+) (\d{1,2}), (\d{4})$/)
  const numeric = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  const month = numeric ? Number(numeric[1]) :
    'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(' ').indexOf(words[1].toUpperCase()) + 1
  const [, , day, year] = numeric || words
  const iso = year + '-' + String(month).padStart(2, '0') + '-' + day.padStart(2, '0')
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid notice date')
  return iso
}

// Parse the original security deed clause, excluding assignment and auction details.
function securityDeed(text, { id, line, r, address }) {
  if ((text.match(/NOTICE OF (?:FORECLOSURE )?SALE UNDER POWER/gi) || []).length !== 1)
    throw Error('Require a single notice of sale')
  if ((text.match(/Security Deed (?:given by|from|dated) /gi) || []).length !== 1)
    throw Error('Ambiguous security deed')
  const sites = [...text.matchAll(/(?:commonly known as|property address:|being known as|having an address of)\s*((\d+ [^,]{1,70}),\s*([a-z .'-]+),\s*(?:GA|GEORGIA)\s+(?:-\s*)?(\d{5}))\b/gi)]
  const references = text.match(/(?:commonly known as|property address:|being known as|having an address of)\s+\d+/gi) || []
  if (!sites.length || references.length !== sites.length || sites.some(([, , road, city, zip]) => street(road) !== street(line) ||
      clean(city).toUpperCase() !== address.city_name || zip !== address.postal_code))
    throw Error('Collateral address mismatch')
  const legal = text.match(/LAND LOT (\d+)(?: OF THE|,) (\d+)(?:TH|RD|ST|ND) (?:LAND )?DISTRICT/i)
  if (!legal || legal[1] !== clean(r.LANDLOT_1) || 'District ' + legal[2] !== clean(r.LANDDISTRI))
    throw Error('Land lot or district mismatch')
  for (const m of text.matchAll(/(?:parcel (?:identification number|id|no\.?|number)|tax id|apn)\s*[:#]?\s*([A-Z0-9-]+)/gi))
    if (m[1] !== id) throw Error('Printed parcel conflict')
  const record = text.match(/Security Deed (.{1,550}?)recorded (?:on )?(?:([A-Za-z]+ \d{1,2}, \d{4}),? )?in Deed Book (\d+)(?:,| at)? Page (\d+(?:-\d+)?), Henry County, Georgia Records/i)
  if (!record) throw Error('No Henry security deed book and page')
  const [, clause, recorded, book, page] = record
  const first = clause.match(/^(?:given by|from) (.+?) to (.+?),? dated (.+?)(?:,? and|,)? $/i)
  const second = clause.match(/^dated (.+?), from (.+?) to (.+?), $/i)
  if (!first && !second) throw Error('Unknown security deed parties')
  const borrowers = (first ? first[1] : second[2]).split(/\s+and\s+/i)
  const lender = (first ? first[2] : second[3]).split(/as nominee for /i).at(-1).replace(/,? its successors and assigns$/i, '')
  const signed = dateOf(first ? first[3] : second[1])
  const recording = dateOf(recorded)
  if (recording && recording < signed) throw Error('Inconsistent deed dates')
  const note = text.slice(record.index + record[0].length).match(/secure a Note( of even date| dated [A-Za-z]+ \d{1,2}, \d{4},)? in the (?:original principal )?amount of [^$]{0,135}\$\s*([0-9,]+\.\d{2})/i)
  if (!note) throw Error('Missing original note amount')
  const amount = Number(note[2].replace(/,/g, ''))
  if (!(amount > 0)) throw Error('Invalid original principal')
  const noteDate = !note[1] ? null : /even date/i.test(note[1]) ? signed : dateOf(note[1].slice(7, -1))
  return { borrowers, book, page, loan: {
    loan_identifier: '13151:' + book + '-' + page.split('-')[0],
    lender_name: lender, borrower_count: borrowers.length, recording_date: recording,
    loan_amount: amount, note_amount: amount, note_date: noteDate,
    property_address_as_written: sites[0][1], loan_closing_date: null, end_date: null,
    lien_priority_type: null, mortgage_type: null, loan_purpose_type: null, note_rate_percent: null,
    occupancy: null, prepayment_penalty_indicator: null, mers_mortgage_identification_number: null,
    loan_term_months: null, interest_rate_type: null, trustee_name: null,
    condominium_rider_indicator: null, planned_unit_development_rider_indicator: null,
  } }
}

export async function handler(helpers) {
  const { writeJson, readCaptureBytes, ocr } = helpers
  const ctx = await context(helpers)
  const { link, cite, id } = ctx
  const text = clean(ocr(readCaptureBytes('notice')).join(' '))
  const { borrowers, book, page, loan } = securityDeed(text, ctx)
  await writeJson('loan', loan)
  await writeJson('deed', { deed_type: 'Security Deed', book, page })
  await writeJson('parcel', { parcel_identifier: id })
  await link('loan_has_deed', 'loan', 'deed')
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('loan_has_address', 'loan', 'normalized_address')
  await cite('situs', 'parcel')
  for (const entity of ['loan', 'deed', 'normalized_address']) await cite('notice', entity)
  await parties(writeJson, link, cite, 'notice', borrowers, 'loan', false)
}
