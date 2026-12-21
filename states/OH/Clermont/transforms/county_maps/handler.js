const layer =
  'https://maps.clermontauditor.org/arcgis/rest/services/Parcels/ParcelsWMAS/MapServer/0/query'
const pinPattern = /^\d{6}\.\d{3}\.$/
const query = (id) => ({
  where: ["PIN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
const tidy = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcel(data, id) {
  if (
    !pinPattern.test(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (
    a.PIN !== id ||
    !Number.isSafeInteger(a.ADRNO) ||
    a.ADRNO <= 0 ||
    tidy(a.ADRADD) ||
    !tidy(a.ADRSTR) ||
    !tidy(a.ADRSUF) ||
    (tidy(a.ADRDIR) && !/^(?:N|NW|S|SW|E|NE|W|SE)$/.test(tidy(a.ADRDIR)))
  )
    throw invalidSourceRecord;
  const line = [a.ADRNO, a.ADRDIR, a.ADRSTR, a.ADRSUF]
    .map(tidy)
    .filter(Boolean)
    .join(' ')
  if (tidy(a.FULLADDR) && tidy(a.FULLADDR) !== line)
    throw Error('Full address conflict')
  const site = address(line)
  if (
    site.street_name !== tidy(a.ADRSTR) ||
    site.street_pre_directional_text !== (tidy(a.ADRDIR) || null)
  )
    throw invalidSourceRecord;
  return { a, site }
}
function address(line, unit = '') {
  const parsed =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 '-]+?)(?: (?:APT |UNIT |STE |SUITE |# *)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !parsed ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|UNNAMED|VACANT|NONE|NULL|NA|NO ADDRESS|PENDING|UNAVAILABLE|NOT ASSIGNED|MULTIPLE|UNDETERMINED|UNDEFINED|NOT AVAILABLE|NO SITUS|NO STREET|UNDEVELOPED|UNADDRESSED)\b/.test(
      line + ' ' + unit,
    )
  )
    throw invalidSourceRecord;
  const words = parsed[2].split(' ')
  const dir = (w) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(w)
  const post = dir(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    {
      AV: 'AVE',
      AVENUE: 'AVE',
      BOULEVARD: 'BLVD',
      DRIVE: 'DR',
      ROAD: 'RD',
      STREET: 'ST',
      LANE: 'LN',
      COURT: 'CT',
      PLACE: 'PL',
      CIRCLE: 'CIR',
      PARKWAY: 'PKWY',
      TERRACE: 'TER',
      TRAIL: 'TRL',
    }[last] || last
  if (
    !/^(ST|RD|DR|LN|AVE|BLVD|CT|PL|CIR|PKWY|TER|TRL|WAY|LOOP|RDG|XING|SQ|RUN|BND|PLZ|HWY|GRV|HL|VW|PT|GLN|PASS|PATH|WALK|PIKE|CV|PARK|HTS|LK|MNR|CRK|LNDG|ROW|ALY)$/.test(
      suffix,
    )
  )
    throw invalidSourceRecord;
  const pre = words.length > 1 && dir(words[0]) ? words.shift() : null
  if (
    !words.length ||
    words.some(dir) ||
    !/[A-Z]/.test(words.join('')) ||
    /\b(?:APT|UNIT|SUITE|STE|AND|OR|\d+)\b/.test(words.join(' '))
  )
    throw invalidSourceRecord;
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      /^0+$/.test(unit) ||
      (parsed[3] && unit !== parsed[3]))
  )
    throw invalidSourceRecord;
  const supplied = unit || parsed[3] || null
  if (
    supplied &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(supplied) || /^0+$/.test(supplied))
  )
    throw Error('Unit invalid')
  return {
    street_number: parsed[1],
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: supplied,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Clermont',
    state_code: 'OH',
    country_code: 'US',
  }
}
const blankLot = {
  lot_type: null,
  lot_length_feet: null,
  lot_width_feet: null,
  lot_area_sqft: null,
  landscaping_features: null,
  view: null,
  fencing_type: null,
  fence_height: null,
  fence_length: null,
  driveway_material: null,
  driveway_condition: null,
  lot_condition_issues: null,
}
// Auditor names are surname first. Skip fiduciary, ambiguous and compound forms.
function parties(label) {
  if (
    !label ||
    /\b(?:UNKNOWN|ET AL|ETAL|TRUST|TRUSTEE|TR|ESTATE|LIFE)\b/.test(label)
  )
    return []
  if (/^[A-Z0-9 .'-]+ (?:LLC|CORP|INC|LTD|COMPANY|LLP)\.?$/.test(label))
    return [['company', { name: label, sunbiz_document_number: null }]]
  if (
    /\b(?:JR|SR|II|III|IV|INC|LLC|CO|COMPANY|LTD|BANK|ASSOCIATION|CORP|CITY|VILLAGE|CHURCH|COUNTY|HOMES|PROPERTIES|SCHOOL|FAMILY|STATE|ENTERPRISES|INVESTMENTS|REALTY|LAND|GROUP|BUILDERS|CONSTRUCTION|TOWNSHIP|BOARD)\b/.test(
      label,
    )
  )
    return []
  const m =
    /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]+))?(?: & ([A-Z]{2,})(?: ([A-Z]+))?)?$/.exec(
      label,
    )
  if (!m) return []
  const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
  return (m[4] ? [2, 4] : [2]).map((i) => [
    'person',
    {
      first_name: title(m[i]),
      last_name: title(m[1]),
      middle_name: title(m[i + 1]),
      prefix_name: null,
      suffix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ])
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const primary = 'source'
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== primary)
    throw invalidSourceRecord;
  const request = captures[0].request
  const data = JSON.parse(await readCapture(primary))
  const id = data.features?.[0]?.attributes?.PIN
  const { a, site } = parcel(data, id)
  const q = request.multiValueQueryString
  if (
    request.url !== layer ||
    request.method !== 'GET' ||
    Object.keys(q).length !== 4 ||
    Object.entries(query(id)).some(
      ([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v),
    )
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, name, record) {
    await writeJson(name, record)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.source,
  )
  const legal = [a.LEGAL1, a.LEGAL2, a.LEGAL3]
    .map(tidy)
    .filter(Boolean)
    .join(' ')
  await emit('property', 'property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  })
  await emit('normalized_address', 'normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('parcel', 'parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await emit('file', 'file', {
    name: 'Clermont County Auditor GIS parcel ' + id,
    original_url:
      layer +
      '?where=PIN%3D%27' +
      id +
      '%27&outFields=%2A&returnGeometry=false&f=json',
  })
  await link('property_has_file', 'property', 'file')
  if (a.ACRES != null) {
    if (!Number.isFinite(a.ACRES) || a.ACRES < 0) throw Error('Invalid acreage')
    if (a.ACRES > 0) {
      await emit('lot', 'lot', { ...blankLot, lot_size_acre: a.ACRES })
      await link('property_has_lot', 'property', 'lot')
    }
  }
  const owners = [a.OWN1, a.OWN2].map(tidy)
  const recipient = tidy(a.MAIL2) ? '' : tidy(a.MAIL1)
  const mailLine = tidy([a.MADDR1, a.MADDR2].join(' ')),
    mailPlace = tidy(a.MADDR3)
  const lotId = /\bLOT ([A-Z0-9-]+)\b/.exec(legal)
  const block = /\b(?:BLOCK|BLK) ([A-Z0-9-]+)\b/.exec(legal)
  const single =
    !/\b(?:PT|PART|LOTS|AND)\b|&/.test(legal) &&
    (legal.match(/\bLOT\b/g) || []).length === 1
  await emit(
    'location',
    'location',
    {
      township: null,
      range: null,
      section: null,
      lot: single ? lotId?.[1] || null : null,
      block: single ? block?.[1] || null : null,
    },
    primary,
  )
  await link('property_has_location', 'property', 'location')
  const seenOwners = new Set()
  let index = 0,
    mailLinked = false
  for (const label of owners) {
    for (const [type, record] of parties(label)) {
      const identity = JSON.stringify(record)
      if (seenOwners.has(identity)) continue
      seenOwners.add(identity)
      const key = type + '_owner_' + ++index
      await emit(type, key, record, primary)
      await link(type + '_has_property', key, 'property')
      if (label !== recipient || !mailLine || !mailPlace) continue
      const place = /^([A-Z][A-Z .'-]*) ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
        mailPlace,
      )
      if (!place || place[3] === '00000') continue
      if (!mailLinked) {
        let mailing
        try {
          mailing = address(mailLine)
        } catch {
          continue
        }
        delete mailing.county_name
        Object.assign(mailing, {
          city_name: place[1],
          state_code: place[2],
          postal_code: place[3],
          plus_four_postal_code: place[4] || null,
        })
        await emit(
          'normalized_address',
          'normalized_address_mail',
          mailing,
          primary,
        )
        mailLinked = true
      }
      await link(type + '_has_mailing_address', key, 'normalized_address_mail')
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
