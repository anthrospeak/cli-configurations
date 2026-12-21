const cardUrl = 'https://pbcpao.gov/Property/Details'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function pcn(v) {
  if (
    typeof v !== 'string' ||
    !/^(?:\d{8}[A-Z0-9]{9}|\d{2}-\d{2}-\d{2}-\d{2}-[A-Z0-9]{2}-[A-Z0-9]{3}-[A-Z0-9]{4})$/.test(v)
  )
    throw Error('Expected a Palm Beach PCN as text')
  return v.replace(/-/g, '')
}
function parseCard(html, id) {
  const records = [...html.matchAll(/\bvar model\s*=\s*(\{[^\r\n]+\})\s*;/g)]
  if (records.length !== 1) throw Error('Expected one public PAO assessment')
  const model = JSON.parse(records[0][1])
  const d = model.propertyDetail
  if (d?.PCN !== id || pcn(d.FormattedPCN) !== id || d.ConfidentialFlag !== 'N')
    throw invalidSourceRecord;
  // The page prints the card header separately from the serialized detail tables.
  function label(key) {
    const pattern = new RegExp('<span id="MainContent_lbl' + key + '">([^<]*)</span>', 'g')
    const header = html.slice(html.indexOf('<span id="MainContent_lblLocation"')).split('</table>')[0]
    const values = [...header.matchAll(pattern)]
    if (values.length !== 1) throw Error('Missing or duplicate card label ' + key)
    return clean(
      values[0][1]
        .replace(/&amp;/g, '&')
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&nbsp;/g, ' '),
    )
  }
  if (pcn(label('PCN')) !== id) throw invalidSourceRecord;
  for (const key of ['Location', 'LegalDesc', 'SaleDate', 'Book', 'Page'])
    if (clean(d[key]) !== label(key)) throw Error('Conflicting ' + key)
  if (
    !clean(d.LegalDesc) ||
    !/^0*[1-9]\d*[A-Z]? .+/.test(clean(d.Location)) ||
    /\b(?:UNKNOWN|NOT ASSIGNED|NO ADDRESS|UNASSIGNED|UNAVAILABLE|CONFIDENTIAL|VACANT|TBD|REDACTED|NONE|NULL|UNDETERMINED)\b/i.test(
      d.Location,
    )
  )
    throw invalidSourceRecord;
  return model
}
function address(line) {
  const words = clean(line).toUpperCase().split(' ')
  const number = words.shift()
  const at = words.findIndex((w) => /^(?:UNIT|STE|APT|#.*)$/.test(w))
  const unit =
    at < 0
      ? null
      : words
          .splice(at)
          .join(' ')
          .replace(/^(?:(?:UNIT|STE|APT) |#\s*)/, '')
  const dir = /^(N|NE|E|SE|S|SW|W|NW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const types =
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pl Pkwy Rd Run Sq St Ter Trl Way Pt Cv Aly Plz Row Path Drs Xing Bnd Trce Isle Vw Walk Mews Gln Lndg Grv'.split(
      ' ',
    )
  const type = types.find((x) => x.toUpperCase() === words.at(-1))
  if (type) words.pop()
  if (
    !/^0*[1-9]\d*[A-Z]?$/.test(number) ||
    !words.length ||
    !/[A-Z]/.test(words.join(' ')) ||
    /\b(?:UNK|UNNAMED|UNDETERMINED|NO SITUS|NO STREET|NOT AVAILABLE|PENDING|TBA|UNASSIGNED|UNKNOWN|PLACEHOLDER|ADDRESS NOT FOUND|AND|OR|TO)\b/.test(
      words.join(' '),
    ) ||
    !type ||
    words.some((w) => dir.test(w) || !/^[A-Z0-9'-]+$/.test(w)) ||
    (unit !== null &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(UNIT|APT|STE|NONE|UNKNOWN|TBD|0+)$/.test(unit)))
  )
    throw invalidSourceRecord;
  // Municipality and owner mailing lines are not part of Location Address.
  return {
    street_number: number,
    street_name: words.join(' '),
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    state_code: 'FL',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Palm Beach',
    country_code: 'US',
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const query = req?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'card' ||
    req?.url !== cardUrl ||
    req.method !== 'GET' ||
    Object.keys(query || {}).length !== 1 ||
    query.parcelId?.length !== 1
  )
    throw invalidSourceRecord;
  const id = pcn(query.parcelId[0])
  const html = await readCapture('card')
  const model = parseCard(html, id)
  const d = model.propertyDetail
  const site = address(d.Location)
  const legalUnits = [...clean(d.LegalDesc).matchAll(/\bUNIT ([A-Z0-9-]+)\b/g)]
  if (site.unit_identifier && legalUnits.some((m) => m[1] !== site.unit_identifier))
    throw invalidSourceRecord;
  if (!/^\d{2}-\d{2}-\d{2}-\d{2}-/.test(d.FormattedPCN)) throw Error('Missing PCN segments')

  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to + '_' + type })
  await writeJson('source_http_request_card', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request_card',
    input.capture_documents.card,
  )
  async function emit(name, obj) {
    await writeJson(name, obj)
    await link(name.replace(/_\d+$/, '') + '_has_source_http_request', name, 'source_http_request_card')
  }
  await emit('normalized_address', site)

  function amount(v) {
    if (v == null || clean(v) === '') return null
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(clean(v)) || !Number.isFinite(Number(v)))
      throw Error('Invalid numeric assessment field')
    return Number(v)
  }
  const legal = clean(d.LegalDesc)
  const numbers = model.structuralDetails?.BuildingNumbers || []
  const elements = model.structuralDetails?.StructuralElements || []
  const year = elements.filter((x) => clean(x.ElementName) === 'Year Built' && clean(x.ElementValue))
  if (year.some((x) => !numbers.includes(x.BuildingNumber)) || year.length > numbers.length)
    throw invalidSourceRecord;
  const built = numbers.length === 1 && year.length === 1 ? amount(year[0].ElementValue) : null
  const usage = {
    'SINGLE FAMILY': 'Residential',
    TOWNHOUSE: 'Residential',
    CONDOMINIUM: 'Residential',
    RETIREMENT: 'Retirement',
  }[clean(d.UseCodeDesc)]
  const form = d.UseCodeDesc === 'TOWNHOUSE' ? 'TownhouseRowhouse' : undefined
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
    subdivision: clean(d.Subdivision) || undefined,
    zoning: clean(d.Zoning) || undefined,
    property_structure_built_year: built || undefined,
    build_status: built ? 'Improved' : undefined,
    number_of_units: amount(d.Units) || undefined,
    property_usage_type: usage,
    structure_form: form,
  })

  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', {
    name: 'Palm Beach County Property Appraiser assessment',
    original_url: cardUrl + '?parcelId=' + id,
  })
  await link('property_has_file', 'property', 'file')
  // https://pbcpao.gov/pcn-info.htm documents positions 3–8 and the implicit PLSS directions.
  // Later segments can encode buildings or floors, so take block and lot only from the legal.
  const [, range, township, section] = d.FormattedPCN.split('-')
  const lot = /\b(?:LOT|LT) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null
  const block = /\b(?:BLOCK|BLK) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null
  await emit('location', {
    section: +section > 0 && +section <= 36 ? section : null,
    township: +township ? township + 'S' : null,
    range: +range ? range + 'E' : null,
    block,
    lot,
  })
  await link('property_has_location', 'property', 'location')
  // Do not positionally zip the three tables. The assessment year controls each row.
  const years = new Map()
  for (const key of ['taxInfo', 'assessmentInfo', 'appraisalInfo'])
    for (const row of model[key]) {
      const y = amount(row.TaxYear)
      if (!Number.isInteger(y) || y < 1800 || y > new Date().getUTCFullYear() + 1)
        throw invalidSourceRecord;
      if (!years.has(y)) years.set(y, { tax_year: y })
      const item = years.get(y)
      if (item[key]) throw Error('Duplicate year in ' + key)
      item[key] = row
    }
  if (!years.size) throw invalidSourceRecord;
  for (const [y, rows] of years) {
    const { taxInfo: t = {}, assessmentInfo: a = {}, appraisalInfo: v = {} } = rows
    const name = 'tax_' + y
    const tax = {
      tax_year: y,
      property_building_amount: amount(v.ImprovementValue),
      monthly_tax_amount: null,
      period_end_date: null,
      period_start_date: null,
    }
    // Cards can show a market total with no component allocation.
    const b = amount(v.ImprovementValue),
      land = amount(v.LandValue),
      total = amount(v.TotalMarketValue)
    const unallocated = b === 0 && land === 0 && total > 0
    if (unallocated) tax.property_building_amount = null
    else if (b !== null && land !== null && total !== null && Math.abs(b + land - total) > 1)
      throw Error('Conflicting appraisal components')
    const assessed = amount(a.AssessedValue),
      exemption = amount(a.ExemptionAmount),
      taxable = amount(a.TaxableValue)
    if (
      [assessed, exemption, taxable].every((v) => v !== null) &&
      !amount(a.PenaltyAmount) &&
      Math.abs(assessed - exemption - taxable) > 1
    )
      throw invalidSourceRecord;
    if ([b, land, total, assessed, exemption, taxable, amount(t.TotalTaxValue)].every((v) => v === null))
      throw invalidSourceRecord;
    const ad = amount(t.AdValoremTax),
      other = amount(t.NonAdValoremTax),
      bill = amount(t.TotalTaxValue)
    if (ad !== null && other !== null && bill !== null && Math.abs(ad + other - bill) > 1)
      throw invalidSourceRecord;
    for (const [k, raw] of Object.entries({
      property_market_value_amount: v.TotalMarketValue,
      property_land_amount: unallocated ? null : v.LandValue,
      property_assessed_value_amount: a.AssessedValue,
      property_exemption_amount: a.ExemptionAmount,
      property_taxable_value_amount: a.TaxableValue,
      yearly_tax_amount: t.TotalTaxValue,
    }))
      if (amount(raw) != null) tax[k] = amount(raw)
    await emit(name, tax)
    await link('property_has_tax', 'property', name)

    await link('tax_has_file', name, 'file')
    for (const [i, e] of (model.exemptionInfo || []).entries()) {
      const kind = {
        HOMESTEAD: 'Homestead',
        'ADDITIONAL HOMESTEAD': 'Add. Homestead',
        SENIOR: 'Senior',
      }[clean(e.Description)]
      if (!kind || amount(e.TaxYear) !== y || clean(e.Status)) continue
      const ex = 'tax_exemption_' + i
      await emit(ex, { tax_year: y, exemption_type: kind })
      await link('tax_has_exemptions', name, ex)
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
