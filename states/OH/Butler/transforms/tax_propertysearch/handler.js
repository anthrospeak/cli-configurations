import { load } from 'cheerio'
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const pinPattern = /^[A-Z]\d{13}$/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function address(line, unit = '') {
  const street = clean(line).toUpperCase()
  const invalid = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX)\b/
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(street)
  const extra = clean(unit).toUpperCase().replace(/^(?:APT |UNIT |SUITE |STE |# ?)/, '')
  if (!m || invalid.test(street) || invalid.test(extra) ||
      (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(extra)) ||
      (extra && m[3] && m[3] !== extra) || /^0+$/.test(extra || m[3] || ''))
    throw invalidSourceRecord;
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unmarked unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z]/.test(s) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s)))
    throw invalidSourceRecord;
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: extra || m[3] || null, route_number: null, city_name: null,
    postal_code: null, plus_four_postal_code: null,
    county_name: 'Butler', state_code: 'OH', country_code: 'US'
  }
}

const url = 'https://propertysearch.bcohio.gov/datalets/datalet.aspx'
function rows($, table) {
  return $(table).find('tr').toArray().map(tr =>
    $(tr).children('td,th').toArray().map(td => clean($(td).text()))
  ).filter(row => row.some(Boolean))
}
function table($, prefix) {
  const found = $('table[id]').toArray().filter(t => $(t).attr('id').startsWith(prefix))
  if (found.length !== 1) throw Error('Missing or duplicate ' + prefix)
  return rows($, found[0])
}
function fields($, prefix) {
  const pairs = table($, prefix).filter(r => r[0])
  if (new Set(pairs.map(r => r[0])).size !== pairs.length || pairs.some(r => r.length !== 2))
    throw Error('Conflicting ' + prefix + ' fields')
  return Object.fromEntries(pairs)
}

