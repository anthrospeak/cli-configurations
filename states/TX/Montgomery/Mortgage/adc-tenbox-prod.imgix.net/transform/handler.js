function clean(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
}
function address(line, mail = false) {
  if (!clean(line)) throw Error('No situs available')
  const m =
    /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9 .'-]+?) ([A-Z]+)(?: ([NS][EW]?|[EW]))?(?: ((?:APT|UNIT|STE|PMB|#) ?[A-Z0-9-]+))?, ([A-Z '-]+) ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
      clean(line),
    )
  const suffixes =
    'Ave Blvd Bnd Br Cir Ct Cv Dr Fwy Grn Hwy Ln Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Sq St Ter Trce Trl Way Xing'.split(
      ' ',
    )
  const suffix = suffixes.find((x) => x.toUpperCase() === m?.[4])
  if (!m || !suffix || /\b(?:APT|UNIT|STE|PMB|[NS][EW]?|[EW])\b/.test(m[3]) || (!mail && m[8] !== 'TX'))
    throw Error('Ambiguous address')
  return {
    country_code: 'US',
    ...(!mail && { county_name: 'Montgomery' }),
    state_code: m[8],
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    postal_code: m[9],
    plus_four_postal_code: m[10] || null,
    route_number: null,
  }
}
function person(first, middle, last, suffix) {
  const title = (x) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  return {
    first_name: title(first),
    middle_name: middle ? title(middle) : null,
    last_name: title(last),
    suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix || null,
    prefix_name: null,
    birth_date: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}
export const config = { timeoutMs: 180000 }

function date(text) {
  const words = /^([A-Z]+) (\d{1,2}), (\d{4})$/.exec(clean(text))
  const parts = words
    ? [
        null,
        1 +
          'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'
            .split(' ')
            .indexOf(words[1]),
        words[2],
        words[3],
      ]
    : /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text)
  if (!parts) throw Error('Invalid security instrument date')
  const iso = parts[3] + '-' + String(parts[1]).padStart(2, '0') + '-' + parts[2].padStart(2, '0')
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid security instrument date')
  return iso
}
function confirmPlat(text, cad) {
  const parcels = [
    ...text.matchAll(
      /\bLOT (?:[A-Z-]+ \()?(\d+)\)?, (?:IN )?BLOCK (?:[A-Z-]+ \()?(\d+)\)?,? (?:OF )?([A-Z0-9 ,.'-]+?), A SUBDIVISION\b/gi,
    ),
  ]
  if (parcels.length !== 1 || !/\bMontgomery County, Texas\b/i.test(text))
    throw Error('Expected one Montgomery plat')
  const [, lot, block, plat] = parcels[0]
  const words = 'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE'.split(' ')
  const normalize = (v) =>
    clean(v)
      .replace(/,/g, '')
      .replace(
        / SEC(?:TION)?\.? ([A-Z]+|\d+)$/,
        (_, n) => ' ' + (/^\d+$/.test(n) ? Number(n) : words.indexOf(n)),
      )
      .replace(/ 0+(\d+)$/, ' $1')
  const desc = /^(?:S\d+ - )?([^,]+), BLOCK (\d+), LOT (\d+)$/i.exec(cad.legalDescription)
  if ((text.match(/\bLOT\s+(?:\d+|[A-Z-]+\s+\(\d+\))/gi) || []).length !== 1)
    throw Error('Multiple lots in notice')
  if (
    !desc ||
    normalize(desc[1]) !== normalize(plat) ||
    Number(desc[2]) !== Number(block) ||
    Number(desc[3]) !== Number(lot) ||
    Number(lot) !== Number(cad.lot) ||
    Number(block) !== Number(cad.block)
  )
    throw Error('Collateral plat, block or lot mismatch')
}
function street(value) {
  const suffix = {
    DRIVE: 'DR',
    COURT: 'CT',
    LANE: 'LN',
    ROAD: 'RD',
    TRAIL: 'TRL',
    STREET: 'ST',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    AVENUE: 'AVE',
    PLACE: 'PL',
  }
  return clean(value)
    .replace(/[,.]/g, '')
    .split(' ')
    .map((w) => suffix[w] || w)
    .join(' ')
}
function grantors(names) {
  if (!names) throw Error('Grantor field missing')
  if (/^[A-Z0-9 .&'-]+,? (LLC|LTD|INC|LP|CORP)$/i.test(names))
    return [['company', { name: names, sunbiz_document_number: null }]]
  const list = clean(names)
    .replace(/, (?:AN? )?(?:UNMARRIED|SINGLE|MARRIED) (?:MAN|WOMAN|PERSON)/g, '')
    .replace(/,? JOINED HEREIN (?:PRO FORMA WITH|BY) (?:HIS|HER) SPOUSE,? /g, ' AND ')
    .split(/,? AND /)
  return list.map((name) => {
    const m = /^([A-Z'-]+)(?: ([A-Z '-]+))? ([A-Z'-]+)$/.exec(name)
    if (!m) throw Error('Ambiguous grantor')
    return ['person', person(m[1], m[2], m[3])]
  })
}
// Restrict extraction to the security instrument recital. A posting stamp,
// substitute trustee appointment or scheduled sale is not a recording.
function notice(pages, expected, cad) {
  const raw = pages.map((p) => p.vision || p.tesseract).join('\n')
  const text = raw.replace(/\s+/g, ' ').trim()
  if (
    (text.match(/\bNOTICE OF (?:\[?SUBSTITUTE\]? )?TRUSTEE['’]S SALE\b/gi) || []).length !== 1 ||
    /\bLOAN MODIFICATION\b/i.test(text)
  )
    throw Error('Expected one unmodified notice')
  confirmPlat(text, cad)
  let number, dated, recorded, written, names, lender, trustee, noteDate
  const info =
    /Deed of Trust Information: Date: ([A-Za-z]+ \d{1,2}, \d{4}) Grantor\(s\): (.+?) Original (.+?) Original Principal: \$[\d,.]+ Recording (\d{10}) Information: Property County: Montgomery\b/i.exec(
      text,
    )
  const file =
    /Deed of Trust dated ([\d/]+) and recorded in the office of the County Clerk of Montgomery County, Texas, recorded on ([\d/]+) under County Clerk['’]s File No\.? (\d{10})\b/i.exec(
      text,
    )
  const recital =
    /Deed of Trust recorded on ([A-Z]+ \d{1,2}, \d{4}) as Document No\. (\d{10}) in Montgomery County, Texas/i.exec(
      text,
    )
  const lien =
    /instrument to be foreclosed is the Deed of Trust or Contract Lien dated ([A-Z]+ \d{1,2}, \d{4}) and recorded as Instrument Number (\d{10}), real property records of Montgomery County, Texas/i.exec(
      text,
    )
  if ([info, file, recital, lien].filter(Boolean).length !== 1)
    throw Error('Ambiguous security instrument')
  if (info) {
    dated = info[1]
    number = info[4]
    names = info[2]
    lender = /nominee for (.+)$/i.exec(info[3].replace(/Mortgagee: /i, ''))?.[1]?.replace(/ -$/, '')
    written = /Property Address: (.+? TX \d{5}) MORTGAGE SERVICING INFORMATION/i.exec(text)?.[1]
  } else if (file) {
    dated = file[1]
    recorded = date(file[2])
    number = file[3]
    written = /Commonly known as: (.+? TX \d{5})\b/i.exec(text)?.[1]
    names = /Grantor\(s\): (.+?) Original Trustee:/i.exec(text)?.[1]
    trustee = /Original Trustee: (.+?) Substitute Trustee:/i.exec(text)?.[1]
    lender = /Original Mortgagee: .+?nominee for (.+?), its successors/i.exec(text)?.[1]
  } else if (recital) {
    const parties =
      /WHEREAS, on ([A-Z]+ \d{1,2}, \d{4}), (.+?) as Grantor\/Borrower, executed and delivered that certain Deed of Trust in favor of (.+?) as Trustee,/i.exec(
        text,
      )
    dated = parties?.[1]
    names = parties?.[2]
    trustee = parties?.[3]
    recorded = date(recital[1])
    number = recital[2]
    lender = /as nominee for (.+?), its successors and assigns, as original Beneficiary/i.exec(text)?.[1]
    if (/Promissory Note of even date therewith/i.test(text)) noteDate = date(dated)
    // No street in this form. Require the actual PID AND formatted tax account
    // beside the APN plus the independent exhibit A plat above.
    const apn = /APN \d+ AKA (\d{4}-\d{2}-\d{5}) \|\| (\d+) \|\|/i.exec(text)
    if (
      !apn ||
      apn[1] !== cad.geoID ||
      apn[2] !== String(cad.pid) ||
      /Property Address:|Commonly known as:/i.test(text)
    )
      throw Error('APN or parcel mismatch')
  } else {
    if (!/under and by virtue of said Deed of Trust/i.test(text)) throw Error('Unconfirmed trust deed')
    dated = lien[1]
    number = lien[2]
    names = /Contract Lien executed by (.+?), securing the payment/i.exec(text)?.[1]
    // This template repeats the collateral in each page header.
    const headers = [...raw.matchAll(/^(\d+ [A-Z0-9 .'-]+\n[A-Z '-]+[,.] TX \d{5})\b/gim)]
    if (headers.length !== pages.length || headers.some((h) => street(h[1]) !== street(cad.fullSitus)))
      throw Error('Inconsistent notice headers')
    written = headers[0][1].replace('\n', ' ').replace('. TX', ', TX')
    lender = /promissory note\. (.+?) is the current mortgagee of the note/i
      .exec(text)?.[1]
      ?.replace(/\. Inc\. /, ', Inc. ')
  }
  if (
    (text.match(/\b(?:Property Address|Commonly known as):/gi) || []).length !== (info || file ? 1 : 0)
  )
    throw Error('Conflicting collateral addresses')
  if (!recital && (!written || street(written) !== street(cad.fullSitus)))
    throw Error('Notice address differs from parcel situs')
  const executed = date(dated)
  if (
    number !== expected ||
    executed.slice(0, 4) > number.slice(0, 4) ||
    (recorded && (recorded < executed || recorded.slice(0, 4) !== number.slice(0, 4)))
  )
    throw Error('Security instrument or date mismatch')
  // Require original principal, never an unpaid balance. Check all available OCR readings.
  const amounts = new Set()
  for (const page of pages)
    for (const reading of Object.values(page)) {
      for (const m of clean(reading).matchAll(
        /\b(?:ORIGINAL PRINCIPAL(?::| AMOUNT OF)|PROMISSORY NOTE OF EVEN DATE THEREWITH IN THE ORIGINAL AMOUNT OF) \$([0-9]{1,3}(?:,\d{3})*|[0-9]+)\.(\d\d)\b/g,
      ))
        amounts.add(Number(m[1].replace(/,/g, '') + '.' + m[2]))
    }
  if (amounts.size !== 1 || !lender) throw Error('Missing or conflicting original principal or lender')
  const principal = [...amounts][0]
  if (!(principal > 0)) throw Error('Invalid principal')
  return {
    parties: grantors(names),
    fields: {
      loan_identifier: '48339:' + number,
      recording_date: recorded || null,
      property_address_as_written: written || null,
      lender_name: lender,
      trustee_name: trustee || null,
      loan_amount: principal,
      note_amount: recital || file ? principal : null,
      note_date: noteDate || null,
    },
  }
}

export async function handler({
  input,
  readCapture,
  writeJson,
  writeRelationship,
  ocr,
  readCaptureBytes,
}) {
  const captures = input.captures.captures
  const requests = Object.create(null)
  const refs = Object.create(null)
  let sequence = 0
  const link = (type, from, to) =>
    writeRelationship({ name: 'relationship_' + ++sequence, type, from, to })
  for (const entry of captures) {
    const { name, request } = entry
    if (requests[name]) throw Error('Duplicate capture')
    requests[name] = request
    const ref = 'source_http_request_' + sequence
    await writeJson(ref, request)
    const doc = input.capture_documents?.[name]
    if (!doc) throw Error('Use --embed-captures')
    await link('source_http_request_has_source_document', ref, doc)
    refs[name] = ref
  }
  const source = (type, key, cap) => link(type + '_has_source_http_request', key, refs[cap])
  async function emit(type, key, record, ...sources) {
    await writeJson(key, record)
    for (const cap of sources) await source(type, key, cap)
  }
  const layer = JSON.parse(await readCapture('gis'))
  const f = layer.features?.[0]?.attributes
  const id = String(f?.pid)
  if (
    layer.features?.length !== 1 ||
    layer.exceededTransferLimit ||
    !/^\d+$/.test(id) ||
    String(f.PIN) !== id ||
    requests.gis.multiValueQueryString.where[0] !== 'pid=' + id ||
    requests.gis.url !==
      'https://services1.arcgis.com/PRoAPGnMSUqvTrzq/arcgis/rest/services/Tax_Parcel_view/FeatureServer/0/query'
  )
    throw Error('Invalid or mismatched GIS parcel')
  const situs = address(f.situs)
  const { results: roll, totalProperty } = JSON.parse(await readCapture('roll'))
  if (totalProperty?.propertyCount !== roll?.length) throw Error('Incomplete property roll')
  if (
    requests.roll.url !== 'https://prod-container.trueprodigyapi.com/public/property/search' ||
    requests.roll.json.pid.value !== id ||
    !roll.length ||
    roll.some(
      (x) => String(x.pid) !== id || x.webSuppression || x.confidential || !/^\d{4}$/.test(x.pYear),
    )
  )
    throw Error('Inconsistent roll')
  const owners = roll.filter((x) => Number(x.pYear) === Number(f.pYear))
  if (!owners.length) throw Error('GIS year missing from MCAD')
  const current = owners[0]
  // A reused property ID must not import another parcel's history.
  // Earlier rolls may omit the subdivision index prefix that MCAD now displays.
  const platText = (v) => clean(v).replace(/^S\d+ - /, '')
  if (
    roll.some(
      (x) =>
        x.geoID !== current.geoID ||
        platText(x.legalDescription) !== platText(current.legalDescription) ||
        (x.fullSitus && clean(x.fullSitus) !== clean(current.fullSitus)),
    )
  )
    throw Error('Historical parcel or situs changed')
  for (const x of owners) {
    if (
      x.state !== 'TX' ||
      clean(x.city) !== situs.city_name ||
      String(x.zip) !== [situs.postal_code, situs.plus_four_postal_code].filter(Boolean).join('-') ||
      clean(x.streetPrefix) !== clean(situs.street_pre_directional_text) ||
      !x.primarySitus ||
      x.inactive ||
      clean(x.fullSitus).replace(/,/g, '') !== clean(f.situs).replace(/,/g, '') ||
      clean(x.legalDescription) !== clean(f.legalDescription) ||
      clean(x.lot) !== clean(f.Lot) ||
      clean(x.block) !== clean(f.Block) ||
      x.geoID !== current.geoID ||
      x.streetNum !== situs.street_number ||
      clean(x.streetName) !== situs.street_name ||
      clean(x.streetSuffix) !== clean(situs.street_suffix_type) ||
      clean(x.streetSecondary) !== clean(situs.unit_identifier) ||
      x.condoUnit ||
      x.mhSpaceNum
    )
      throw Error('MCAD and GIS parcel details disagree')
  }
  await emit('normalized_address', 'normalized_address', situs, 'gis', 'roll')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'gis')
  const notices = captures.filter((x) => x.name.startsWith('notice-'))
  if (
    notices.length !== 1 ||
    !/^https:\/\/adc-tenbox-prod\.imgix\.net\/resi\/propertyDocuments\/\d+\/NOTICE_OF_SALE\/[A-F0-9]{32}\.v\d+\.pdf$/.test(
      notices[0].request.url,
    )
  )
    throw Error('Expected one trustee sale PDF')
  const name = notices[0].name
  const instrument = name.slice(7)
  const result = notice(ocr(readCaptureBytes(name), { engines: true }), instrument, current)
  await emit(
    'loan',
    'loan',
    {
      borrower_count: null,
      end_date: null,
      lien_priority_type: null,
      loan_closing_date: null,
      loan_purpose_type: null,
      mortgage_type: null,
      note_rate_percent: null,
      occupancy: null,
      prepayment_penalty_indicator: null,
      mers_mortgage_identification_number: null,
      loan_term_months: null,
      interest_rate_type: null,
      condominium_rider_indicator: null,
      planned_unit_development_rider_indicator: null,
      ...result.fields,
    },
    name,
  )
  await emit('deed', 'deed', { deed_type: 'Deed of Trust', instrument_number: instrument }, name)
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  await link('parcel_has_loan', 'parcel', 'loan')
  if (result.fields.property_address_as_written)
    await source('normalized_address', 'normalized_address', name)
  else await source('parcel', 'parcel', name)
  // A grantor may have joined only to convey a spousal interest. Do not infer
  // borrower_count, occupancy, closing date or the present state of the lien.
  for (const [i, [type, data]] of result.parties.entries()) {
    const key = type + '_' + i
    await emit(type, key, data, name)
    await link(type + '_has_loan', key, 'loan')
  }
}
