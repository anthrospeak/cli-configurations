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
}
function address(street, city, state, zip, unit = null) {
  const parts = clean(street).replace(/\./g, '').split(' ')
  const number = parts.shift()
  const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const post = parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const type = suffix[parts.pop()]
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !type ||
    !parts.length ||
    !postal ||
    !/^[A-Z '-]+$/.test(clean(city)) ||
    !/^[A-Z]{2}$/.test(clean(state))
  )
    throw Error('Incomplete or ambiguous street address')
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
function category(kind, work) {
  if (/PLUMBING/.test(kind)) return 'Plumbing'
  if (/ELECTRICAL/.test(kind)) return 'Electrical'
  if (/GAS \/ MECH|HVAC/.test(kind)) return 'MechanicalHVAC'
  if (/GAS/.test(kind)) return 'GasInstallation'
  if (/DEMO/.test(kind)) return 'Demolition'
  if (/ROOF/.test(kind) && /ROOF/.test(work)) return 'Roofing'
  if (/ALARM PERMIT/.test(kind)) return 'AdministrativeApproval'
  if (/RESIDENTIAL/.test(kind)) return 'ResidentialConstruction'
  // Older records can have a commercial code and a residential scope.
  if (/COMMERCIAL/.test(kind) && !/ONE FAMILY DWELLING/.test(work)) return 'CommercialConstruction'
  return /BUILDING/.test(kind) ? 'GeneralBuilding' : null
}
function actionFor(kind, work, type) {
  if (type === 'Demolition') return 'Remove'
  if (/REPLACE|REROOF|CHANGE OUT/.test(work)) return 'Replacement'
  if (/\bREPAIR\b/.test(work)) return 'Repair'
  if (/ADDITION|NEW 2ND FLOOR DORMER/.test(work)) return 'Addition'
  if (/ - NEW/.test(kind) || /TO CONSTRUCT A .*ONE FAMILY DWELLING/.test(work)) return 'New'
  return /REHAB|RENOVATION/.test(kind + ' ' + work) ? 'Alteration' : null
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const parcel = captures.find((c) => c.name.startsWith('parcel-'))
  const id = parcel?.name.slice(7)
  const data = JSON.parse(await readCapture(parcel.name))
  const p = data.features?.[0]?.attributes
  if (
    parcel.request.url !== 'https://maps.nashville.gov/arcgis/rest/services/Cadastral/Parcels/MapServer/0/query' ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    p.APN !== id ||
    p.STANPAR !== id ||
    parcel.request.multiValueQueryString?.where?.[0] !== "STANPAR='" + id + "'" ||
    !Number.isInteger(p.ParID)
  )
    throw Error('Conflicting Davidson APN or PIN')
  if (
    clean(p.PropState) !== 'TN' ||
    p.PropFraction ||
    clean(p.PropAddr) !== clean(p.PropHouse + ' ' + p.PropStreet)
  )
    throw Error('Conflicting or unsupported situs')
  const situs = {
    ...address(p.PropAddr, p.PropCity, p.PropState, p.PropZip, p.PropSuite),
    county_name: 'Davidson',
  }
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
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
  const source = captures.find((c) => c.name === 'permit')
  const rows = JSON.parse(await readCapture('permit'))
  if (
    source.request.url !== 'https://maps.nashville.gov/parcelservice/permithistory/' + id ||
    !Array.isArray(rows) ||
    !rows.length
  )
    throw Error('Missing APN permit history')
  await entity('parcel', 'parcel', { parcel_identifier: id }, parcel.name)
  await entity(
    'file',
    'file',
    { name: 'Metro Nashville Codes permit history', original_url: source.request.url },
    'permit',
  )
  if (situs.unit_identifier) throw Error('Permit history requires unambiguous unit evidence')
  const seen = new Set()
  for (const [i, r] of rows.entries()) {
    const site = clean(r.location)
    // Legacy rows put the exact APN and a work description here instead of a street.
    if (!site.startsWith(id + ' ') && site !== id && site !== clean(p.PropAddr + ' ' + p.PropZip))
      throw Error('Permit site conflict')
    if (!r.permitNumber || seen.has(r.permitNumber)) throw Error('Missing or duplicate permit number')
    seen.add(r.permitNumber)
    const kind = clean(r.permitType + ' ' + r.permitSubType)
    const work = clean(r.purpose)
    const type = category(kind, work)
    const action = actionFor(kind, work, type)
    const date = r.dateIssued?.split(' ')[0]
    const parts = date?.split('/')
    const issued = date ? parts[2] + '-' + parts[0].padStart(2, '0') + '-' + parts[1].padStart(2, '0') : null
    const company = r.contractor?.replace(/^[a-z]{2}\d+:\s*/i, '').trim()
    const specialist = /^(Electrical|Plumbing|MechanicalHVAC|GasInstallation|Roofing)$/.test(type)
    // Contract values are not permit fees. An expired permit does not establish cancellation.
    const record = {
      permit_number: r.permitNumber,
      permit_issue_date: issued,
      improvement_type: type,
      improvement_action: action,
      improvement_status:
        { DONE: 'Completed', ISSUED: 'Permitted', CANCELLED: 'Cancelled', HOLD: 'OnHold' }[clean(r.status)] ??
        null,
      completion_date: null,
      contractor_type:
        /^GC\d+:/i.test(r.contractor) || /GENERAL CONTRACTORS?/i.test(company)
          ? 'GeneralContractor'
          : specialist && company
            ? 'Specialist'
            : null,
    }
    const key = 'property_improvement_' + i
    await entity('property_improvement', key, record, 'permit')
    await link('property_has_property_improvement', 'property', key)
    await link('property_improvement_has_file', key, 'file')
    // Only one parcel and direct situs edge is allowed per group. All rows
    // connect to the same property and APN-specific service request.
    if (i === 0) {
      await link('parcel_has_property_improvement', 'parcel', key)
      await link('property_improvement_has_address', key, 'normalized_address')
    }
    if (
      company &&
      /\b(?:LLC|INC|CO|CORP|CONTRS?|CONTRACTORS?|PLUMBING|ELECTRIC|HEATING|SERVICES?)\b/i.test(company)
    ) {
      const contractor = 'company_' + i
      await entity('company', contractor, { name: company, sunbiz_document_number: null }, 'permit')
      await link('property_improvement_has_contractor', key, contractor)
    }
  }
}