function identify($, mode, pin, year, profile) {
  const line = clean($('h1 td.DataletHeaderBottom[align=right]').text())
  if (!pinPattern.test(pin) || !/^20\d{2}$/.test(year) ||
      clean($('h1 td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + pin ||
      $('#hdPin').val() !== pin || $('#hdXPin').val() !== pin ||
      $('#hdMode').val() !== mode.toUpperCase() || $('#hdJur').val() !== '000' ||
      $('#hdTaxYear').val() !== year || $('#hdCard').val() !== '1' ||
      $('a.NavArrows[title="next page"]').length)
    throw invalidSourceRecord;
  if (mode === 'profileall') {
    const parcel = fields($, 'Parcel')
    if (parcel['Parcel Id'] !== pin || parcel.Address !== line ||
        !Object.hasOwn(parcel, 'Building/Unit #') || parcel['Taxing District'] !== pin.slice(0,3))
      throw invalidSourceRecord;
    return {line, parcel, site: address(line, parcel['Building/Unit #'])}
  }
  if (line !== profile.line) throw Error('Conflicting property address')
}

const modes = ['profileall', 'value_history', 'rate_distribution', 'tax_info_all']

function number(value) {
  if (value == null || value === '') return null
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$|^\$?\.\d+$/.test(value))
    throw Error('Invalid number ' + value)
  return Number(value.replace(/[$,]/g, ''))
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_to_' + to})
  const source = mode => 'source_http_request_' + mode
  async function emit(type, key, facts, ...sources) {
    await writeJson(key, facts)
    for (const mode of sources) await link(type + '_has_source_http_request', key, source(mode))
  }

  const captures = input.captures.captures
  if (captures.length !== modes.length) throw invalidSourceRecord;
  const pages = {}
  let profile, pin, year
  for (const mode of modes) {
    const name = mode.replaceAll('_', '-')
    const request = captures.find(c => c.name === name)?.request
    const q = request?.multiValueQueryString
    pin ??= q?.pin?.[0]
    year ??= q?.taxyr?.[0]
    if (request?.method !== 'GET' || request.url !== url || q?.mode?.join() !== mode ||
        q.pin?.join() !== pin || q.taxyr?.join() !== year || q.jur?.join() !== '000' ||
        q.UseSearch?.join() !== 'no' || Object.keys(q).length !== 5)
      throw invalidSourceRecord;
    const $ = load(await readCapture(name))
    const page = identify($, mode, pin, year, profile)
    if (page) profile = page
    pages[mode] = $
    await writeJson(source(mode), request)
    await link('source_http_request_has_source_document', source(mode), input.capture_documents[name])
    const file = 'file_' + mode
    await emit('file', file, {
      name: 'Butler County Auditor ' + pin + ' ' + mode.replaceAll('_', ' '),
      original_url: url + '?' + Object.entries(q).map(([k,v]) => k + '=' + encodeURIComponent(v[0])).join('&')
    }, mode)
  }
  const p = pages.profileall, parcel = profile.parcel
  const legal = fields(p, 'Owner and Legal')
  const dwelling = fields(p, 'Dwelling')
  const usage = {RESIDENTIAL:'Residential', COMMERCIAL:'Commercial', INDUSTRIAL:'Industrial', AGRICULTURAL:'Agricultural'}[parcel.Class]
  const use = parcel['Land Use Code**']
  const single = usage === 'Residential' && / - SINGLE FAMILY DWELLING\b/.test(use)
  const built = number(dwelling['Year Built'])
  const area = number(dwelling['Total Living Area (Sq. Ft.)'])
  if (built && (!Number.isInteger(built) || built < 1700 || built > Number(year)))
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: pin, property_type: single ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: clean([legal['Legal 1'], legal['Legal 2'], legal['Legal 3']].join(' ')) || null,
    property_usage_type: usage, property_structure_built_year: built || undefined,
    livable_floor_area: area >= 10 ? String(area) : undefined,
    build_status: built ? 'Improved' : /VACANT LAND/.test(use) ? 'VacantLand' : undefined
  }
  await emit('property', 'property', property, 'profileall')
  await emit('normalized_address', 'normalized_address', profile.site, 'profileall')
  await link('property_has_address', 'property', 'normalized_address')
  for (const mode of modes) await link('property_has_file', 'property', 'file_' + mode)
  const location = {township: null, range: null, section: null, block: null}
  await emit('location', 'location', location, 'profileall')
  await link('property_has_location', 'property', 'location')

  function grids($) {
    return $('[id^=datalet_div_] table[id]').toArray().map(t => rows($, t)).filter(r => r.length)
  }
  const taxPage = pages.tax_info_all
  const taxClass = table(taxPage, 'Tax Summary')
  if (taxClass.length !== 2 || taxClass[1][0] !== pin || taxClass[1][1].toUpperCase() !== parcel.Class)
    throw invalidSourceRecord;
  const annual = new Map(), charges = new Map()
  for (const [header, ...ledger] of grids(taxPage)) {
    if (header[0] !== 'Tax Year') continue
    const total = ledger.pop()
    if (header.join('|') !== 'Tax Year|Action|Code|Date|Project #|1st Half|2nd half|Prior Year' ||
        !ledger.length || total[0] !== 'Total:') throw invalidSourceRecord;
    const balance = [0,0,0]
    const cents = s => Math.round(number(s.replace(/^-/, '')) * 100) * (s.startsWith('-') ? -1 : 1)
    for (const row of ledger) {
      const [yr, action, code] = row
      if (row.length !== 8 || !/^20\d{2}$/.test(yr) || yr > year) throw invalidSourceRecord;
      const amounts = row.slice(5).map(cents)
      amounts.forEach((v,j) => balance[j] += v)
      // Auditor tax codes distinguish DUP charges, ADJ adjustments, payments,
      // and separate project assessments. Do not use the outstanding balance.
      if (action === 'PAY' || ['SAC','SAI','SAP','PEN','INT'].includes(code)) continue
      if (!annual.has(yr)) annual.set(yr, {net: 0, base: 0, supported: true})
      const entry = annual.get(yr)
      const halves = amounts[0] + amounts[1]
      // On delinquent rolls Prior Year may repeat the two halves, or
      // carry the entire charge when the current halves are both zero.
      if (!['DUP','ADJ'].includes(action) || !['ADJ','HRB','RLB','HOM','ICC'].includes(code) ||
          (amounts[2] && halves && amounts[2] !== halves) || !row[5] || !row[6]) entry.supported = false
      if (action === 'DUP' && code === 'ADJ') entry.base++
      entry.net += halves || amounts[2]
    }
    if (balance.some((v,j) => cents(total[5+j]) !== v)) throw Error('Tax ledger does not balance')
  }
  for (const [y, entry] of annual) {
    if (entry.base > 1) throw Error('Repeated tax roll charge')
    if (entry.supported && entry.base && entry.net >= 0) charges.set(y, entry.net / 100)
  }

  const current = fields(p, 'Current Value')
  const currentYear = current['Assessed Tax Year']
  const [head, ...values] = grids(pages.value_history).find(t => t[0][0] === 'Taxyr') || []
  if (head?.join('|') !== 'Taxyr|Land Value|Building Value|Total Appraised Value|Land (35%)|Building (35%)|35% Total Assessed|CAUV' ||
      !values.length || !values.some(r => r[0] === currentYear))
    throw Error('Missing appraisals')
  const [columns, ...rates] = table(pages.rate_distribution, 'Current Tax Distribution')
  const total = rates.pop()
  const rate = number(parcel['Effective Tax Rate'])
  if (columns.join('|') !== 'Authority|Levy|Year Levied|Gross Tax Rate|Effective Tax Rate|Total Taxes' ||
      total[1] !== 'TOTAL:' || number(total[4]) !== rate || number(total[3]) !== number(parcel['Gross Tax Rate']))
    throw invalidSourceRecord;
  let last
  for (const row of values) {
    const y = row[0]
    const [land, building, appraised, assessedLand, assessedBuilding, assessed, ag] = row.slice(1).map(number)
    if (row.length !== 8 || !/^20\d{2}$/.test(y) || y > year || (last && y >= last) ||
        row.slice(1,7).some(s => !s) || land + building !== appraised || assessedLand + assessedBuilding !== assessed)
      throw invalidSourceRecord;
    last = y
    const refs = ['value_history']
    const isCurrent = y === currentYear
    if (isCurrent || p('table[id="' + y + ' Value"]').length) {
      const v = isCurrent ? current : fields(p, y + ' Value')
      const labels = ['Land (100%)','Building (100%)','Total Value (100%)','Land (35%)','Building (35%)','Assessed Total (35%)','CAUV']
      // For CAUV land the profile uses the agricultural basis while
      // Value History explicitly reports full appraised land and total.
      const expected = [ag || land, building, (ag || land) + building, assessedLand, assessedBuilding, assessed, ag]
      if (v['Assessed Tax Year'] !== y || labels.some((k,i) => number(v[k]) !== expected[i]))
        throw invalidSourceRecord;
      refs.push('profileall')
    }
    if (isCurrent) refs.push('rate_distribution')
    if (charges.has(y)) refs.push('tax_info_all')
    const key = 'tax_' + y
    await emit('tax', key, {
      tax_year: Number(y), property_land_amount: land, property_building_amount: building,
      property_market_value_amount: appraised, property_assessed_value_amount: assessed,
      agricultural_valuation_amount: ag, millage_rate: isCurrent ? rate : undefined,
      yearly_tax_amount: charges.get(y), monthly_tax_amount: null, period_start_date: null, period_end_date: null
    }, ...refs)
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file_value_history')
  }

  const authorities = [...new Set(rates.map(row => row[0]).filter(Boolean))]
  for (const [i, name] of authorities.entries()) {
    const category = name === 'BUTLER COUNTY' ? 'County' : / (CSD|LSD|JVSD|EVSD)$/.test(name) ? 'School District' :
      /LIBRARY DISTRICT$/.test(name) ? 'Library District' : null
    const currentKey = 'tax_' + currentYear

    const key = 'tax_authority_' + i
    await emit('tax_authority', key, {authority_name: name, authority_category: category,
      authority_account_identifier: null}, 'rate_distribution')
    if (category !== 'County') continue
    await link('property_has_tax_authority', 'property', key)
    await link('tax_has_authority', currentKey, key)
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["commercial","land","oby","residential","sales"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
