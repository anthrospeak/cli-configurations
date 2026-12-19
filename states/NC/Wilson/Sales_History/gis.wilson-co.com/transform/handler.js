const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0000|9999)\d{4}-\d{2}-\d{4}\.\d{3}$/
const missing =
  /\b(?:REDACTED|VARIOUS|TEST|MISSING|X+|UNDETERMINED|NO PHYSICAL ADDRESS|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    /^99999/.test(part[1]) ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw Error('Invalid Wilson situs or conflicting unit')
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:RD|DR|LN|CT|AVE)\b/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) &&
      !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name) &&
      !(suffix === 'Hwy' && /^(?:US|NC) \d+[A-Z]?$/.test(name)))
  )
    throw Error('Ambiguous street')
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Wilson',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const endpoint = 'https://gis.wilson-co.com/arcgis/rest/services/Templets/ARCGIS_Templet/MapServer/41/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one Wilson tax parcel')
  const p = data.features[0].attributes
  if (
    !parcelPattern.test(id) ||
    p.PIN !== id ||
    p.GISPIN !== id ||
    p.ParcelNumber !== id.replace(/-/g, '') ||
    p.OwnerID !== id.replace(/[-.]/g, '') ||
    clean(p.ParcelNumber2)
  )
    throw Error('Conflicting Wilson parcel')
  // CityCode and CityCodeDesc are district data. The ZIP belongs to the taxpayer.
  const site = street(p.PhysicalStreetAddress, null, null, p.PhysLcUnitNumber)
  if (
    clean(p.PhysLcStreetNumber) + clean(p.PhysLcStrNumberSuffix) !== site.street_number ||
    clean(p.PhysLcStreetName) !== site.street_name
  )
    throw Error('Conflicting physical location')
  for (const [v, k] of [
    [p.PhysLcStrDirection, 'street_pre_directional_text'],
    [p.PhysLcDirSuffix, 'street_post_directional_text'],
    [p.PhysLcStrType, 'street_suffix_type'],
  ])
    if (clean(v) && clean(v) !== clean(site[k])) throw Error('Conflicting street component')
  return { p, site }
}
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !parcelPattern.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
    )
      throw Error('Parcel mismatch')
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}

export async function handler(helpers) {
  const { caps, link, put, verify, finish } = context(helpers)
  const req = caps[0]?.request,
    q = req?.multiValueQueryString
  const id = /^PIN='([^']+)'$/.exec(q?.where?.[0])?.[1]
  const expected = { where: ["PIN='" + id + "'"], outFields: ['*'], f: ['json'], returnGeometry: ['false'] }
  if (
    !id ||
    caps[0].name !== 'parcel' ||
    req.method !== 'GET' ||
    req.url !== endpoint ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw Error('Unexpected Wilson GIS capture')
  verify(id)
  const data = JSON.parse(await helpers.readCapture('parcel'))
  const { p, site } = parcel(data, id)
  const property = {
    parcel_identifier: p.PIN,
    property_type: p.YearActuallyBuilt1Imp > 0 ? 'Building' : 'LandParcel',
    property_legal_description_text:
      [p.LegalDescription1, p.LegalDescription2, p.LegalDescription3].map(clean).filter(Boolean).join(' ') ||
      null,
  }
  const usage = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  }[clean(p.Description3)]
  if (usage) property.property_usage_type = usage
  if (p.YearActuallyBuilt1Imp > 0) {
    property.build_status = 'Improved'
    if (clean(p.MultipleImprovements) === '0') {
      if (['RESIDENTIAL SINGLE FAMILY', 'MANUFACTURED HOME'].includes(clean(p.Description1))) {
        if (clean(p.Description1) === 'MANUFACTURED HOME') {
          property.property_type = 'ManufacturedHome'
          if (clean(p.Description2) === 'MH-DOUBLE WIDE')
            property.structure_form = 'ManufacturedHousingMultiWide'
        } else {
          property.property_type = 'SingleFamily'
          property.number_of_units = 1
        }
        if (p.FinishedArea1Imp > 0) property.livable_floor_area = String(p.FinishedArea1Imp)
        if (
          /W\/ AC$/.test(clean(p.HVACDesc1Imp)) &&
          p.HVACNumberOFUnits1Imp === p.FinishedArea1Imp &&
          p.FinishedArea1Imp > 0
        )
          property.area_under_air = String(p.FinishedArea1Imp)
      }
      if (p.YearActuallyBuilt1Imp >= 1600 && p.YearActuallyBuilt1Imp < 2100)
        property.property_structure_built_year = p.YearActuallyBuilt1Imp
      if (p.EffYrBuilt >= 1600 && p.EffYrBuilt < 2100) property.property_effective_built_year = p.EffYrBuilt
    }
  }
  await put('property', property)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', {
    township: clean(p.TownshipCodeDesc) || null,
    lot: null,
    block: null,
    section: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Wilson County GIS tax parcel ' + id,
    original_url: helpers.input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  const raw = String(p.DateSold)
  const day = raw.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3')
  const kind = clean(p.SalesInstrumentDesc)
  if (
    /^\d{8}$/.test(raw) &&
    day > '1900-01-01' &&
    day !== '1970-01-01' &&
    day < '2100-01-01' &&
    /DEED|CERTIFICATE OF DEATH/.test(kind)
  ) {
    if (!Number.isSafeInteger(p.SaleDate) || new Date(p.SaleDate).toISOString().slice(0, 10) !== day)
      throw Error('Sale date conflict')
    const sale = { ownership_transfer_date: day }
    const flags = [kind, p.QualifyCodeDesc, p.LegalDescription2, p.LegalDescription3].map(clean).join(' ')
    if (
      p.SalesAmount > 0 &&
      !clean(p.GroupingParcelNumber) &&
      !clean(p.QualifyCode) &&
      /DEED/.test(kind) &&
      !/\b(?:LOTS|PARCELS|TRACTS|BULK|MULTIPLE|PACKAGE|COMBINED|PARTIAL)\b|MULTI[- ]?PARCEL/.test(flags)
    )
      sale.purchase_price_amount = p.SalesAmount
    await put('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    await link('sales_history_has_file', 'sales_history', 'file')
  } else throw Error('Missing dated transfer')
  finish()
}
