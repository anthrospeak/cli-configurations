import { load } from 'cheerio'
const clean = (s) => s.trim().replace(/\s+/g, ' ')
const absent =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|VACANT|NOT AVAILABLE|NONE|NULL|N\/A|NO ADDRESS|ADDRESS UNKNOWN|UNDETERMINED|NOT PROVIDED|MISSING|NOT ON FILE|TBA|PENDING|NOT APPLICABLE|UNDEFINED|NO SITUS|NOT ASSIGNED|NO NAME|WITHHELD|UNAVAILABLE|REDACTED|TBD|NA|ADDRESS PENDING)\b/
function address(line, unit) {
  const text = clean(line).toUpperCase()
  const words = text.split(' ')
  const number = words.shift()
  const pre = words.length >= 3 && /^(?:N|S|E|W|NE|SE|NW|SW)$/.test(words[0]) ? words.shift() : null
  const last = words.pop()
  const suffix =
    {
      WY: 'Way',
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      LANE: 'Ln',
      BOULEVARD: 'Blvd',
      COURT: 'Ct',
    }[last] ||
    'St Ave Rd Dr Ct Blvd Way Cir Hwy Pl Ln Ter Pkwy Trl Sq Aly Path Run Loop Ext Xing Pt Vw Walk Grv Byp Hts Pass Cv Trce Row Plz'
      .split(' ')
      .find((s) => s.toUpperCase() === last)
  const name = words.join(' ')
  if (
    !/^0*[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '\-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|UNIT|SUITE|STE|BLDG|AND|BOX)\b|\b(?:ST|RD|DR|CT|AVE|LN|BLVD) \d+\b/.test(name) ||
    absent.test(text) ||
    (unit != null && (absent.test(unit) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Greenville',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    street_suffix_type: suffix,
    unit_identifier: unit,
    route_number: null,
  }
}
const base = 'https://www.greenvillecounty.org/appsas400/RealProperty/Details.aspx'
function parse(capture, html) {
  const { name, request: r } = capture
  const q = r.multiValueQueryString
  const id = q.MapNumber?.join(),
    year = q.TaxYear?.join()
  if (
    r.url !== base ||
    r.method !== 'GET' ||
    Object.keys(q).length !== 2 ||
    !/^[A-Z0-9]{13}$/.test(id) ||
    !/^\d{4}$/.test(year) ||
    name !== 'roll-' + year
  )
    throw invalidSourceRecord;
  const $ = load(html)
  const fields = Object.create(null)
  $('table#MyData th').each((_, e) => {
    const key = clean($(e).text()).replace(/:$/, '')
    if (!key || !$(e).next('td').length) return
    if (Object.hasOwn(fields, key)) throw Error('Ambiguous roll field ' + key)
    const cell = $(e).next('td')
    if (cell.siblings('td').length) throw Error('Multiple values for ' + key)
    if (
      key === 'Owner(s)' &&
      cell
        .html()
        .split(/<br\s*\/?>/i)
        .filter((s) => s.trim()).length > 1
    )
      fields.multipleOwners = true
    cell.find('br').replaceWith(' ')
    fields[key] = clean(cell.text())
  })
  const years = $('#ctl00_body_ddl_TaxYear option')
    .map((_, el) => $(el).attr('value'))
    .get()
    .sort()
  if (
    $('table#MyData').length !== 1 ||
    $('#ctl00_body_ddl_TaxYear option[selected]').length !== 1 ||
    fields['Map #'] !== id ||
    fields['Tax Year']?.split(' ')[0] !== year ||
    $('#ctl00_body_hdn_MapNumber').attr('value') !== id ||
    $('#ctl00_body_hdn_TaxYear').attr('value') !== year ||
    $('#ctl00_body_lbl_Header').text().trim() !== 'Details for Tax Year ' + year ||
    $('#ctl00_body_ddl_TaxYear option[selected]').attr('value') !== year ||
    $('#ctl00_body_lnk_ViewMap').attr('href')?.split('PIN=').pop() !== id
  )
    throw invalidSourceRecord;
  return {
    id,
    year,
    years,
    fields,
    request: r,
    name,
    src: 'source_http_request_' + year,
    url: base + '?MapNumber=' + id + '&TaxYear=' + year,
  }
}
function amount(text) {
  if (text === '' || text === 'Not Available') return null
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text)) throw Error('Invalid roll amount')
  return Number(text.replace(/[$,]/g, ''))
}
function situs(fields) {
  // Only the most recent roll describes the current address. Historical rolls
  // can reflect renumbering, different frontages or partial street names.
  const legal = fields.Description.toUpperCase()
  const label = /^(?:UNIT|APT|SUITE|STE)\b\s*#?\s*([A-Z0-9-]+)$/.exec(legal)
  if (!label && /\b(?:UNIT|APT|SUITE|STE)\b/.test(legal)) throw invalidSourceRecord;
  let site = fields.Location.toUpperCase()
  const explicit = /\s+(?:(?:UNIT|APT|STE|SUITE)\b\s*#?|#)\s*([A-Z0-9-]+)$/.exec(site)
  if (explicit) site = site.slice(0, explicit.index)
  if (label && explicit && label[1] !== explicit[1]) throw Error('Conflicting units')
  return address(site, explicit?.[1] ?? label?.[1] ?? null)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const rolls = []
  for (const c of input.captures.captures) rolls.push(parse(c, await readCapture(c.name)))
  rolls.sort((a, b) => Number(b.year) - Number(a.year))
  const latest = rolls[0]
  const years = rolls.map((x) => x.year).sort()
  if (
    !latest ||
    new Set(years).size !== years.length ||
    rolls.some((x) => x.id !== latest.id || x.years.join() !== years.join())
  )
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function emit(type, key, value, page) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, page.src)
  }
  for (const r of rolls) {
    await writeJson(r.src, r.request)
    await link('source_http_request_has_source_document', r.src, input.capture_documents[r.name])
  }
  const f = latest.fields
  const site = situs(f)
  const legal = /^(?:NONE|-|N\/A|NULL)?$/i.test(f.Description) ? null : f.Description
  const property = {
    parcel_identifier: latest.id,
    property_legal_description_text: legal,
    property_type: 'LandParcel',
  }
  if (f.Subdivision && !absent.test(f.Subdivision.toUpperCase())) property.subdivision = f.Subdivision
  if (/\(Single Family\)/i.test(f['Land Use'])) {
    property.property_type = 'SingleFamily'
    property.property_usage_type = 'Residential'
  } else if (/\(Office-general\)/i.test(f['Land Use'])) property.property_usage_type = 'OfficeBuilding'
  else if (/\(Cafeteria\)/i.test(f['Land Use'])) property.property_usage_type = 'Restaurant'
  const area = amount(f['Square Footage'] ?? '')
  if (area > 0) property.total_area = String(area)
  await emit('normalized_address', 'normalized_address', site, latest)
  await emit('property', 'property', property, latest)
  await link('property_has_address', 'property', 'normalized_address')
  const lotNo = legal?.match(/\bLOT\s+#?([A-Z0-9-]+)/i)?.[1] ?? null
  const block = legal?.match(/\b(?:BLOCK|BLK)\s+#?([A-Z0-9-]+)/i)?.[1] ?? null
  await emit(
    'location',
    'location',
    { lot: lotNo, block, township: null, section: null, range: null },
    latest,
  )
  await link('property_has_location', 'property', 'location')
  await emit('parcel', 'parcel', { parcel_identifier: latest.id }, latest)
  await link('property_has_parcel', 'property', 'parcel')
  if (f.Acreage && !/^\d+(?:\.\d+)?$/.test(f.Acreage)) throw Error('Invalid roll acreage')
  if (Number(f.Acreage) > 0) {
    await emit(
      'lot',
      'lot',
      {
        lot_size_acre: Number(f.Acreage),
        lot_area_sqft: null,
        lot_type: null,
        lot_length_feet: null,
        lot_width_feet: null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      },
      latest,
    )
    await link('property_has_lot', 'property', 'lot')
  }
  // A tax-roll owner is not necessarily a party named on the recorded deed.
  if (
    !f.multipleOwners &&
    /\b(?:LLC|INC|CORPORATION|LLP|CORP|LTD)\.?$/i.test(f['Owner(s)']) &&
    !/\b(?:TRUST|ET AL|JTWROS)\b/i.test(f['Owner(s)'])
  ) {
    await emit('company', 'company', { name: f['Owner(s)'], sunbiz_document_number: null }, latest)
    await link('company_has_property', 'company', 'property')
    const mail = f['Mailing Address']
      .toUpperCase()
      .match(/^(\d+ [A-Z0-9 '-]+? (?:ST|RD|DR|AVE|LN|CT|BLVD)) ([A-Z '-]+), ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/)
    if (mail && !absent.test(mail[0]) && !/^(?:00000|99999)$/.test(mail[4])) {
      const mailing = {
        ...address(mail[1], null),
        state_code: mail[3],
        city_name: mail[2],
        postal_code: mail[4],
        plus_four_postal_code: mail[5] ?? null,
      }
      delete mailing.county_name
      await emit('normalized_address', 'normalized_address_mail', mailing, latest)
      await link('company_has_mailing_address', 'company', 'normalized_address_mail')
    }
  }
  // A taxable market value is distinct from the assessment after applying
  // a class ratio. Do not infer a ratio or reuse prior outstanding balances.
  for (const r of rolls) {
    const a = r.fields
    const tax = {
      tax_year: Number(r.year),
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    const fair = amount(a['Fair Market Value'])
    const taxable = amount(a['Taxable Market Value'])
    const charge = amount(a.Taxes.replace(/ \((?:due|paid on \d{2}\/\d{2}\/\d{4})\)$/i, ''))
    if (fair == null && taxable == null && charge == null && a['Homestead Code'] !== 'Yes') continue
    if (fair != null) tax.property_market_value_amount = fair
    if (taxable != null) tax.property_taxable_value_amount = taxable
    if (charge != null) tax.yearly_tax_amount = charge
    const key = 'tax_' + r.year
    await emit('tax', key, tax, r)
    await link('property_has_tax', 'property', key)
    const ex = 'tax_exemption_' + r.year
    if (a['Homestead Code'] === 'Yes')
      await emit('tax_exemption', ex, { tax_year: tax.tax_year, exemption_type: 'Homestead' }, r)
    if (a.Jurisdiction === '1 (County Jurisdiction)') {
      const jur = 'tax_jurisdiction_' + r.year
      await emit(
        'tax_jurisdiction',
        jur,
        { jurisdiction_name: 'Greenville County', jurisdiction_type: 'County' },
        r,
      )
      await link('tax_has_tax_jurisdiction', key, jur)
      if (a['Homestead Code'] === 'Yes') await link('tax_jurisdiction_has_tax_exemption', jur, ex)
    }
  }
  // Each annual snapshot repeats the last reported deed. Merge only when
  // instrument, date and any nonblank prices are consistent.
  const deeds = new Map()
  for (const r of rolls) {
    const a = r.fields
    const ref = a['Deed Book-Page']
    const text = a['Deed Date']
    if (!text && !ref && !a['Sale Price']) continue
    const parts = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(text)
    if (
      !parts ||
      Number(parts[3]) < 1600 ||
      Number(parts[3]) > Number(r.year) ||
      /^(?:01\/01\/(?:1800|1900)|12\/30\/1899)$/.test(text)
    )
      throw invalidSourceRecord;
    const date = parts[3] + '-' + parts[1] + '-' + parts[2]
    if (new Date(date).toISOString().slice(0, 10) !== date) throw invalidSourceRecord;
    const page = /^([\w-]+) - ([\w-]+)$/.exec(ref)
    if (ref && !page) throw Error('Unexpected deed book-page')
    const price = amount(a['Sale Price'])
    const key = ref || date
    const entry = deeds.get(key) ?? { date, price: null, page, rolls: [] }
    if (entry.date !== date || (price > 0 && entry.price && entry.price !== price))
      throw invalidSourceRecord;
    if (price > 0) entry.price = price
    if (
      /\b(?:(?:MULTI(?:PLE)?[- ]?|[2-9]\d* |TWO |THREE |SEVERAL )(?:PARCELS?|TRACTS?|LOTS?)|BULK SALE|PACKAGE SALE|INCLUDES OTHER|OTHER PARCELS)\b/i.test(
        a.Description + ' ' + a['Sale Price'],
      )
    )
      entry.aggregate = true
    entry.rolls.push(r)
    deeds.set(key, entry)
  }
  const transfers = [...deeds.values()].sort((a, b) => b.date.localeCompare(a.date))
  for (const [i, t] of transfers.entries()) {
    const key = 'sales_history_' + (i + 1)
    const sale = { ownership_transfer_date: t.date }
    if (t.price && !t.aggregate) sale.purchase_price_amount = t.price
    await writeJson(key, sale)
    for (const r of t.rolls) await link('sales_history_has_source_http_request', key, r.src)
    await link('property_has_sales_history', 'property', key)
    if (t.page) {
      const deed = 'deed_' + (i + 1)
      await emit('deed', deed, { book: t.page[1], page: t.page[2] }, t.rolls[0])
      await link('sales_history_has_deed', key, deed)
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
