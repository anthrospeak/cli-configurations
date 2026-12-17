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
  await emit('parcel', { parcel_identifier: id })
  const index = requests.get('index')
  if (
    index.url !== clerk + 'SearchCases.aspx' ||
    index.method !== 'POST' ||
    !index.body.split('&').includes('txtValue=' + key)
  )
    throw Error('Wrong index query')
  const reports = []
  for (const item of cases(load(await readCapture('index')), key)) {
    if (!requests.has('case' + item.id)) continue
    const caseName = 'case' + item.id,
      pdfName = 'pdf' + item.id
    verify(caseName, clerk + 'casedetail.aspx', { CID: item.id })
    const doc = attachment(load(await readCapture(caseName)), item, row, 'TITLE SEARCH/O&E')
    verify(pdfName, clerk + 'ShowPDF.aspx', { D: doc, B: '1' })
    const pages = ocr(readCaptureBytes(pdfName), { pages: 25, engines: true }).map(
      (p) => p.livetext || p.tesseract || p.vision || '',
    )
    if (!pages.length || pages.length >= 25) throw Error('Unverified page count')
    reports.push({ item, doc, pages, refs: ['index', caseName, pdfName] })
  }
  const loans = new Map()
  for (const { item, pages, refs } of reports) {
    const report = pages.join('\n').replace(/[ \t]+/g, ' ')
    const flat = text(report)
    const site = [row.PHY_ADDR1, row.PHY_CITY, 'FL', row.PHY_ZIPCD].map(text).join(' ')
    const pin = flat.match(/PARCEL IDENTIFICATION NUMBER:\s*([A-Z0-9*.-]+)/i)?.[1]
    const printed = id.replace(/^(\d\d)[ ](\d\d)(\d\d)-/, '$1-$2-$3-')
    if (
      !/COUNTY, STATE: BREVARD, FL/i.test(flat) ||
      flat.match(/ACCOUNT #\s*(\d+)/)?.[1] !== key ||
      flat.match(/TAX DEED APPLICATION #\s*(\d+)/)?.[1] !== item.file ||
      pin !== printed ||
      flat.match(/PROPERTY ADDRESS: (.*?) OWNER OF RECORD/i)?.[1] !== site ||
      flat.match(/PROPERTY INFORMATION REPORT ORDER DATE/gi)?.length !== 1
    )
      throw Error('Title report parcel, account, application or situs mismatch')
    if (/unable to (?:verify|determine) the property|may not affect|does not encumber/i.test(flat))
      throw Error('Uncertain mortgage collateral')
    const add = (book, page, holder) => {
      const loanId = '12009:' + book + '/' + page
      if (!loans.has(loanId)) loans.set(loanId, { book, page, holder, refs: new Set() })
      const loan = loans.get(loanId)
      if (holder && loan.holder && holder !== loan.holder) throw Error('Conflicting report holders')
      for (const ref of refs) loan.refs.add(ref)
    }
    // Read original mortgages only. Assignments, satisfactions, judgments and
    // modifications have their own OR numbers and are never new loans.
    if (!flat.includes('LEGAL DESCRIPTION: ' + text(card.LEGAL_DESC) + ' '))
      throw Error('Conflicting legal description')
    const section = report.match(
      /MORTGAGE HOLDER OF RECORD:([\s\S]*?)LIENHOLDERS AND OTHER INTERESTED PARTIES/i,
    )?.[1]
    if (!section) throw Error('No isolated holder section')
    const cites = [...section.matchAll(/\bOR:\s*(\d+),\s*Page:\s*(\d+)(?=\s|$)/gi)]
    if (cites.length !== (section.match(/\bOR:/gi) || []).length)
      throw Error('Unclear holder recording number')
    for (const [i, cite] of cites.entries()) {
      const after = text(section.slice(cite.index + cite[0].length, cites[i + 1]?.index))
      if (/\(Per Assignment of Mortgage\b/i.test(after)) continue
      if (!/\(Per Mortgage[.)]/i.test(after)) throw Error('Ambiguous mortgage reference')
      const before = section.slice(0, cite.index).trim().split('\n').at(-1)
      const holder = /^[A-Z][A-Z0-9 .,&'/-]+$/.test(before) ? before : null
      add(cite[1], cite[2], holder)
    }
    const other = report.split(/OTHER INSTRUMENTS ASSOCIATED WITH PROPERTY BUT NO NOTICE REQUIRED:/i)[1]
    if (!other) throw Error('Incomplete property information report')
    const originals = other.match(/^\s*Mortgage OR:/gim) || []
    if (
      originals.length !==
      [...other.matchAll(/^\s*Mortgage OR:\s*(\d+),\s*Page:\s*(\d+)(?=\s|$)/gim)].length
    )
      throw Error('Unclear mortgage recording number')
    for (const m of other.matchAll(/^\s*Mortgage OR:\s*(\d+),\s*Page:\s*(\d+)(?=\s|$)/gim))
      add(m[1], m[2], null)
  }
  if (!loans.size) throw Error('No unambiguous recorded mortgage in public title reports')
  let i = 0
  for (const [loan_identifier, { book, page, holder, refs }] of loans) {
    const loan = 'loan_' + i,
      deed = 'deed_' + i++
    await emit(
      loan,
      {
        loan_identifier,
        lender_name: holder,
        borrower_count: null,
        end_date: null,
        lien_priority_type: null,
        loan_amount: null,
        loan_closing_date: null,
        loan_purpose_type: null,
        mortgage_type: null,
        note_amount: null,
        note_date: null,
        note_rate_percent: null,
        occupancy: null,
        prepayment_penalty_indicator: null,
        recording_date: null,
        mers_mortgage_identification_number: null,
        loan_term_months: null,
        interest_rate_type: null,
        trustee_name: null,
        property_address_as_written: null,
        condominium_rider_indicator: null,
        planned_unit_development_rider_indicator: null,
      },
      [...refs, 'card', 'roll'],
    )
    await emit(deed, { deed_type: 'Mortgage', book, page }, [...refs])
    await link('loan_has_deed', loan, deed)
    await link('parcel_has_loan', 'parcel', loan)
    await link('loan_has_address', loan, 'normalized_address')
  }
}
