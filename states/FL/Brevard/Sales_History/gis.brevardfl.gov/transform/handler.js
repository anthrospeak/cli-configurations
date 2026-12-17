import { load } from 'cheerio'
const statewide =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const county =
  'https://gis.brevardfl.gov/gissrv/rest/services/Base_Map/Parcel_New_WKID2881/MapServer/5/query'
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcelId(value) {
  if (typeof value !== 'string' || !/^\d{2}[ A-Z]?\d{4}-[A-Z0-9]+(?:-[A-Z0-9.*]+)+$/i.test(value.trim()))
    throw Error('Expected Brevard parcel ID as text')
  return value.trim().toUpperCase()
}
const stateQuery = (id) => "CO_NO=15 AND PARCEL_ID='" + id + "'"
function single(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete parcel result')
  return data.features[0].attributes
}
function account(row, id) {
  if (row.CO_NO !== 15 || row.PARCEL_ID !== id || !/^\d{7}$/.test(row.ALT_KEY))
    throw Error('State parcel mismatch')
  return row.ALT_KEY
}
function check(row, card, id) {
  const key = account(row, id)
  if (String(card.TaxAcct) !== key || String(card.PROPERTY_ID) !== key || text(card.PARCEL_ID) !== id)
    throw Error('Appraiser account or parcel mismatch')
  // The county GIS street fields omit post-directions. Retain those from the state roll.
  const street = [card.STREET_NUMBER, card.STREET_DIRECTION_PREFIX, card.STREET_NAME, card.STREET_TYPE]
    .map(text)
    .filter(Boolean)
    .join(' ')
  const suffix = text(row.PHY_ADDR1).slice(street.length)
  if (
    !/^\d+[A-Z]?$/.test(text(card.STREET_NUMBER)) ||
    !text(card.STREET_NAME) ||
    text(row.PHY_ADDR1) !== street + suffix ||
    !/^([ ](?:N|S|E|W|NE|NW|SE|SW))?$/.test(suffix) ||
    !text(card.CITY) ||
    text(card.CITY) !== text(row.PHY_CITY) ||
    text(card.ZIP_CODE) !== text(row.PHY_ZIPCD) ||
    !/^\d{5}$/.test(text(card.ZIP_CODE)) ||
    text(row.PHY_ADDR2) ||
    text(card.CONDO_NUMBER) ||
    Number(card.CONDONUMBER) > 0
  )
    throw Error('Conflicting or ambiguous situs or unit')
  return suffix.trim() || null
}
const clerk = 'https://vaclmweb1.brevardclerk.us/TributeWeb/'
function cases($, key) {
  const rows = []
  if ($('a[href*="Page$"]').length || $('tr[caseid]').length >= 100)
    throw Error('Incomplete Clerk results')
  $('tr[caseid]').each((_, el) => {
    const cells = $(el)
      .find('td')
      .toArray()
      .map((td) => text($(td).text()))
    const id = $(el).attr('caseid')
    if (!/^\d+$/.test(id) || cells[4] !== key || !/^\d+$/.test(cells[1]))
      throw Error('Unmatched Clerk search row')
    rows.push({
      id,
      file: cells[1],
      certificate: cells[2],
      date: cells[5],
      status: cells[6],
      price: cells[8],
    })
  })
  const count = text($('#lblReturnedRecords').text()).match(/^(\d+) Records Returned$/)
  if (!count || Number(count[1]) !== rows.length || new Set(rows.map((r) => r.id)).size !== rows.length)
    throw Error('Missing, truncated or duplicate Clerk results')
  return rows
}
function attachment($, entry, row, label) {
  const field = (name) =>
    text(
      $('td.detailfield')
        .filter((_, el) => text($(el).text()) === name)
        .next()
        .text(),
    )
  if (
    field('File Number') !== entry.file ||
    field('Certificate') !== entry.certificate ||
    field('Tax Account Number') !== row.ALT_KEY
  )
    throw Error('Clerk case mismatch')
  const links = $('td')
    .filter((_, el) => text($(el).text()) === label)
    .closest('tr')
    .find('a[document]')
  if (!links.length) return null
  const geo = field('Legal Description').split('GEO NUMBER').pop().trim().replace(/-\s+-/g, '-*-')
  if (geo !== row.PARCEL_ID || links.length !== 1) throw Error('Ambiguous case parcel or attachment')
  const doc = links.attr('document')
  if (!/^\d+$/.test(doc) || links.attr('href') !== 'ShowPDF.aspx?D=' + doc + '&B=1')
    throw Error('Unexpected document link')
  return doc
}
export async function handler({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const requests = new Map(input.captures.captures.map((c) => [c.name, c.request]))
  const row = single(JSON.parse(await readCapture('roll')))
  const card = single(JSON.parse(await readCapture('card')))
  const id = parcelId(row.PARCEL_ID)
  const post = check(row, card, id)
  const key = row.ALT_KEY
  function verify(name, url, query) {
    const req = requests.get(name)
    if (
      req?.url !== url ||
      req.method !== 'GET' ||
      Object.entries(query).some(
        ([k, v]) =>
          req.multiValueQueryString?.[k]?.length !== 1 || req.multiValueQueryString[k][0] !== v,
      )
    )
      throw Error('Capture routing mismatch: ' + name)
  }
  verify('roll', statewide, { where: stateQuery(id) })
  verify('card', county, { where: 'TaxAcct=' + key })
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to + '_' + type })
  const sources = async (name, refs) => {
    for (const ref of refs)
      await link(
        name.replace(/_\d+$/, '') + '_has_source_http_request',
        name,
        'source_http_request_' + ref,
      )
  }
  async function emit(name, data, refs = ['card', 'roll']) {
    await writeJson(name, data)
    await sources(name, refs)
  }
  for (const [name, req] of requests) {
    const source = 'source_http_request_' + name
    await writeJson(source, req)
    await link('source_http_request_has_source_document', source, input.capture_documents[name])
  }
  function streetType(type) {
    const word = text(type)
    const full = {
      DRIVE: 'DR',
      STREET: 'ST',
      AVENUE: 'AVE',
      ROAD: 'RD',
      BOULEVARD: 'BLVD',
      COURT: 'CT',
      CIRCLE: 'CIR',
      LANE: 'LN',
      PLACE: 'PL',
      TERRACE: 'TER',
      PARKWAY: 'PKWY',
      TRAIL: 'TRL',
      HIGHWAY: 'HWY',
    }
    const abbr = full[word] || word
    return abbr ? abbr[0] + abbr.slice(1).toLowerCase() : null
  }
  const address = {
    street_number: text(card.STREET_NUMBER),
    street_pre_directional_text: text(card.STREET_DIRECTION_PREFIX) || null,
    street_name: text(card.STREET_NAME),
    street_suffix_type: streetType(card.STREET_TYPE),
    street_post_directional_text: post,
    unit_identifier: null,
    city_name: text(card.CITY),
    county_name: 'Brevard',
    state_code: 'FL',
    postal_code: text(card.ZIP_CODE),
    plus_four_postal_code: null,
    route_number: null,
    country_code: 'US',
  }
  await emit('normalized_address', address)
  const built = row.ACT_YR_BLT >= 1700 && row.ACT_YR_BLT <= row.ASMNT_YR ? row.ACT_YR_BLT : undefined
  const home = card.USE_CODE === '0110' && row.DOR_UC === '001'
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: text(card.LEGAL_DESC) || null,
    subdivision: text(card.SUBDIVISION_NAME) || undefined,
    property_structure_built_year: built,
    number_of_units: row.NO_RES_UNT > 0 ? row.NO_RES_UNT : undefined,
    property_usage_type: home ? 'Residential' : undefined,
    build_status: built ? 'Improved' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: text(row.TWN) || null,
    range: text(row.RNG) || null,
    section: text(row.SEC) || null,
    block: text(card.BLOCK) === '*' ? null : text(card.BLOCK) || null,
    lot: text(card.LOT) || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit(
    'file',
    {
      name: 'Brevard County parcel assessment',
      original_url: county + '?returnGeometry=false&outFields=%2A&f=json&where=TaxAcct%3D' + key,
    },
    ['card'],
  )
  await link('property_has_file', 'property', 'file')
  await emit(
    'file_1',
    {
      name: 'Florida cadastral roll ' + row.ASMNT_YR,
      original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
    },
    ['roll'],
  )
  await link('property_has_file', 'property', 'file_1')
  const index = requests.get('index')
  if (
    index.url !== clerk + 'SearchCases.aspx' ||
    index.method !== 'POST' ||
    !index.body.split('&').includes('txtValue=' + key)
  )
    throw Error('Wrong index query')
  const reports = []
  for (const item of cases(load(await readCapture('index')), key)) {
    if (item.status !== 'SOLD') continue
    const caseName = 'case' + item.id,
      pdfName = 'pdf' + item.id
    verify(caseName, clerk + 'casedetail.aspx', { CID: item.id })
    const doc = attachment(load(await readCapture(caseName)), item, row, 'TAX DEED')
    verify(pdfName, clerk + 'ShowPDF.aspx', { D: doc, B: '1' })
    const pages = ocr(readCaptureBytes(pdfName), { pages: 25 })
    if (!pages.length || pages.length >= 25) throw Error('Unverified page count')
    reports.push({ item, doc, pages, refs: ['index', caseName, pdfName] })
  }
  const transactions = new Map()
  const identity = (book, page) => Number(book) + '/' + Number(page)
  for (const { item, pages, refs, doc } of reports) {
    const front = pages
      .map(text)
      .filter((page) => /Tax Deed File Number/i.test(page) && /Parcel ID Number/i.test(page))
    if (front.length !== 1) throw Error('Missing or ambiguous tax deed')
    const body = front[0]
    const stamp = body.match(/CFN\s*(\d{10}),?\s*OR BK\s*(\d+)\s*PAGE\s*(\d+)/i)
    if (
      !stamp ||
      body.match(/Tax Deed File Number:?\s*(\d+)/i)?.[1] !== item.file ||
      body.match(/Parcel ID Number:?\s*(\d+)/i)?.[1] !== key
    )
      throw Error('Unmatched Clerk deed stamp or account')
    const [, instrument_number, book, page] = stamp
    // The SOLD row identifies the winning bid. Do not use the opening bid, deposit,
    // documentary stamp tax, or OCR of the handwritten consideration.
    const price = Number(item.price.replace(/[$,]/g, ''))
    const date = item.date.match(/^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/)
    if (!(price > 0) || !date) throw Error('Invalid completed tax sale')
    const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(date[1]) + 1
    const iso = [date[3], String(month).padStart(2, '0'), date[2].padStart(2, '0')].join('-')
    if (!month || new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid transfer date')
    const geo = body
      .match(/GEO NUMBER\s*(?:Description of lands:\s*)?(\d\d ?\d{4}-[A-Z0-9.*-]+)/i)?.[1]
      ?.replace('--', '-*-')
    const sold = body.match(/On the (\d+)(?:st|nd|rd|th) day of ([A-Z][a-z]+), (\d{4})/i)
    if (
      geo !== id ||
      !sold ||
      Number(sold[1]) !== Number(date[2]) ||
      sold[2].slice(0, 3) !== date[1] ||
      sold[3] !== date[3] ||
      body.match(/Tax Certificate Numbered (\d+)/i)?.[1] !== item.certificate
    )
      throw Error('Conflicting tax deed parcel, date or certificate')
    const buyer = body
      .match(/It was sold to ([A-Z0-9 ,.&'-]+ LLC) address /)?.[1]
      ?.replace(/[.,] LLC$/, ' LLC')
    const deed = { instrument_number, book, page, deed_type: 'Tax Deed' }
    transactions.set(identity(book, page), { price, date: iso, deed, refs, doc, buyer })
  }
  // These roll slots identify month and year only. Never fabricate the day.
  for (const i of [1, 2]) {
    const price = row['SALE_PRC' + i],
      book = text(row['OR_BOOK' + i]),
      page = text(row['OR_PAGE' + i]),
      instrument_number = text(row['CLERK_NO' + i])
    if (!row['SALE_YR' + i] || text(row['M_PAR_SAL' + i])) continue
    if (!(price > 0) || !(instrument_number || (book && page)))
      throw Error('Insufficient single-parcel sale evidence')
    const ref = book && page ? identity(book, page) : instrument_number
    const prev = transactions.get(ref)
    if (prev) {
      if (prev.price !== price) throw Error('Conflicting deed consideration')
      prev.refs.push('roll')
    } else
      transactions.set(ref, {
        price,
        date: null,
        deed: {
          book: book || undefined,
          page: page || undefined,
          instrument_number: instrument_number || undefined,
        },
        refs: ['roll'],
      })
  }
  let i = 0
  for (const { price, date, deed, refs, doc, buyer } of transactions.values()) {
    const sale = 'sales_history_' + i
    await emit(sale, { ownership_transfer_date: date, purchase_price_amount: price }, refs)
    await link('property_has_sales_history', 'property', sale)
    const file = doc ? 'file_' + (i + 2) : 'file_1'
    if (doc) {
      await emit(
        file,
        {
          name: 'Brevard tax deed ' + deed.instrument_number,
          file_format: 'pdf',
          original_url: clerk + 'ShowPDF.aspx?D=' + doc + '&B=1',
        },
        [refs[2]],
      )
      await link('property_has_file', 'property', file)
    }
    await link('sales_history_has_file', sale, file)

    i++
  }
  if (!i) throw Error('No documented transfer')
}
