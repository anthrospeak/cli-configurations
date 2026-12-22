const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffix = {
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  ST: 'St',
  STREET: 'St',
  LN: 'Ln',
  LANE: 'Ln',
  CT: 'Ct',
  COURT: 'Ct',
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  PL: 'Pl',
  PLACE: 'Pl',
  CV: 'Cv',
  COVE: 'Cv',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  PIKE: 'Pike',
  TER: 'Ter',
  TERRACE: 'Ter',
  TRL: 'Trl',
  TRAIL: 'Trl',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  PT: 'Pt',
  POINT: 'Pt',
  SQ: 'Sq',
  SQUARE: 'Sq',
  XING: 'Xing',
  CROSSING: 'Xing',
  WALK: 'Walk',
  LOOP: 'Loop',
  TRCE: 'Trce',
  TRACE: 'Trce',
  PASS: 'Pass',
  ALY: 'Aly',
  ALLEY: 'Aly',
  RUN: 'Run',
  RDG: 'Rdg',
  RIDGE: 'Rdg',
  PARK: 'Park',
  GRV: 'Grv',
  GROVE: 'Grv',
}
function address(street, city, state, zip, unit = null) {
  const placeholder =
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|UNADDRESSED|VACANT|TBA|UNNAMED|NONE|NULL|TBD|NA|N\/A|NOT (?:AVAILABLE|ASSIGNED)|NO ADDRESS|TEST|INVALID)\b/
  if (
    [street, city, unit].some((v) => placeholder.test(clean(v))) ||
    (clean(unit) && !/^[A-Z0-9]+(?:[- ]?[A-Z0-9]+)*$/.test(clean(unit)))
  )
    throw invalidSourceRecord;
  const parts = clean(street).replace(/\./g, '').split(' ')
  const number = parts.shift()
  const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const post = parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  // Broadway is the named street. It has no separate suffix.
  const broadway = parts.length === 1 && parts[0] === 'BROADWAY'
  const type = broadway ? null : suffix[parts.pop()]
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    (!type && !broadway) ||
    !parts.length ||
    !postal ||
    /^(?:00000|99999)$/.test(postal[1]) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(parts.join(' ')) ||
    !/^[A-Z][A-Z '-]+$/.test(clean(city)) ||
    !/^[A-Z]{2}$/.test(clean(state))
  )
    throw invalidSourceRecord
  return {
    country_code: 'US',
    state_code: clean(state),
    city_name: clean(city),
    postal_code: postal[1],
    plus_four_postal_code: postal[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: clean(unit) || null,
    route_number: null,
  }
}
function person(given, family) {
  const title = (s) => s.toLowerCase().replace(/(^|[-' ])[a-z]/g, (x) => x.toUpperCase())
  const names = clean(given).split(' ')
  const suffix =
    { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[names.at(-1).replace(/\.$/, '')] ?? null
  if (suffix) names.pop()
  const first = names.shift()?.replace(/\.$/, '')
  if (
    !first ||
    !/^[A-Z]+(?:[-'][A-Z]+)*$/.test(first) ||
    !/^[A-Z]+(?:[ '-][A-Z]+)*$/.test(clean(family)) ||
    names.some((n) => !/^[-A-Z'.]+$/.test(n))
  )
    return null
  return {
    first_name: title(first),
    middle_name: names.length ? title(names.join(' ')) : null,
    last_name: title(clean(family)),
    suffix_name: suffix,
    prefix_name: null,
    birth_date: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const parcel = captures.find((c) => c.name.startsWith('parcel-'))
  const id = parcel?.name.slice(7).toUpperCase()
  if (
    !/^\d{5}[A-Z0-9]{6,10}$/.test(id) ||
    captures.length !== 3 ||
    new Set(captures.map((c) => c.name)).size !== 3
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture(parcel.name))
  const p = data.features?.[0]?.attributes
  if (
    parcel.request.url !==
      'https://maps.nashville.gov/arcgis/rest/services/Cadastral/Parcels/MapServer/0/query' ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    p.APN !== id ||
    p.STANPAR !== id ||
    parcel.request.multiValueQueryString?.where?.length !== 1 ||
    parcel.request.multiValueQueryString?.where?.[0] !== "STANPAR='" + id + "'" ||
    !Number.isSafeInteger(p.ParID) ||
    p.ParID <= 0
  )
    throw invalidSourceRecord;
  const fraction = clean(p.PropFraction)
  const street = clean(p.PropHouse + ' ' + p.PropStreet)
  const numbered = clean(p.PropHouse + ' ' + fraction + ' ' + p.PropStreet)
  const suite = clean(p.PropSuite)
  const full = clean(p.PropAddr)
  if (
    clean(p.PropState) !== 'TN' ||
    !p.PropHouse ||
    !p.PropStreet ||
    (fraction && !/^(?:[A-Z]|1\/[24]|3\/4)$/.test(fraction)) ||
    (clean(p.UnitID) && clean(p.UnitID) !== clean(p.PropSuite)) ||
    (suite
      ? full !== numbered + ' #' + suite && full !== numbered + ' ' + suite
      : full !== numbered)
  )
    throw invalidSourceRecord;
  const situs = {
    ...address(street, p.PropCity, p.PropState, p.PropZip, p.PropSuite),
    ...(fraction ? { street_number: clean(p.PropHouse + ' ' + fraction) } : {}),
    county_name: 'Davidson',
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  const sources = {}
  for (const [i, c] of captures.entries()) {
    const name = 'source_http_request_' + i
    sources[c.name] = name
    await writeJson(name, c.request)
    const doc = input.capture_documents?.[c.name]
    if (doc) await link('source_http_request_has_source_document', name, doc)
  }
  async function entity(type, key, value, ...from) {
    await writeJson(key, value)
    for (const src of from) await link(type + '_has_source_http_request', key, sources[src])
  }
  await entity('normalized_address', 'normalized_address', situs, parcel.name)
  async function history(kind) {
    const ref = captures.find((c) => c.name === kind)
    const rows = JSON.parse(await readCapture(kind))
    if (
      ref.request.url !== 'https://maps.nashville.gov/parcelservice/' + kind + 'history/' + p.ParID ||
      !Array.isArray(rows) ||
      !rows.length ||
      rows.some((x) => x.pin !== String(p.ParID)) ||
      rows.filter((x) => x.status === 'Current').length !== 1
    )
      throw invalidSourceRecord;
    return rows
  }
  function iso(s) {
    if (!/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) throw Error('Invalid Metro date')
    const [m, d, y] = s.split('/')
    const value = y + '-' + m.padStart(2, '0') + '-' + d.padStart(2, '0')
    if (new Date(value).toISOString().slice(0, 10) !== value) throw invalidSourceRecord;
    return value
  }
  const use = clean(p.LUDesc)
  const propertyType = {
    'SINGLE FAMILY': 'SingleFamily',
    DUPLEX: 'Duplex',
    TRIPLEX: '3Units',
    QUADRUPLEX: '4Units',
    'ZERO LOT LINE': 'SingleFamily',
    'RESIDENTIAL CONDO': 'Condominium',
    APARTMENT: 'Apartment',
    'MOBILE HOME': 'MobileHome',
  }[use]
  const legal = clean(p.LegalDesc)
  const plat = /^LOT (\d+[A-Z]?) (?:BLK (\w+) )?(?:SEC \.?\d+ )?(.+?)(?: SEC\.? \d+)?$/.exec(legal)
  const property = {
    parcel_identifier: id,
    property_type: propertyType ?? (/VACANT/.test(use) ? 'VacantLand' : 'LandParcel'),
    property_legal_description_text: p.LegalDesc || null,
    zoning: p.Zoning || null,
  }
  if (propertyType) property.property_usage_type = 'Residential'
  if (plat && !/\b(?:LOT|LOTS|PT|PART|TRACT)\b/.test(plat[3])) property.subdivision = plat[3]
  await entity('property', 'property', property, parcel.name)
  await entity('parcel', 'parcel', { parcel_identifier: id }, parcel.name)
  await link('property_has_parcel', 'property', 'parcel')
  const acres = p.Acres ?? p.DeededAcreage
  if (acres > 0 || p.Front > 0 || p.Side > 0) {
    const lot = {
      lot_type: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
      lot_length_feet: p.Front > 0 ? Math.round(p.Front) : null,
      lot_width_feet: p.Side > 0 ? Math.round(p.Side) : null,
    }
    // Use Metro's acreage consistently for both units, not planar polygon area.
    if (acres > 0) {
      lot.lot_size_acre = acres
      lot.lot_area_sqft = Math.round(acres * 43560)
      lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    }
    await entity('lot', 'lot', lot, parcel.name)
    await link('property_has_lot', 'property', 'lot')
  }
  // A single ring maps to a polygon without dropping holes or combining lots.
  const rings = data.features[0].geometry?.rings
  if (data.spatialReference?.wkid === 4326 && rings?.length === 1) {
    const polygon = rings[0].map(([longitude, latitude]) => ({ longitude, latitude }))
    if (polygon.length < 4 || JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)))
      throw Error('Invalid parcel ring')
    await entity('geometry', 'geometry', { polygon }, parcel.name)
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }

  await link('property_has_address', 'property', 'normalized_address')
  await entity(
    'location',
    'location',
    { lot: plat?.[1] ?? null, block: plat?.[2] ?? null, section: null, township: null, range: null },
    parcel.name,
  )
  await link('property_has_location', 'property', 'location')
  // Historical assessment columns are shifted in this service: e.g. landAssessValue
  // repeats totalApprValue. Use only the validated appraisal breakdown, plus
  // the current parcel layer's independently reported assessed total.
  const seen = new Set()
  for (const [i, r] of (await history('assessment')).entries()) {
    const effective = iso(r.effectiveDate)
    const amounts = [r.landApprValue, r.improveApprValue, r.totalApprValue]
    if (!amounts.every((v) => /^\d+(\.\d+)?$/.test(v))) throw Error('Incomplete assessment breakdown')
    const [land, improvement, market] = amounts.map(Number)
    if (land + improvement !== market) throw Error('Assessment components disagree')
    const tax = {
      tax_year: Number(effective.slice(0, 4)),
      property_land_amount: land,
      property_building_amount: improvement,
      property_market_value_amount: market,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    }
    const sources = ['assessment']
    if (r.status === 'Current') {
      if (
        effective !== new Date(p.AssessDate).toISOString().slice(0, 10) ||
        land !== p.LandAppr ||
        improvement !== p.ImprAppr ||
        market !== p.TotlAppr
      )
        throw invalidSourceRecord;
      if ([p.TotlAssd, p.LandAssd, p.ImprAssd].every(Number.isFinite)) {
        if (p.TotlAssd !== p.LandAssd + p.ImprAssd) throw Error('Assessed components disagree')
        tax.property_assessed_value_amount = p.TotlAssd
      }
      sources.push(parcel.name)
    }
    const key = JSON.stringify(tax)
    if (seen.has(key)) continue
    seen.add(key)
    const name = 'tax_' + i
    await entity('tax', name, tax, ...sources)
    await link('property_has_tax', 'property', name)
    if (r.status === 'Current' && p.TaxDist) {
      const districts = { USD: 'Urban Service District', GSD: 'General Service District' }
      const district = districts[clean(p.TaxDist)]
      if (district) {
        await entity(
          'tax_jurisdiction',
          'tax_jurisdiction',
          { jurisdiction_name: 'Metro Nashville ' + district },
          parcel.name,
        )
        await link('tax_has_tax_jurisdiction', name, 'tax_jurisdiction')
      }
    }
  }
  for (const [i, r] of (await history('owner')).entries()) {
    const sale = { ownership_transfer_date: iso(r.ownerDate) }
    // Zero is also used for unpriced transfers, including quitclaims.
    if (r.saleAmount && !/^\d+(?:\.\d+)?$/.test(r.saleAmount)) throw Error('Invalid sale amount')
    if (Number(r.saleAmount) > 0) sale.purchase_price_amount = Number(r.saleAmount)
    const current = r.status === 'Current'
    if (
      current &&
      (clean(r.ownerName) !== clean(p.Owner) ||
        r.ownerDocument !== p.OwnInstr ||
        (Number(r.saleAmount) > 0 && p.SalePrice != null && Number(r.saleAmount) !== p.SalePrice) ||
        sale.ownership_transfer_date !== new Date(p.OwnDate).toISOString().slice(0, 10))
    )
      throw invalidSourceRecord;
    const name = 'sales_history_' + i
    await entity('sales_history', name, sale, 'owner')
    await link('property_has_sales_history', 'property', name)
    const doc = /^([A-Z]+)-(\d{8}) (\d{7})$/.exec(r.ownerDocument)
    if (doc) {
      const deed = doc[2].startsWith('00')
        ? { book: doc[2], page: doc[3] }
        : { instrument_number: doc[2] + '-' + doc[3] }
      if (doc[1] === 'QC') deed.deed_type = 'Quitclaim Deed'
      if (doc[1] === 'TR') deed.deed_type = "Trustee's Deed"
      const key = 'deed_' + i
      await entity('deed', key, deed, 'owner')
      await link('sales_history_has_deed', name, key)
      // Preserve the exact Metro-provided Register reference. Do not follow
      // the link or claim that a full deed image was retrieved.
      const [label, url] = String(r.ownerDocumentHref ?? '').split('~')
      const reference = deed.book ? 'book=' + deed.book + '&page=' + deed.page : 'file=' + doc[2] + doc[3]
      if (
        url &&
        (label !== r.ownerDocument || url !== 'https://www.davidsonportal.com/gis/file.php?' + reference)
      )
        throw Error('Conflicting Metro deed reference')
      if (url) {
        const file = 'file_' + i
        await entity('file', file, { name: label, original_url: url }, 'owner')
        await link('deed_has_file', key, file)
      }
    }
    const company = /\b(?:LLC|INC|CORP|CO|LP|LLP|LTD|BANK|COMPANY)\.?$/i.test(r.ownerName)
    const parties = company ? [r.ownerName] : r.ownerName.split(/\s*&\s*/)
    const mailing = /^(.+), ([A-Z '-]+) ([A-Z]{2}) (\d{5}(?:-\d{4})?)$/.exec(clean(r.ownerAddress))
    let mail = null
    if (mailing && clean(r.ownerCountry) === 'US' && /^\d+ /.test(mailing[1])) {
      try {
        mail = address(...mailing.slice(1))
      } catch {
        /* Keep unparseable mail in the source only. */
      }
    }
    let family,
      mailSaved = false
    for (const [j, party] of parties.entries()) {
      const type = company ? 'company' : 'person'
      const key = type + '_' + i + '_' + j
      let owner
      if (company) owner = { name: party, sunbiz_document_number: null }
      else {
        const entry = party.replace(/(?:,? TR\.| ET ?UX| ET AL)\.?$/i, '')
        const comma = entry.indexOf(',')
        let given = entry.slice(comma + 1).trim()
        if (comma !== -1) family = entry.slice(0, comma)
        else if (j > 0 && /^[A-Z]+ [A-Z]{2,}$/.test(given)) {
          const pair = given.split(' ')
          given = pair[0]
          family = pair[1]
        } else if (j === 0 || !family) continue
        if (/  /.test(given)) continue
        owner = person(given, family)
      }
      if (!owner) continue
      await entity(type, key, owner, 'owner')
      await link('sales_history_has_' + type, name, key)
      if (current) await link(type + '_has_property', key, 'property')
      if (mail) {
        const addr = 'normalized_address_mailing_' + i
        if (!mailSaved) {
          await entity('normalized_address', addr, mail, 'owner')
          mailSaved = true
        }
        await link(type + '_has_mailing_address', key, addr)
      }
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
