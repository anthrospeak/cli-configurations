const root = 'https://services5.arcgis.com/ROBnTHSNjoZ2Wm1P/arcgis/rest/services/'
const parcels = root + 'Parcels/FeatureServer/0/query'
const notices = 'https://www.capublicnotices.com/getitems.cfm'
// The publisher indexes the book letter separately from the three book digits.
// Some notices omit a zero subparcel. Require the entire APN in the notice itself.
function keyword(id) {
  const [, book, letter, page, lot, sub] = /^(\d+)([A-Z]?)-(\d+)-(\d+)(?:-(\d+))?$/.exec(id)
  return (
    book.padStart(3, '0') +
    letter +
    '-' +
    page.padStart(4, '0') +
    '-' +
    lot.padStart(3, '0') +
    (sub ? '-' + sub.padStart(2, '0') : '')
  )
}
function rows(data) {
  if (data.ERROR || !Array.isArray(data.DATA?.DATA) || !data.DATA.DATA.length)
    throw Error('Missing trustee notices')
  const fields = data.DATA.COLUMNS.split(',')
  return data.DATA.DATA.map((values) =>
    Object.fromEntries(fields.map((key, i) => [key, values[i]])),
  )
}

const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const aliases = {
  AVENUE: 'AVE',
  STREET: 'ST',
  DRIVE: 'DR',
  ROAD: 'RD',
  LANE: 'LN',
  PLACE: 'PL',
  TERRACE: 'TER',
  COURT: 'CT',
  CIRCLE: 'CIR',
  BOULEVARD: 'BLVD',
  PARKWAY: 'PKWY',
  HIGHWAY: 'HWY',
  TRAIL: 'TRL',
}
function street(line) {
  const words = text(line).replace(/\./g, '').split(' ')
  const last = words.length - 1
  if (last > 0 && Object.hasOwn(aliases, words[last])) words[last] = aliases[words[last]]
  return words.join(' ')
}
function address(row) {
  const parts = street(row.SitusStreetName).split(' ')
  const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    parts.length > 1 &&
    /^(AVE|ST|DR|RD|TER|LN|CT|WAY|PL|BLVD|CIR|TRL|PKWY|CMN|PLZ|LOOP|SQ|HWY|PT|PATH|WALK|ROW|ALY|VW|CV|GLN|RDG|HTS|VIS|XING|EXPY|RUN|PARK|BND|HL|GRV|CRK)$/.test(
      parts[parts.length - 1],
    )
      ? parts.pop()
      : null
  const number = text(row.SitusStreetNumber),
    city = text(row.SitusCity),
    zip = text(row.SitusZip)
  if (!number || !parts.join(' ') || !city || !/^\d{5}$/.test(zip))
    throw Error('Incomplete Alameda situs')
  return {
    street_number: number,
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: text(row.SitusUnit) || null,
    route_number: null,
    city_name: city,
    county_name: 'Alameda',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: /^\d{4}$/.test(text(row.SitusZip_4)) ? text(row.SitusZip_4) : null,
  }
}

function printParcel(value) {
  const parts = value.split('-').map((p) => p.replace(/^0+(?=\d)/, ''))
  if (parts[3] === '0') parts.pop()
  return parts.join('-')
}
function recordedDate(value) {
  const [m, d, y] = value.split('/')
  const date = y + '-' + m.padStart(2, '0') + '-' + d.padStart(2, '0')
  if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
    throw Error('Invalid recording date')
  return date
}

// Trustors are parties to the security instrument. Their count does not
// establish the number of borrowers on the note.
function parties(s) {
  const named =
    /(?:Trustor:|executed by:) (.{1,180}?)(?:\s*, as Trustor| Duly Appointed Trustee:| WILL SELL AT PUBLIC)/i.exec(
      s,
    )?.[1]
  if (!named) return []
  const company = /^(.+?), A CALIFORNIA (?:LIMITED LIABILITY COMPANY|CORPORATION)$/i.exec(named)
  if (company)
    return [{ type: 'company', value: { name: company[1], sunbiz_document_number: null } }]
  const people = named
    .replace(/, AS JOINT TENANTS$/i, '')
    .replace(/, AN? (?:UNMARRIED|SINGLE) (?:MAN|WOMAN)/gi, '')
    .replace(/, AS TRUSTEE OF THE .+ TRUST DATED .+$/i, '')
    .split(/,? AND /i)
  const title = (name) => name[0].toUpperCase() + name.slice(1).toLowerCase()
  return people.flatMap((name) => {
    if (/\b(?:CORP|INC|LLC|TRUST|BANK|COMPANY|TRUSTEE|ET AL)\b/i.test(name)) return []
    const parts = /^([A-Z]+) (?:([A-Z]+) )?([A-Z]+)$/i.exec(name)
    return parts
      ? [
          {
            type: 'person',
            value: {
              birth_date: null,
              prefix_name: null,
              suffix_name: null,
              us_citizenship_status: null,
              veteran_status: null,
              first_name: title(parts[1]),
              middle_name: parts[2] ? title(parts[2]) : null,
              last_name: title(parts[3]),
            },
          },
        ]
      : []
  })
}

