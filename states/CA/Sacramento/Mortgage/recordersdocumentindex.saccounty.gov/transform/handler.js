export const config = { timeoutMs: 300000 }

function clean(value) {
  return String(value ?? '').trim() || null
}

function address(line, city, postal, unit) {
  const town = clean(city)?.toUpperCase()
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(postal))
  const invalid = /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNNAMED|NONE|NULL|TBD|TBA|N\/A|NO ADDRESS|NO SITUS|NO STREET|NOT ASSIGNED|NOT PROVIDED|NOT APPLICABLE|UNSPECIFIED|N A|NOT AVAILABLE|VACANT|PLACEHOLDER|DUMMY|INVALID)\b/
  let street = String(line ?? '').toUpperCase().trim().replace(/\./g, '').replace(/\s+/g, ' ')
  const secondary = /,?\s+(?:NO\s*#|#|(?:APT|UNIT|STE|SUITE|SPACE)\s+#?)\s*([A-Z0-9-]+)$/.exec(street)
  const separate = clean(unit)?.toUpperCase().replace(/^(?:APT |UNIT |STE |SUITE |SPACE |#)\s*/, '')
  if (secondary && separate && secondary[1] !== separate) throw Error('Conflicting unit identifiers')
  const identifier = separate ?? secondary?.[1] ?? null
  if (secondary) street = street.slice(0, secondary.index)
  if (!town || !/^[A-Z][A-Z '-]*$/.test(town) || invalid.test(town) || !zip || !/^9[56]/.test(zip[1]) ||
      !/^[1-9]\d*[A-Z]? [A-Z0-9 '-]+$/.test(street) || invalid.test(street) ||
      /\b(?:APT|UNIT|SUITE|STE|SPACE)\b/.test(street) ||
      (identifier != null && (/^0+$/.test(identifier) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(identifier) || invalid.test(identifier))))
    throw Error('Invalid or incomplete Sacramento situs')
  const tokens = street.split(' ')
  const number = tokens.shift()
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = tokens.length > 1 && direction.test(tokens.at(-1)) ? tokens.pop() : null
  const expanded = { STREET: 'St', AVENUE: 'Ave', ROAD: 'Rd', BOULEVARD: 'Blvd', DRIVE: 'Dr', PLACE: 'Pl',
    COURT: 'Ct', LANE: 'Ln', CIRCLE: 'Cir', HIGHWAY: 'Hwy', PARKWAY: 'Pkwy', TERRACE: 'Ter', TRAIL: 'Trl' }
  const suffixes = 'St Ave Rd Blvd Way Dr Pl Ct Ln Cir Hwy Pkwy Ter Loop Trl Sq Aly Expy Plz Mall Walk Path'.split(' ')
  const suffix = expanded[tokens.at(-1)] ?? suffixes.find(s => s.toUpperCase() === tokens.at(-1))
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (!/[A-Z]/.test(name) || tokens.some(s => direction.test(s)) || /\b(?:ST|AVE|RD|BLVD|WAY|DR|CT|LN) \d/.test(name))
    throw Error('Missing or ambiguous street name')
  return {
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: name, street_suffix_type: suffix ?? null, route_number: null, unit_identifier: identifier,
    city_name: town, county_name: 'Sacramento', state_code: 'CA', country_code: 'US',
    postal_code: zip[1], plus_four_postal_code: zip[2] ?? null,
  }
}

function situs(parcel, request) {
  if (typeof parcel?.APN !== 'string' || !/^\d{14}$/.test(parcel.APN) || /^0+$/.test(parcel.APN) ||
      request?.url !== 'https://assessorparcelviewer.saccounty.gov/GISWebService/api/gisapps/parcels/public/' + parcel.APN ||
      request.method !== 'GET' || (parcel.APN_DASH && parcel.APN_DASH.replace(/-/g, '') !== parcel.APN))
    throw Error('Assessor parcel mismatch')
  const site = address(parcel.SitusAddress1, parcel.City, parcel.SitusZip, parcel.Unit)
  if (clean(parcel.FullAddress)) {
    const full = address(parcel.FullAddress, parcel.City, parcel.SitusZip, parcel.Unit)
    if (Object.keys(site).some(key => full[key] !== site[key])) throw Error('Conflicting assessor street or unit')
  }
  const locality = clean(parcel.SitusAddress2)?.toUpperCase()
  const cityZip = /^([A-Z '-]+),?\s+CA\s+(\d{5})(?:-?(\d{4}))?$/.exec(locality)
  if (locality && (!cityZip || cityZip[1].trim() !== site.city_name || cityZip[2] !== site.postal_code ||
      (cityZip[3] && site.plus_four_postal_code && cityZip[3] !== site.plus_four_postal_code)))
    throw Error('Conflicting assessor city or ZIP')
  return site
}

// The Daily Recorder uses linearized PDFs with literal text in Flate page streams.
// Keep pages separate. Never concatenate notices across columns of another page.
function* pages(bytes, issue) {
  if (bytes.length > 16000000) throw Error('Daily Recorder issue too large')
  const pdf = binaryString(bytes)
  const streams = new Map()
  for (const m of pdf.matchAll(/\b(\d+) 0 obj\s*<<\s*\/Filter\s*\/FlateDecode\s*\/Length\s+(\d+)\s*>>\s*stream\r?\n/g)) {
    const start = m.index + m[0].length
    streams.set(m[1], bytes.subarray(start, start + Number(m[2])))
  }
  let count = 0
  for (const page of pdf.matchAll(/\b\d+ 0 obj\s*<<\s*\/Contents\s*(\[(?:\s*\d+ 0 R\s*)+\]|\d+ 0 R)/g)) {
    if (++count > 100) throw Error('Too many pages')
    let raw = ''
    for (const ref of page[1].matchAll(/(\d+) 0 R/g)) {
      const stream = streams.get(ref[1])
      if (!stream || raw.length > 1000000) throw Error('Unsupported newspaper PDF layout')
      raw += inflate(stream)
    }
    const text = [...raw.matchAll(/\(((?:[^()\\]|\\.)*)\)/g)].map(m => m[1]).join('')
      .replace(/\\222|’/g, "'").replace(/\\([()\\])/g, '$1')
      .toUpperCase().replace(/\s+/g, ' ').replace(/- /g, '-')
    const [year, month, day] = issue.split('-')
    const months = 'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(' ')
    const header = text.slice(0, 150)
    if (!header.includes('THE DAILY RECORDER') || !header.includes(months[Number(month) - 1] + ' ' + Number(day) + ', ' + year))
      throw Error('Daily Recorder issue date mismatch')
    yield { text, page: count }
  }
  if (!count || count !== Number(/\/Linearized\s+1\b[^>]*?\/N\s+(\d+)/.exec(pdf)?.[1]))
    throw Error('Incomplete Daily Recorder PDF')
}

// Bounded RFC 1951 decoder adapted from the San Diego sale report handler.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Unsupported report compression')
  let bit = 16
  function bits(count) {
    const i = bit >> 3
    const n = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> (bit & 7)
    bit += count
    if (bit > (bytes.length - 4) * 8) throw Error('Truncated report stream')
    return n & ((1 << count) - 1)
  }
  // Canonical Huffman codes, grouped by bit length (RFC 1951).
  function decoder(lengths) {
    const codes = []
    let next = 0
    for (let width = 1; width <= 15; width++) {
      next <<= 1
      codes[width] = []
      lengths.forEach((length, symbol) => {
        if (length === width) codes[width][next++] = symbol
      })
    }
    return () => {
      let code = 0
      for (let width = 1; width <= 15; width++) {
        code = code * 2 + bits(1)
        if (codes[width][code] !== undefined) return codes[width][code]
      }
      throw Error('Invalid compressed code')
    }
  }
  function tables(type) {
    if (type === 1)
      return [
        decoder(
          Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
        ),
        decoder(Array(32).fill(5)),
      ]
    if (type !== 2) throw Error('Unsupported compression block')
    const literals = bits(5) + 257,
      distances = bits(5) + 1,
      count = bits(4) + 4
    const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
    const sizes = Array(19).fill(0)
    for (let i = 0; i < count; i++) sizes[order[i]] = bits(3)
    const read = decoder(sizes)
    const lengths = []
    while (lengths.length < literals + distances) {
      const symbol = read()
      if (symbol < 16) lengths.push(symbol)
      else {
        const repeat = symbol === 16 ? bits(2) + 3 : symbol === 17 ? bits(3) + 3 : bits(7) + 11
        const value = symbol === 16 ? lengths[lengths.length - 1] : 0
        for (let n = 0; n < repeat; n++) lengths.push(value)
      }
    }
    return [decoder(lengths.slice(0, literals)), decoder(lengths.slice(literals))]
  }

  const bases = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
  ]
  const output = []
  let last
  do {
    last = bits(1)
    const [literal, distance] = tables(bits(2))
    for (;;) {
      if (output.length > 1048576) throw Error('Report page too large')
      const code = literal()
      if (code === 256) break
      if (code < 256) {
        output.push(code)
        continue
      }
      if (code > 285) throw Error('Invalid match length')
      const index = code - 257
      const length = bases[index] + bits(index === 28 ? 0 : Math.max(0, (index >> 2) - 1))
      const d = distance(),
        extra = (d >> 1) - 1
      const offset = d < 4 ? d + 1 : ((2 + (d & 1)) << extra) + 1 + bits(extra)
      if (offset > output.length || d >= 30) throw Error('Invalid match offset')
      for (let j = 0; j < length; j++) output.push(output[output.length - offset])
    }
  } while (!last)
  let a = 1,
    b = 0
  for (const v of output) {
    a = (a + v) % 65521
    b = (b + a) % 65521
  }
  const checksum = bytes.slice(-4).reduce((n, v) => n * 256 + v, 0)
  if (checksum !== b * 65536 + a) throw Error('Bad report checksum')
  return binaryString(output)
}

function binaryString(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 4096)
    text += String.fromCharCode(...bytes.slice(i, i + 4096))
  return text
}

function validDate(date) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date
}

function recordingDate(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  if (!m) return null
  const date = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  return validDate(date) ? date : null
}

// Require a complete, single trustee sale between newspaper publication IDs.
// Never take an APN from the tail of another notice or the sale venue as situs.
function parseSale(block) {
  const headings = [...block.matchAll(/\bNOTICE OF TRUSTEE(?:'S|S)? SALE\b/g)]
  if (headings.length !== 1 || headings[0].index > 350 ||
      !/^(?:TRUSTEE SALES )?(?:T\.?S\.?\s*NO\b|NOTICE OF TRUSTEE)/.test(block)) return
  const filing = /\bRECORDED (?:ON )?(\d{1,2}\/\d{1,2}\/\d{4}),? AS INSTRUMENT (?:NO\.?|NUMBER|#)\s*(\d{12})\b/.exec(block)
  if (!filing || filing.index < headings[0].index || filing.index > 3000 ||
      !/\bDEED OF TRUST\b/.test(block.slice(headings[0].index, filing.index)) ||
      !/SACRAMENTO COUNTY/.test(block.slice(filing.index, filing.index + 240)) ||
      block.match(/\b\d{12}\b/g)?.length !== 1) return
  const recorded = recordingDate(filing[1])
  const id = filing[2]
  if (!recorded || id.slice(0, 8) !== recorded.replace(/-/g, '')) return
  const labels = [...block.matchAll(/\bA\.?P\.?N\.?\s*:?\s*(\d{3}-\d{4}-\d{3}-\d{4})\b/g)]
  const apns = new Set(block.match(/\b\d{3}-\d{4}-\d{3}(?:-\d{4})?\b/g))
  if (!labels.length || labels[0].index > 400 || apns.size !== 1 ||
      labels.length !== block.match(/\bA\.?P\.?N\b/g)?.length) return
  const addresses = [...block.matchAll(/\bSTREET ADDRESS (?:OR|AND) OTHER COMMON DESIGNATION[^:;]{0,130}:\s*([^:;]{1,140}?\bCA(?:LIFORNIA)?\s+\d{5}(?:-\d{4})?)\b/g)]
  if (addresses.length !== 1 || addresses[0].index <= filing.index) return
  const end = addresses[0].index + addresses[0][0].length
  const body = block.slice(0, end)
  if (!/^\s*[.,]?\s*(?:A\.?P\.?N\b|LEGAL DESCRIPTION|THE UNDERSIGNED|$)/.test(block.slice(end)) ||
      body.match(/\bT\.?S\.?\s*NO\b/g)?.length !== 1 ||
      body.match(/\bYOU ARE IN DEFAULT\b/g)?.length !== 1 ||
      /\b(?:PPP\s*#|SC\s*-?\s*\d{6,8}|NOTICE OF (?!TRUSTEE|SALE))/.test(body)) return
  const header = block.slice(0, filing.index)
  const property = /\bPROPERTY ADDRESS:\s*([^:;]{1,140}?\bCA(?:LIFORNIA)?\s+\d{5}(?:-\d{4})?)\b/.exec(header)
  const normalize = line => line.replace(/[.,]/g, '').replace(/\s+/g, ' ')
  if (header.includes('PROPERTY ADDRESS:') && (!property || normalize(property[1]) !== normalize(addresses[0][1]))) return
  const prefix = header.trim()
  const trustee = prefix.match(/\bDULY APPOINTED TRUSTEE:\s*([A-Z0-9][A-Z0-9 &.,'-]{1,100}?)(?: DEED OF TRUST)?$/)?.[1] ??
    prefix.match(/\b[AP]\.?M\.?, ([A-Z][A-Z0-9 &,'-]{1,90} (?:LLC|INC\.?|CORP\.?|CORPORATION)),? AS (?:THE )?DULY APPOINTED TRUSTEE,? UNDER AND PURSUANT TO DEED OF TRUST$/)?.[1] ?? null
  return { id, recorded, apn: labels[0][1].replace(/-/g, ''), street: addresses[0][1], trustee }
}

function sales(bytes, issue) {
  const results = new Map()
  const counts = new Map()
  for (const { text, page } of pages(bytes, issue)) {
    for (const id of text.match(/\b\d{12}\b/g) ?? []) counts.set(id, (counts.get(id) ?? 0) + 1)
    const blocks = text.split(/\bSC\s*-\s*\d{6,8}\s*#/)
    for (const block of blocks.slice(1, -1)) {
      const sale = parseSale(block.trim())
      if (sale && sale.recorded <= issue) results.set(sale.id, { ...sale, page })
    }
  }
  for (const id of results.keys()) if (counts.get(id) !== 1) results.delete(id)
  return results
}

export async function handler({ input, readCapture, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures.find(c => c.name === 'instrument')?.request
  const query = request?.multiValueQueryString
  const result = JSON.parse(await readCapture('instrument'))
  const row = result?.SearchResults?.[0]
  const id = String(row?.PrimaryDocNumber)
  if (captures.length !== 3 || request?.method !== 'GET' ||
      request.url !== 'https://recordersdocumentindex.saccounty.gov/SearchService/api/Search/GetSearchResults' ||
      result?.SearchResults?.length !== 1 || Number(result.ResultCount) !== 1 || !/^\d{12}$/.test(id) ||
      query?.DocNumberFrom?.length !== 1 || query.DocNumberFrom[0] !== id ||
      query?.DocNumberTo?.length !== 1 || query.DocNumberTo[0] !== id ||
      !row.FilingCode.split(/<br\s*\/?>/i).some(s => /^(?:CONSTRUCTION )?DEED OF TRUST$/i.test(s.trim())))
    throw Error('Recorder instrument mismatch')
  const recorded = recordingDate(row.DocumentDate)
  const parcel = JSON.parse(await readCapture('parcel'))
  const assessor = captures.find(c => c.name === 'parcel')?.request
  const site = situs(parcel, assessor)
  const notice = captures.find(c => /^notice-[1-9]\d?$/.test(c.name))
  const issue = /^https:\/\/www\.dailyrecorder\.news\/LegalNotices\/SAC-(\d{4}-\d{2}-\d{2})\.pdf$/.exec(notice?.request.url)?.[1]
  if (!validDate(issue) || notice.request.method !== 'GET') throw Error('Missing Daily Recorder issue')
  const evidence = sales(readCaptureBytes(notice.name), issue).get(id)
  if (!evidence || evidence.page !== Number(notice.name.slice(7)) || evidence.apn !== parcel.APN ||
      evidence.recorded !== recorded) throw Error('Notice, recording or parcel mismatch')
  const location = /^(.*?)\s*,?\s+CA(?:LIFORNIA)?\s+(\d{5}(?:-\d{4})?)$/.exec(evidence.street)
  if (!location || !location[1].endsWith(' ' + site.city_name)) throw Error('Notice city mismatch')
  const street = location[1].slice(0, -site.city_name.length).trim().replace(/,$/, '')
  const collateral = address(street, site.city_name, location[2])
  if (Object.keys(site).some(k => site[k] !== collateral[k] &&
      (k !== 'plus_four_postal_code' || (site[k] && collateral[k])))) throw Error('Notice situs mismatch')
  const { trustee } = evidence
  // A grantee or a later beneficiary does not establish the originating lender.
  const lender = null

  // The sale estimate includes unpaid debt and charges. It is not original principal.
  await writeJson('loan', {
    loan_identifier: '06067:' + id,
    recording_date: recorded,
    borrower_count: null, end_date: null, lien_priority_type: null, loan_amount: null,
    loan_closing_date: null, loan_purpose_type: null, lender_name: lender, mortgage_type: null,
    note_amount: null, note_date: null, note_rate_percent: null, occupancy: null,
    prepayment_penalty_indicator: null, mers_mortgage_identification_number: null,
    loan_term_months: null, interest_rate_type: null, trustee_name: trustee,
    property_address_as_written: null, condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  })
  await writeJson('deed', {
    instrument_number: id, deed_type: 'Deed of Trust',
    ...(row.BookNumber?.trim() ? { book: row.BookNumber.trim() } : {}),
  })
  await writeJson('normalized_address', site)
  await writeJson('parcel', { parcel_identifier: parcel.APN })
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_address', 'loan', 'normalized_address')
  for (const [name, source, entities] of [
    ['instrument', request, ['loan', 'deed']],
    ['parcel', assessor, ['parcel', 'normalized_address']],
    [notice.name, notice.request, ['loan', 'parcel']],
  ]) {
    const key = 'source_http_request_' + name.replace('-', '_')
    await writeJson(key, source)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    for (const entity of entities) await link(entity + '_has_source_http_request', entity, key)
  }
}
