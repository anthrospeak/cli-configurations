const suffixes = new Map(
  'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'
    .split(' ')
    .map((x) => [x.toUpperCase(), x]),
)
function address(raw) {
  const line = raw?.trim().toUpperCase().replace(/\s+/g, ' ')
  const m =
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:# *|(?:UNIT|APT|STE|SPACE|SPC|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (
    !m ||
    /\b(?:UNKNOWN|UNK|NO SITUS|NOT AVAILABLE|TO BE DETERMINED|NULL|NO ADDRESS|NONE|NOT ASSIGNED|UNASSIGNED|UNNAMED|TBD|VACANT|UNDETERMINED|N\/A|P\.?O\.? BOX)\b/.test(
      line,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(m[2]) ||
    /\b(?:UNIT|APT|SUITE|STE|SPC|SPACE|BLDG|LOT|PMB|TRLR)\b/.test(m[2])
  )
    throw invalidSourceRecord;
  const parts = m[2].split(' ')
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.get(parts.pop())
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  if (
    !suffix ||
    /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(parts.join(' ')) ||
    !/[A-Z]/.test(parts.join(' ')) ||
    parts.slice(0, -1).some((x, i) => suffixes.has(x) && /^\d/.test(parts[i + 1]))
  )
    throw Error('Unresolved street or unit')
  return {
    street_number: m[1],
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'AZ',
    county_name: 'Mohave',
    country_code: 'US',
  }
}
function amount(value) {
  if (!/^\$(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?$/.test(value)) throw Error('Invalid dollar amount')
  return Number(value.replace(/[$,]/g, ''))
}
// Only the Treasurer's 2026 tax statement layout. No account lookup or Assessor data.
function readStatement(text, pin) {
  const one = (re) => {
    const hits = [...text.matchAll(re)]
    if (hits.length !== 1) throw Error('Missing or ambiguous tax statement field: ' + re.source)
    return hits[0]
  }
  one(/^MOHAVE COUNTY PROPERTY TAX STATEMENT 2026$/gm)
  if (one(/^Parcel Number: (\S+)$/gm)[1] !== pin) throw invalidSourceRecord;
  const raw = one(/^Situs Address: LESS: State Aid: [^\n]+\n(.+?) LESS: Prepay: /gm)[1]
  // Read only a locality actually printed after the street on the Situs Address line.
  const city =
    / (BULLHEAD CITY|LAKE HAVASU CITY|KINGMAN|WIKIEUP|YUCCA|GOLDEN VALLEY|DOLAN SPRINGS|MOHAVE VALLEY|FORT MOHAVE|MEADVIEW|CHLORIDE|LITTLEFIELD|BEAVER DAM|COLORADO CITY|HACKBERRY|TOPOCK|PEACH SPRINGS|VALENTINE|WHITE HILLS|GOLDEN SHORES)$/.exec(
      raw,
    )
  const site = address(city ? raw.slice(0, city.index) : raw)
  if (city) site.city_name = city[1]
  const survey = one(/^Section: (\d{1,2}) Township: (\d+N) Range: (\d+W) /gm)
  const location = { section: survey[1], township: survey[2], range: survey[3], block: null }
  const taxable = amount(one(/^2026 Taxable Value: (\$[\d,]+\.\d{2})$/gm)[1])
  const rate = Number(one(/^Tax Rate Per \$100 Taxable Value: (\d+\.\d{4})$/gm)[1])
  const total = amount(one(/\bTotal Tax: (\$[\d,]+\.\d{2})$/gm)[1])
  // District lines are individually rounded and the public rate is rounded to four decimals.
  if (Math.abs((taxable * rate) / 100 - total) > 0.05 + taxable * 0.0000005)
    throw Error('Taxable value and tax rate disagree with tax')
  return { site, location, taxable, rate, total }
}
async function mapPreparedRecord({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const docs = input.captures.captures,
    request = docs[0]?.request
  const id = /^https:\/\/taxstatement\.mohave\.gov\/2026\/(\d{8}[A-Z]?)$/.exec(request?.url)?.[1]
  if (
    !id ||
    docs.length !== 1 ||
    docs[0].name !== 'statement' ||
    docs[0].type !== 'pdf' ||
    request.method !== 'GET' ||
    Object.keys(request).length !== 2 ||
    !input.capture_documents?.statement
  )
    throw invalidSourceRecord;
  const pages = ocr(readCaptureBytes('statement'), { engines: true })
  if (pages.length !== 2) throw Error('Unexpected tax statement length')
  const stubs = [...pages[1].vision.toUpperCase().matchAll(/^PARCEL NUMBER\n(\S+)$/gm)]
  if (stubs.length !== 2 || stubs.some((x) => x[1] !== id))
    throw invalidSourceRecord;
  const { vision, livetext } = pages[0]
  if (!vision || !livetext)
    throw Error('Both Vision and Live Text are required to corroborate the statement')
  const facts = readStatement(vision, id)
  if (JSON.stringify(facts) !== JSON.stringify(readStatement(livetext, id)))
    throw invalidSourceRecord;
  const { site, location, taxable, rate, total } = facts
  const table = vision.split(/^Key Taxing Authority 2025 Taxes 2026 Taxes /m)
  const totals = table[1]?.match(/^TOTAL (\$[\d,]+\.\d{2}) (\$[\d,]+\.\d{2}) 100%$/m)
  if (table.length !== 2 || !totals || amount(totals[2]) !== total)
    throw invalidSourceRecord;
  const prior = amount(totals[1])
  const lines = [
    ...table[1]
      .slice(0, totals.index)
      .matchAll(
        /\b([A-Z]{2}) (?:• )?([A-Z][A-Z0-9 #&.-]+?) (\$[\d,]+\.\d{2}) (\$[\d,]+\.\d{2}) [\d.]+%/g,
      ),
  ]
  if (
    !lines.some((x) => x[2] === 'MOHAVE COUNTY') ||
    [prior, total].some(
      (v, i) => Math.abs(lines.reduce((sum, r) => sum + amount(r[i + 3]), 0) - v) > 0.005,
    )
  )
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function entity(type, data, key = type) {
    await writeJson(key, data)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.statement,
  )
  await entity('property', property)
  await entity('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await entity('location', location)
  await link('property_has_location', 'property', 'location')
  await entity('file', {
    name: 'Mohave County 2026 property tax statement ' + id,
    original_url: request.url,
  })
  await link('property_has_file', 'property', 'file')
  for (const year of [2025, 2026]) {
    const tax = {
      tax_year: year,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      yearly_tax_amount: year === 2026 ? total : prior,
    }
    if (year === 2026) {
      tax.property_taxable_value_amount = taxable
      tax.millage_rate = Number((rate * 10).toFixed(3))
    }
    const key = 'tax_' + year
    await entity('tax', tax, key)
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
  }
  for (const [i, name] of [...new Set(lines.map((x) => x[2]))].entries()) {
    // Aid and fund rows contribute to totals but do not identify separate authorities.
    if (/ (?:AID|FUND)$/.test(name)) continue
    const key = 'tax_authority_' + i
    const cat =
      name === 'MOHAVE COUNTY'
        ? 'County'
        : /\bSD #\d+$/.test(name)
          ? 'School District'
          : /LIBRARY DISTRICT$/.test(name)
            ? 'Library District'
            : /COMMUNITY COLLEGE$/.test(name)
              ? 'Community College District'
              : null
    await entity(
      'tax_authority',
      { authority_name: name, authority_account_identifier: null, authority_category: cat },
      key,
    )
    if (cat === 'County') {
      await link('property_has_tax_authority', 'property', key)
      await link('tax_has_authority', 'tax_2026', key)
    }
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