// Parse one publisher row at a time. A keyword hit may be a different
// subparcel, a lien or an unrelated county using the same APN.
function trust(item, row) {
  if (item.NOTICETYPE !== 'TRUSTEE SALE') return null
  const s = item.ADTEXT.replace(/<[^>]*>/g, ' ')
    .replace(/&#0*39;|&rsquo;|’/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ndash;/gi, '–')
    .replace(/\s+/g, ' ')
    .trim()
  const labelled = /\bA\.?P\.?N\.?\s*:\s*(\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?)\b/i.exec(s)
  if (!labelled || printParcel(labelled[1]) !== row.APN) return null
  if (
    !/NOTICE OF TRUSTEE'S SALE/i.test(s) ||
    !/YOU ARE IN DEFAULT UNDER A DEED OF TRUST,? DATED \d{1,2}\/\d{1,2}\/\d{4}/i.test(s)
  )
    return null
  const apns = s.match(/\b\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?\b/gi) || []
  if (apns.some((a) => printParcel(a) !== row.APN) || row.SitusUnit?.trim())
    throw Error('Multiple parcels or unmatched unit')
  if (
    /(?:assignment of (?:the )?deed of trust|modification (?:agreement )?recorded|substitution of trustee recorded)/i.test(
      s,
    )
  )
    throw Error('Unresolved additional recording')
  const matches = [
    ...s.matchAll(
      /\bRecorded (?:on )?(\d{1,2}\/\d{1,2}\/\d{4}) as Instrument No\. (\d{10})(?: in book [XNA\/-]*\s*,? page(?: [XNA\/-]+)?)? of Official Records in the office of the (?:County )?Recorder of Alameda County, (?:State of )?California\b/gi,
    ),
  ]
  if (
    matches.length !== 1 ||
    s.match(/\b(?:19|20)\d{8}\b/g)?.length !== 1 ||
    s.match(/YOU ARE IN DEFAULT UNDER/gi)?.length !== 1
  )
    throw Error('Ambiguous trust deed recording')
  const rec = matches[0],
    instrument = rec[2],
    date = recordedDate(rec[1])
  const before = s.slice(0, rec.index)
  const label = /Duly Appointed Trustee: (.{1,100}?) (?:Deed of Trust )?$/i.exec(before)
  const appointed =
    /\b(?:AM|PM)\s*, (.{1,90}?)(?:, AS TRUSTEE|,) as (?:the )?duly appointed Trustee under and pursuant to Deed of Trust $/i.exec(
      before,
    )
  if (!date.startsWith(instrument.slice(0, 4)) || (!appointed && !label))
    throw Error('Not a dated original trust deed')
  const sites = [
    ...s.matchAll(
      /(?:purported to be|designation of (?:purported )?real property|property address)\s*:\s*(\d+ [A-Z0-9 .,'#-]{1,105}?,? CA \d{5}(?:-\d{4})?)\b/gi,
    ),
  ].map((m) => m[1])
  const ending = ' ' + text(row.SitusCity) + ' CA ' + text(row.SitusZip)
  const labels = s.match(
    /(?:purported to be|designation of (?:purported )?real property|property address)\s*:/gi,
  )
  if (
    !sites.length ||
    labels?.length !== sites.length ||
    sites.some((site) => {
      const full = text(site.replace(/,/g, '')).replace(/-\d{4}$/, '')
      return (
        !full.endsWith(ending) ||
        street(full.slice(0, -ending.length)) !==
          street(row.SitusStreetNumber + ' ' + row.SitusStreetName)
      )
    })
  )
    throw Error('Notice collateral address mismatch')
  // A named beneficiary is a party, but these notices do not explicitly
  // identify an originator or establish current loan ownership. The
  // estimated unpaid balance and charges are not original principal.
  const beneficiary = /, as Trustor (.{2,110}?)\s*, as Beneficiary WILL SELL AT PUBLIC/i.exec(
    s,
  )?.[1]
  const named = parties(s)
  if (
    beneficiary &&
    /\b(?:LLC|INC|CORP|INVESTMENTS|BANK)\.?$/i.test(beneficiary) &&
    !/NOMINEE|MERS|MORTGAGE ELECTRONIC REGISTRATION/i.test(beneficiary)
  ) {
    named.push({ type: 'company', value: { name: beneficiary, sunbiz_document_number: null } })
  }
  const trustee = (label || appointed)[1].replace(/, A CALIFORNIA CORPORATION$/i, '')
  const loan = {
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
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
    loan_identifier: '06001:' + instrument,
    recording_date: date,
    trustee_name: trustee,
    lender_name: null,
    property_address_as_written: sites[sites.length - 1],
  }
  return { instrument, loan, parties: named }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  function request(name) {
    const matches = captures.filter((c) => c.name === name)
    if (matches.length !== 1) throw Error('Expected one capture ' + name)
    return matches[0].request
  }
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function emit(name, value, origin, type = name) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + origin)
  }
  const id = /^APN='(\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?)'$/.exec(
    request('parcel').multiValueQueryString.where[0],
  )?.[1]
  if (
    !id ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    (input.parcel_id && input.parcel_id !== id)
  )
    throw Error('Parcel input mismatch')
  async function features(name, url, key) {
    const r = request(name)
    const d = JSON.parse(await readCapture(name))
    if (
      r.url !== url ||
      r.multiValueQueryString.where[0] !== key + "='" + id + "'" ||
      d.error ||
      d.exceededTransferLimit ||
      !Array.isArray(d.features) ||
      d.features.some((x) => text(x.attributes[key]) !== id)
    )
      throw Error('Invalid ' + name + ' response or parcel mismatch')
    await source(name)
    return d.features
  }
  const data = await features('parcel', parcels, 'APN')
  if (data.length !== 1) throw Error('Ambiguous Alameda parcel')
  const feature = data[0],
    row = feature.attributes
  if (row.PrintParcel !== id || row.APN_SORT !== row.SortParcel || row.APN !== id)
    throw Error('Print parcel mismatch')
  const site = address(row)
  if (
    !site.unit_identifier &&
    text(row.SitusAddress) !==
      text([row.SitusStreetNumber, row.SitusStreetName, row.SitusCity, row.SitusZip].join(' '))
  )
    throw Error('Conflicting county situs')
  await emit('normalized_address', site, 'parcel')

  await emit('parcel', { parcel_identifier: id }, 'parcel')

  const pages = captures.filter((c) => /^notices\d+$/.test(c.name))
  const loans = new Map()
  const seen = new Set()
  let expected = 0,
    count = 0
  for (let i = 1; i <= pages.length; i++) {
    const origin = 'notices' + i,
      req = request(origin),
      q = req.multiValueQueryString
    if (
      req.url !== notices ||
      q.keyword[0] !== keyword(id) ||
      q.page[0] !== String(i) ||
      q.stype[0] !== 'ads'
    )
      throw Error('Notice search mismatch')
    const batch = rows(JSON.parse(await readCapture(origin)))
    await source(origin)
    if (!expected) expected = batch[0].TOTALRECORDS
    for (const entry of batch) {
      if (entry.TOTALRECORDS !== expected || !entry.HTMLPATH || seen.has(entry.HTMLPATH))
        throw Error('Inconsistent notice pagination')
      seen.add(entry.HTMLPATH)
      count++
      const record = trust(entry, row)
      if (!record) continue
      const old = loans.get(record.instrument)
      if (old) {
        if (
          old.loan.recording_date !== record.loan.recording_date ||
          text(old.loan.trustee_name) !== text(record.loan.trustee_name) ||
          JSON.stringify(old.parties) !== JSON.stringify(record.parties)
        )
          throw Error('Conflicting deed evidence')
        old.sources.add(origin)
      } else loans.set(record.instrument, { ...record, sources: new Set([origin]) })
    }
  }
  if (count !== expected || !loans.size) throw Error('No complete matching recorded trust deeds')
  const ordered = [...loans.values()].sort((a, b) => b.instrument.localeCompare(a.instrument))
  for (const [i, record] of ordered.entries()) {
    const { instrument, loan, sources } = record
    const name = 'loan_' + instrument,
      deed = 'deed_' + instrument
    await writeJson(name, loan)
    await writeJson(deed, { deed_type: 'Deed of Trust', instrument_number: instrument })
    for (const origin of sources) {
      await link('loan_has_source_http_request', name, 'source_http_request_' + origin)
      await link('deed_has_source_http_request', deed, 'source_http_request_' + origin)
    }
    // Only one loan_has_deed slot. All deeds retain the recorder number.
    if (!i) await link('loan_has_deed', name, deed)
    await link('loan_has_address', name, 'normalized_address')
    await link('parcel_has_loan', 'parcel', name)
    for (const [j, { type, value }] of record.parties.entries()) {
      const key = type + '_' + instrument + '_' + j
      await emit(key, value, [...sources][0], type)
      await link(type + '_has_loan', key, name)
    }
  }
}
