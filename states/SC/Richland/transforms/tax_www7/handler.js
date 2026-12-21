import { load } from 'cheerio'

const clean = (s) => s.trim().toUpperCase().replace(/\s+/g, ' ')
function street(s) {
  const words = {
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    DRIVE: 'DR',
    LANE: 'LN',
    COURT: 'CT',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    TRAIL: 'TRL',
    PLACE: 'PL',
  }
  return clean(s)
    .replace(/\./g, '')
    .replace(/\b[A-Z]+$/, (w) => words[w] || w)
}
function address(line) {
  const parts = street(line).split(' ')
  const number = parts.shift()
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 2 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix =
    'St Ave Way Ln Ct Dr Rd Hwy Blvd Cir Ter Trl Pl Pt Path Run Loop Pkwy Sq Aly Xing Cv Rdg Pass Bnd Grv Ext Walk Gln Hts'
      .split(' ')
      .find((v) => v.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  if (
    !/^0*[1-9]\d*[A-Z]?$/.test(number) ||
    !parts.length ||
    /\b(?:UNNAMED|NA|NO SITUS|NO NAME|REDACTED|WITHHELD|NOT ASSIGNED)\b/.test(line) ||
    /\b(?:APT|STE|UNIT|SUITE|UNKNOWN|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|VACANT|NO ADDRESS|N\/A|NOT AVAILABLE)\b|#/.test(
      line,
    ) ||
    !/^[A-Z0-9 '\-]+$/.test(parts.join(' ')) ||
    !/[A-Z]/.test(parts.join(' '))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Richland',
    city_name: null,
    street_number: number,
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    route_number: null,
    unit_identifier: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name.replace(/-/g, '_')
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  async function emit(type, key, entity, src) {
    await writeJson(key, entity)
    await link(type + '_has_source_http_request', key, src)
  }
  // Location is the property street. The receipt's city and ZIP belong to the owner.
  let id, site, lot, block
  const bills = input.captures.captures.filter((c) => c.name.startsWith('bill-'))
  if (!bills.length || bills.length !== input.captures.captures.length)
    throw invalidSourceRecord;
  const amount = (text) => {
    const value = text.trim().replace(/,/g, '')
    if (!/^-?\d+(?:\.\d+)?$/.test(value)) throw Error('Missing or invalid tax detail')
    return Number(value)
  }
  const authority = 'tax_authority'
  await writeJson(authority, {
    authority_name: 'Richland County',
    authority_account_identifier: null,
    authority_category: 'County',
  })
  const seen = new Set()
  bills.sort((a, b) => b.name.localeCompare(a.name))
  let firstExemption = true
  for (const [i, capture] of bills.entries()) {
    const doc = load(await readCapture(capture.name))
    const label = (name) => {
      const el = doc('strong').filter((_, e) => doc(e).text().trim() === name)
      if (el.length !== 1) throw Error('Missing receipt ' + name)
      return el.parent().next().text().trim()
    }
    const notice = label('Notice #'),
      year = label('Tax Year')
    const tms = label('Tax Map #')
    const line = street(label('Location'))
    const legal = doc('strong')
      .filter((_, e) => doc(e).text().trim() === 'Location')
      .parent()
      .next()
      .next()
      .next('.col-md-9')
      .text()
      .trim()
    const lotNo = legal.match(/^LOT\s+([\w-]+)/i)?.[1]
    const blockNo = legal.match(/\b(?:BLOCK|BLK)\s+([\w-]+)/i)?.[1]
    const r = capture.request
    if (
      !/^R-\d{4}-\d+$/.test(notice) ||
      notice.slice(2, 6) !== year ||
      capture.name !== 'bill-' + notice.toLowerCase() ||
      seen.has(notice) ||
      !/^\d{5}-\d{2}-\d{2}[A-Z]?$/.test(tms) ||
      !doc.text().includes('Real Estate Property Tax Receipt') ||
      !doc.text().includes('Richland County') ||
      !line ||
      tms === '00000-00-00' ||
      (id && (tms !== id.slice(1) || line !== site)) ||
      (lot && lotNo && lot !== lotNo) ||
      (block && blockNo && block !== blockNo) ||
      r.url !== 'https://www7.richlandcountysc.gov/TreasurerTaxInfoPayment/Main' ||
      r.multiValueQueryString.handler.join() !== 'GetRealEstate' ||
      r.method !== 'POST' ||
      r.body !== 'noticeNumber=' + notice + '&viewType=_PrintRealEstateReceipt&year=' + year
    )
      throw invalidSourceRecord;
    id = 'R' + tms
    site = line
    lot ??= lotNo
    block ??= blockNo
    seen.add(notice)
    const table = doc('table').filter((_, e) => doc(e).text().includes('Total Assessment'))
    const cells = table.find('tbody td')
    if (cells.length !== 3 || !table.text().includes('Millage')) throw Error('Unexpected assessment table')
    const tax = {
      tax_year: Number(year),
      property_assessed_value_amount: amount(cells.eq(1).text()),
      millage_rate: amount(cells.eq(2).text()),
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    const cents = (name) => {
      const el = doc('div.col-6').filter((_, e) => doc(e).text().trim() === name)
      if (el.length !== 1) throw Error('Unexpected receipt charge: ' + name)
      return Math.round(100 * amount(el.next().text()))
    }
    // Check against the printed total before removing non-tax charges.
    // City Sales-Cr is displayed separately but already reflected in the
    // combined credit. Do not deduct it again or use the unpaid balance.
    const homestead = cents('Homestead')
    const net =
      cents('County Tax') + cents('City Tax') + cents('County Sales-Cr') + homestead + cents('County Relief')
    const billed = cents('Current Payment') - cents('Solid Waste') - cents('City Pen') - cents('Pen/Cost')
    if (billed >= 0 && Math.abs(net - billed) <= 2) tax.yearly_tax_amount = billed / 100
    const src = await source(capture.name)
    if (i === 0) {
      await emit('normalized_address', 'normalized_address', address(site), src)
      await emit(
        'property',
        'property',
        {
          parcel_identifier: id,
          property_type: 'LandParcel',
          property_legal_description_text: legal || null,
        },
        src,
      )
      await link('property_has_tax_authority', 'property', authority)
      await link('property_has_address', 'property', 'normalized_address')
      await emit(
        'location',
        'location',
        {
          lot: lotNo ?? null,
          block: blockNo ?? null,
          township: null,
          section: null,
          range: null,
        },
        src,
      )
      await link('property_has_location', 'property', 'location')
    }
    const key = 'tax_' + (i + 1),
      file = 'file_' + (i + 1)
    await emit('tax', key, tax, src)
    await link('property_has_tax', 'property', key)
    await emit(
      'file',
      file,
      {
        name: 'Richland County real estate tax receipt ' + notice,
        original_url: r.url + '?handler=GetRealEstate',
      },
      src,
    )
    await link('property_has_file', 'property', file)
    await link('tax_has_file', key, file)
    await link('tax_authority_has_source_http_request', authority, src)
    // These two relationships are singletons in the Tax lexicon.
    if (i === 0) await link('tax_has_authority', key, authority)
    if (homestead < 0) {
      const exemption = 'tax_exemption_' + (i + 1)
      await emit(
        'tax_exemption',
        exemption,
        { exemption_type: 'Homestead', exemption_value: -homestead / 100, tax_year: Number(year) },
        src,
      )
      if (firstExemption) await link('tax_has_exemptions', key, exemption)
      firstExemption = false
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
