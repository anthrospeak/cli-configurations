import * as cheerio from 'cheerio'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNKNOWN|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  const place = /^([A-Z][A-Z '-]*) IL (60\d{3})(?:-(\d{4}))?$/.exec(cityZip)
  if (!place || bad.test(place[1]) || typeof unit !== 'string' || !line)
    throw invalidSourceRecord;
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^\w[0-9A-Z-]*$/.test(unit))) throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^(?:[1-9]\d*[A-Z]?|\d{1,2}[NSEW]\d{3})$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|UNKNOWN|VACANT|PO BOX)\b/.test(name)
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IL',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'DuPage',
    country_code: 'US',
    route_number: null,
  }
}
const url = 'https://propertylookup.dupagecounty.gov/datalets/datalet.aspx'
function pin(id) {
  if (typeof id !== 'string' || !/^0[1-9]\d{8}$/.test(id))
    throw invalidSourceRecord;
  return id
}
function cells($, name) {
  const table = $('table[id="' + name + '"]')
  if (table.length !== 1) throw Error('Missing or ambiguous ' + name)
  return table
    .find('tr')
    .toArray()
    .map((row) =>
      $(row)
        .children('td')
        .toArray()
        .map((c) => {
          const t = $(c)
          t.find('br').replaceWith(' ')
          return clean(t.text())
        }),
    )
    .filter((row) => row.some(Boolean))
}
function value(rows, key) {
  const found = rows.filter((r) => r[0] === key)
  if (found.length !== 1 || found[0].length !== 2) throw Error('Missing or duplicate ' + key)
  return found[0][1]
}
function grid($, name, header) {
  const rows = cells($, name)
  if (
    rows.shift()?.join('|') !== header ||
    !rows.length ||
    rows.some((r) => r.length !== header.split('|').length)
  )
    throw invalidSourceRecord;
  return rows
}
const noData = ($) => clean($('.holder').text()) === '-- No Data --'
async function collect(id, read) {
  pin(id)
  const pages = {}
  let street, city, year
  async function load(key, mode, extra = {}) {
    const $ = await read(key, { mode, UseSearch: 'no', pin: id, ...extra })
    const check = (sel, expected) => $(sel).length === 1 && $(sel).attr('value') === expected
    const top = $('td.DataletHeaderTop')
      .toArray()
      .map((c) => clean($(c).text()))
    const line = clean($('td.DataletHeaderBottom[align=right]').text())
    const date = $('#hdTaxYear').attr('value')
    const num = id.replace(/^(..)(..)(...)(...)$/, '$1-$2-$3-$4')
    if (
      !check('#hdPin', id) ||
      !check('#hdXPin', id) ||
      !check('#hdMode', mode.toUpperCase()) ||
      !check('#hdJur', '022') ||
      !/^20\d\d$/.test(date) ||
      top[0] !== 'PARCEL NUMBER: ' + num ||
      top[1] !== 'COUNTY #: 022' ||
      !top.includes('Tax Year: ' + date + ' (Taxes Payable in ' + (+date + 1) + ').') ||
      !line ||
      $('td.DataletHeaderBottom[align=right]').length !== 1 ||
      !top.at(-1) ||
      (street && (line !== street || city !== top.at(-1) || date !== (extra.taxyr || year)))
    )
      throw invalidSourceRecord;
    if (!street) {
      street = line
      city = top.at(-1)
      year = date
    }
    pages[key] = $
    return $
  }
  const profile = await load('profile', 'profileall')
  const parcel = cells(profile, 'Parcel')
  if (
    value(parcel, 'Tax Year:') !== year ||
    value(parcel, 'Property Location:') !== street ||
    value(cells(profile, 'Parcel Status'), 'Active/Deactive:') !== 'Active' ||
    value(cells(profile, 'Tax District Information'), 'County:') !== 'COUNTY OF DU PAGE'
  )
    throw invalidSourceRecord;
  const site = address(street, value(parcel, 'Building/Unit #:'), value(parcel, 'City/State/Zip:'))
  if (site.city_name !== city) throw invalidSourceRecord;
  await load('owner', 'owner')
  const values = grid(
    await load('values', 'values_hist'),
    'Assessed Value History',
    'Asmt Year|Pay Year|Class|Land AV|Building AV|Total AV|Taxable EAV|Value Change Reason',
  )
  if (values[0][0] !== year || new Set(values.map((r) => r[0])).size !== values.length)
    throw invalidSourceRecord;
  for (const [y, pay] of values) {
    if (!/^20\d\d$/.test(y) || +pay !== +y + 1) throw Error('Invalid assessment year')
    if (y !== year) {
      const historical = cells(await load('credits' + y, 'profileall', { taxyr: y }), 'Parcel')
      // Historic profile fields can omit the state and street prefix. The full
      // street header and city must still agree, and an explicit conflict fails.
      const oldStreet = value(historical, 'Property Location:')
      const withoutPrefix = site.street_pre_directional_text
        ? street.replace(' ' + site.street_pre_directional_text + ' ', ' ')
        : street
      const oldPlace = value(historical, 'City/State/Zip:')
      const place = value(parcel, 'City/State/Zip:')
      if (
        value(historical, 'Tax Year:') !== y ||
        ![street, withoutPrefix].includes(oldStreet) ||
        ![place, place.replace(' IL ', ' ')].includes(oldPlace) ||
        value(historical, 'Building/Unit #:') !== value(parcel, 'Building/Unit #:')
      )
        throw invalidSourceRecord;
    }
    await load('bill' + y, 'tax_all', { taxyr: y })
  }
  const sales = await load('sales', 'sales')
  const transfers = []
  const rows = noData(sales)
    ? []
    : grid(sales, 'Sales', 'Sale Date|Sale Price|Doc. Type|Document #|Grantor/Seller|Grantee/Buyer')
  if (rows.length) {
    let more = {},
      history
    for (let i = 1; ; i++) {
      const key = 'transfer' + i
      const $ = await load(key, 'conveyance', more)
      if (i === 1 && noData($)) break
      const list = grid($, 'Conveyance History', 'Tax Year:|Instrument #:')
      if (!history) history = list
      if (JSON.stringify(list) !== JSON.stringify(history) || i > list.length)
        throw Error('Conveyance list changed')
      const info = cells($, 'Transfer'),
        details = cells($, 'Conveyance Details')
      const doc = list[i - 1][1],
        primary = value(info, 'Primary Parcel:')
      if (
        !doc ||
        doc !== value(info, 'Instrument #:') ||
        doc !== value(details, 'Instrument #:') ||
        primary !== value(details, 'Primary Parcel:')
      )
        throw invalidSourceRecord;
      transfers.push({
        key,
        doc,
        primary,
        count: value(info, 'Total Parcels:'),
        date: value(info, 'Instr Date:'),
      })
      if (i === list.length) break
      // The portal publishes a card number and a numeric grid position for each detail.
      const next = $('a.NavArrows[title="next page"]').first().attr('href') || ''
      const match =
        /^\.\.\/Datalets\/Datalet\.aspx\?mode=conveyance&UseSearch=no&pin=(\d+)&jur=022&taxyr=(\d+)&card=(\d+)&item=1&State=([\d|]+)&items=6$/i.exec(
          next,
        )
      if (!match || match[1] !== id || match[2] !== year || Number(match[3]) !== i + 1)
        throw invalidSourceRecord;
      more = { jur: '022', taxyr: year, card: match[3], item: '1', State: match[4], items: '6' }
    }
  }
  return { site, profile, parcel, pages, year, values, rows, transfers }
}
function money(s) {
  if (!/^\$?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?|\.\d{2})$/.test(s))
    throw Error('Invalid dollar amount ' + s)
  return Number(s.replace(/[$,]/g, ''))
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const id = pin(captures.find((c) => c.name === 'profile')?.request.multiValueQueryString.pin?.[0])
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function entity(type, key, obj, ...sources) {
    await writeJson(key, obj)
    for (const label of new Set(sources))
      await link(type + '_has_source_http_request', key, 'source_http_request_' + label)
    return key
  }
  const { site, profile, parcel, pages, year, values, rows, transfers } = await collect(
    id,
    async (key, query) => {
      const request = captures.find((c) => c.name === key)?.request
      const q = request?.multiValueQueryString
      if (
        request?.url !== url ||
        request.method !== 'GET' ||
        request.body != null ||
        !q ||
        Object.keys(query).length !== Object.keys(q).length ||
        Object.entries(query).some(
          ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
        )
      )
        throw Error('Missing or unexpected request ' + key)
      const req = 'source_http_request_' + key
      await writeJson(req, request)
      await link('source_http_request_has_source_document', req, input.capture_documents[key])
      const original_url =
        url +
        '?' +
        Object.entries(query)
          .map(([k, v]) => k + '=' + encodeURIComponent(v))
          .join('&')
      await entity(
        'file',
        'file_' + key,
        { name: 'DuPage County ' + query.mode + ' ' + id + ' ' + key, original_url },
        key,
      )
      return cheerio.load(readCaptureBytes(key).toString())
    },
  )
  if (Object.keys(pages).length !== captures.length) throw invalidSourceRecord;
  const legal = [],
    lots = new Set(),
    blocks = new Set()
  for (const [label, v] of cells(profile, 'Legal')) {
    if (!/^Legal \d+:$/.test(label) || !v) continue
    const m = /^(.*?)\s*Lot:\s*(\S*?)\s*Blk:\s*(\S*)$/i.exec(v)
    if (m?.[2]) lots.add(m[2])
    if (m?.[3]) blocks.add(m[3])
    if (v !== 'Lot: Blk:') legal.push(v.replace(/\s*Blk:$/, '').replace(/\s*Lot:$/, ''))
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal.join(' ') || null,
  }
  const cls = value(parcel, 'Class:').split(' - ')[1]
  if (['Residential', 'Commercial', 'Industrial', 'Agricultural'].includes(cls))
    property.property_usage_type = cls
  if (
    / - (Residential|Commercial|Industrial) Improvements$/.test(value(parcel, 'Property Use Code:'))
  )
    property.build_status = 'Improved'
  await entity('property', 'property', property, 'profile')
  await entity('normalized_address', 'normalized_address', site, 'profile')
  await link('property_has_address', 'property', 'normalized_address')
  await entity(
    'location',
    'location',
    {
      township: null,
      range: null,
      section: null,
      lot:
        lots.size === 1 ? [...lots][0] : /\bLOT (\d+) UNIT \d+$/.exec(legal.join(' '))?.[1] || null,
      block: blocks.size === 1 ? [...blocks][0] : null,
    },
    'profile',
  )
  await link('property_has_location', 'property', 'location')
  for (const key of Object.keys(pages)) await link('property_has_file', 'property', 'file_' + key)
  await entity('parcel', 'parcel', { parcel_identifier: id }, 'profile')
  await link('property_has_parcel', 'property', 'parcel')
  const owners = cells(pages.owner, 'Owner Details For')
  if (value(owners, 'Tax Year:') !== year) throw invalidSourceRecord;
  const owner = value(owners, 'Name:')
  const headerName = clean(pages.owner('td.DataletHeaderBottom[align=left]').text())
  // The header can name just the first of two owners. Never complete a second person's surname.
  if (!headerName || (owner !== headerName && !owner.startsWith(headerName + ' & ')))
    throw Error('Owner name conflict')
  // Restrict individuals to explicit Last, First [middle initial] records.
  function party(name) {
    if (
      /^[A-Z0-9 .,&'-]+\b(?:LLC|L\.L\.C\.|INC\.?|CORP\.?|LTD\.?)$/.test(name) &&
      !/(?:TRUSTEE|C\/O| AS | AND )/.test(name)
    )
      return ['company', { name, sunbiz_document_number: null }]
    const m = /^([A-Z]{2,}), ([A-Z]{2,})(?: ([A-Z]))?$/.exec(name)
    if (!m || /\b(?:TRUST|TRUSTEE|ETAL|BANK|ASSOC|ESTATE|LLC|INC|CORP|TR|LTD)\b/.test(name))
      return []
    const title = (s) => s[0] + s.slice(1).toLowerCase()
    return [
      'person',
      {
        first_name: title(m[2]),
        last_name: title(m[1]),
        middle_name: m[3] || null,
        prefix_name: null,
        suffix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ]
  }
  const [kind, who] = party(headerName)
  if (kind) {
    await entity(kind, kind + '_owner', who, 'owner')
    await link(kind + '_has_property', kind + '_owner', 'property')
    // Use the named tax mail recipient, never the owner address or a substitute situs.
    const mail = cells(pages.owner, 'Tax Mailing Information')
    if (value(mail, 'Mailing Name:') === headerName && !value(mail, 'Care of:')) {
      const place = mail.filter((r) => !r[0] && r[1])
      let addr
      if (place.length === 1) {
        try {
          addr = address(value(mail, 'Mailing Address:'), '', place[0][1])
        } catch {
          /* Unsupported mailing address. */
        }
      }
      if (addr) {
        // A mailing address need not be in this county.
        delete addr.county_name
        await entity('normalized_address', 'normalized_address_mail', addr, 'owner')
        await link(kind + '_has_mailing_address', kind + '_owner', 'normalized_address_mail')
      }
    }
  }
  const authorities = new Map()
  for (const [y, , , land, bld, total, taxable] of values) {
    const key = 'bill' + y,
      credit = y === year ? 'profile' : 'credits' + y
    const $ = pages[key]
    // A zero-EAV year can have an empty bill panel. No tax amount is inferred.
    const blank = money(taxable) === 0 && $('.holder').length > 0 && !clean($('.holder').text())
    const bill = blank ? null : grid($, 'Taxes Billed', 'Tax Year|Tax')
    if (
      bill &&
      (bill.length !== 2 ||
        bill[0][0] !== y ||
        bill[1][0] !== 'Total:' ||
        money(bill[0][1]) !== money(bill[1][1]))
    )
      throw invalidSourceRecord;
    const tax = {
      tax_year: +y,
      property_building_amount: money(bld),
      property_land_amount: money(land),
      property_assessed_value_amount: money(total),
      property_taxable_value_amount: money(taxable),
      yearly_tax_amount: bill ? money(bill[0][1]) : undefined,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (money(land) + money(bld) !== money(total)) throw Error('Assessment total conflict ' + y)
    const credits = cells(pages[credit], 'Exemption Credits')
    if (value(credits, 'Tax Year') !== y) throw invalidSourceRecord;
    const exemptions = []
    for (const [label, v] of credits) {
      if (!v || ['Tax Year', 'Prorated Exemption:', 'Fully Exempt:'].includes(label) || !money(v))
        continue
      const type = {
        'Residential Exemption:': 'Homestead',
        'Senior Exemption:': 'Senior',
        'Senior Freeze:': 'Senior',
        'Disabled Veterans:': 'Wid/Vet/Dis',
        'Disbled Persons:': 'Wid/Vet/Dis',
        'Returning Veterans:': 'Wid/Vet/Dis',
      }[label]
      exemptions.push({ tax_year: +y, exemption_type: type || null, exemption_value: money(v) })
    }
    const sum = exemptions.reduce((s, e) => s + e.exemption_value, 0)
    if (sum === money(total) - money(taxable)) tax.property_exemption_amount = sum
    let districts = []
    if ($('table[id="Property Tax by Entity"]').length) {
      districts = grid($, 'Property Tax by Entity', 'Entities|Rate:|Amount:')
      const summary = districts.pop()
      if (
        summary[0] !== 'Total:' ||
        money(summary[2]) !== tax.yearly_tax_amount ||
        !/^\d+\.\d+$/.test(summary[1])
      )
        throw invalidSourceRecord;
      // Verify every taxing body against the published totals, including zero lines.
      const cents = (v) => Math.round(money(v) * 100)
      const rate = (v) => {
        if (!/^\d+\.\d+$/.test(v)) throw Error('Invalid tax rate')
        return Math.round(Number(v) * 1e6)
      }
      if (
        districts.reduce((sum, r) => sum + cents(r[2]), 0) !== cents(summary[2]) ||
        districts.reduce((sum, r) => sum + rate(r[1]), 0) !== rate(summary[1])
      )
        throw Error('Taxing bodies disagree with total')
      // Rates are per $100 of taxable EAV. Confirm the base before converting to mills.
      if (
        money(taxable) > 0 &&
        Math.abs((money(taxable) * Number(summary[1])) / 100 - tax.yearly_tax_amount) <
          0.02 * districts.length
      )
        tax.millage_rate = Number((Number(summary[1]) * 10).toFixed(6))
    } else if (tax.yearly_tax_amount) throw invalidSourceRecord;
    const ref = await entity('tax', 'tax_' + y, tax, 'values', key, credit)
    await link('property_has_tax', 'property', ref)
    for (const [name] of districts) {
      if (!name) throw Error('Unnamed tax entity')
      const category = /^COUNTY OF /.test(name)
        ? 'County'
        : /^(CITY|VILLAGE) OF /.test(name)
          ? 'Municipal'
          : /SCHOOL DIST/.test(name)
            ? 'School District'
            : /LIBR/.test(name)
              ? 'Library District'
              : /FIRE DIST/.test(name)
                ? 'Fire District'
                : /^COLLEGE /.test(name)
                  ? 'Community College District'
                  : null
      let a = authorities.get(name)

      if (!a) {
        a = await entity(
          'tax_jurisdiction',
          'tax_jurisdiction_' + authorities.size,
          { jurisdiction_name: name, jurisdiction_type: category },
          key,
        )
        authorities.set(name, a)
      } else await link('tax_jurisdiction_has_source_http_request', a, 'source_http_request_' + key)
      await link('tax_has_tax_jurisdiction', ref, a)
    }
  }
  for (const [i, [raw, price, code, doc, seller, buyer]] of rows.entries()) {
    const date = raw.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      date < '1800-01-01' ||
      ['1899-12-30', '1900-01-01'].includes(date) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw invalidSourceRecord;
    if (i === 0) {
      const details = cells(pages.sales, 'Sale Details')
      if (
        value(details, 'Sale Date:') !== raw ||
        value(details, 'Document #:') !== doc ||
        value(details, 'Sale Price:') !== price
      )
        throw invalidSourceRecord;
    }
    const sale = { ownership_transfer_date: date }
    const found = transfers.filter((t) => doc && t.doc === doc)
    const t = found.length === 1 ? found[0] : null
    const keys = ['sales']
    // Only a matching, single-parcel conveyance establishes individual consideration.
    if (t) {
      keys.push(t.key)
      const flags = cells(pages[t.key], 'Conditions')
      const types = [
        ['Short Sale:', 'ShortSale'],
        ['Bank REO:', 'ReoPostForeclosureSale'],
        ['Seller/Buyer is a Relocation Company:', 'RelocationSale'],
      ].filter(([label]) => flags.some(([k, v]) => k === label && /^(Y|1|YES)$/i.test(v)))
      if (types.length === 1 && (!t.date || t.date === raw)) sale.sale_type = types[0][1]
      const consideration = cells(pages[t.key], 'Calculate Amount of Transfer Tax')
      const net = value(consideration, 'Net Consideration for RP:')
      if (
        net &&
        money(net) === money(price || '0') &&
        t.count === '1' &&
        t.primary === id &&
        (!t.date || t.date === raw) &&
        price &&
        money(price) > 0 &&
        rows.filter((r) => r[3] === doc).length === 1
      )
        sale.purchase_price_amount = money(price)
    }
    const ref = await entity('sales_history', 'sales_history_' + i, sale, ...keys)

    await link('property_has_sales_history', 'property', ref)
    if (doc) {
      const deed = { instrument_number: doc }
      if (code === 'WD') deed.deed_type = 'Warranty Deed'
      if (i === 0 && value(cells(pages.sales, 'Sale Details'), 'Document Type:') === 'TRUSTEE DEED')
        deed.deed_type = "Trustee's Deed"
      await link('sales_history_has_deed', ref, await entity('deed', 'deed_' + i, deed, 'sales'))
    }
    for (const [role, person] of [
      ['seller', seller],
      ['buyer', buyer],
    ]) {
      // Resolve ordinary first-name-first text only when the labeled owner
      // independently supplies the same name in surname-first order.
      const named =
        kind === 'person' &&
        [who.first_name, who.middle_name, who.last_name].filter(Boolean).join(' ').toUpperCase()
      if (named && (person === named || person === headerName)) {
        await link('sales_history_has_person', ref, 'person_owner')
        continue
      }
      const [type, obj] = party(person)
      if (type)
        await link(
          'sales_history_has_' + type,
          ref,
          await entity(type, type + '_' + role + '_' + i, obj, 'sales'),
        )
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
