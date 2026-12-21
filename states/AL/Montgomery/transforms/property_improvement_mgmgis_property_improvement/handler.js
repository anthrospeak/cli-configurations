const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(street, city, state, zip, mail = false) {
  const line = upper(street).replace(/\./g, '')
  const missing =
    /\b(?:UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNDEVELOPED|UNDEFINED|UNDETERMINED|UNNUMBERED|UNLOCATED|TO BE ASSIGNED|NOT APPLICABLE|PLACEHOLDER|NO ADDRESS AVAILABLE|UNAVAILABLE|NOT ASSIGNED|PENDING|NO NAME|NO NUMBER|UNNAMED|TBD|TO BE DETERMINED|VACANT|UNADDRESSED|NOT AVAILABLE|NO (?:SITUS|ADDRESS|STREET)|N\/?A|BOX|TEST|INVALID|MULTIPLE|TBA)\b/
  const place = upper(city),
    region = upper(state)
  const postal = /^(?!00000|99999)(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  const parsed =
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#|UNIT |APT |SUITE |STE )\s*#?([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      line,
    )
  if (
    !parsed ||
    missing.test(line) ||
    missing.test(place) ||
    !/^[A-Z][A-Z '-]+$/.test(place) ||
    !postal ||
    (!mail && !/^3[56]/.test(postal[1])) ||
    !(mail ? /^[A-Z]{2}$/.test(region) : region === 'AL') ||
    /^0+$/.test(parsed[3])
  )
    throw Error('Invalid address or missing property location')
  const parts = parsed[2].split(' ')
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const full = {
    AVENUE: 'AVE',
    STREET: 'ST',
    BOULEVARD: 'BLVD',
    HIGHWAY: 'HWY',
    ROAD: 'RD',
    LANE: 'LN',
    DRIVE: 'DR',
    COURT: 'CT',
    CIRCLE: 'CIR',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  }
  const suffix =
    'Ave Rd St Ln Dr Ct Cir Blvd Pl Pkwy Ter Trl Hwy Vlg Way Cv Loop Path Pass Run Trce Xing Sq Pt Aly Row Walk Rdg Grv Bnd Gln Hts Pike Vw Park Plz'
      .split(' ')
      .find((s) => upper(s) === (full[parts.at(-1)] || parts.at(-1)))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG|TRLR|AND|OR|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    (!suffix && !/^(?:(?:STATE|COUNTY|US|AL) )?(?:HWY|ROAD|RD|HIGHWAY) \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    street_number: parsed[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: parsed[3] || null,
    route_number: null,
    city_name: place,
    ...(mail ? {} : { county_name: 'Montgomery' }),
    state_code: region,
    country_code: 'US',
    postal_code: postal[1],
    plus_four_postal_code: postal[2] === '0000' ? null : postal[2] || null,
  }
}
async function context({ input, writeJson, writeRelationship }, name) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== name ||
    request?.method !== 'GET' ||
    !input.capture_documents?.[name]
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[name],
  )
  async function emit(type, data, id = type) {
    await writeJson(id, data)
    await link(type + '_has_source_http_request', id, 'source_http_request')
    return id
  }
  async function put(type, data, id = type) {
    await emit(type, data, id)
    if (type !== 'property')
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        id,
      )
  }
  return { request, emit, put, link }
}
const endpoint =
  'https://mgmgis.montgomeryal.gov/arcgis/rest/services/HostedDatasets/Construction_Permits/FeatureServer/0/query'
const fields = [
  'OBJECTID',
  'PermitNo',
  'GlobalID',
  'IssuedDate',
  'CodeDetail',
  'PermitDescription',
  'PermitStatus',
]
function validDay(v) {
  return (
    typeof v === 'string' &&
    /^(?:19|20)\d\d-\d\d-\d\d$/.test(v) &&
    !['1900-01-01', '1970-01-01'].includes(v) &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().slice(0, 10) === v
  )
}
function identity(r) {
  if (
    !Number.isSafeInteger(r?.OBJECTID) ||
    r.OBJECTID < 1 ||
    typeof r.PermitNo !== 'string' ||
    !/^[A-Z]{2,5}\d{6,}$/.test(r.PermitNo) ||
    !/^\{[A-F\d]{8}(?:-[A-F\d]{4}){3}-[A-F\d]{12}\}$/i.test(r.GlobalID) ||
    !validDay(r.IssuedDate)
  )
    throw Error('Invalid issued permit identity')
}
function work(r) {
  return (
    ['Building', 'Electric', 'Mechanic', 'Plumbing', 'Gas'].includes(r.CodeDetail) &&
    !!r.PermitDescription?.trim() &&
    !/OCCUPANCY|LICENSE|REGISTRATION|ADMINISTRATIVE|ZONING VERIFICATION/i.test(
      r.PermitDescription,
    ) &&
    ['ISSUED', 'COMPLETED', 'EXPIRED', 'CANCELLED', 'ON HOLD', 'IN PROGRESS'].includes(
      r.PermitStatus,
    )
  )
}
function query(r) {
  return {
    where: [
      'OBJECTID=' +
        r.OBJECTID +
        " AND PermitNo='" +
        r.PermitNo +
        "' AND IssuedDate=DATE '" +
        r.IssuedDate +
        "'",
    ],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function detail(data) {
  const r = data.features?.[0]?.attributes
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1 || !r)
    throw invalidSourceRecord;
  identity(r)
  if (
    !work(r) ||
    !r.PhysicalAddress?.trim() ||
    Number(r.Year) !== Number(r.IssuedDate.slice(0, 4)) ||
    Number(r.Month) !== Number(r.IssuedDate.slice(5, 7))
  )
    throw invalidSourceRecord;
  return r
}
function permitSite(r) {
  const parts = /^(.+?)\s+(MONTGOMERY) (AL) (\d{5}(?:-\d{4})?)$/.exec(
    r.PhysicalAddress.trim().toUpperCase(),
  )
  if (!parts) throw Error('Missing or unsupported physical locality')
  // The city appends parenthesized street qualifiers across multiple house
  // numbers. Keep the literal street label rather than interpreting a direction.
  const qualifier = /^(.+ ST) \((NM|OP)\)$/.exec(parts[1])
  const site = address(qualifier?.[1] || parts[1], parts[2], parts[3], parts[4])
  if (qualifier) {
    site.street_name += ' ST (' + qualifier[2] + ')'
    site.street_suffix_type = null
  }
  for (const m of upper(r.JobDescription).matchAll(
    /\b(?:APT|APARTMENT|SUITE|STE)\.? #?([A-Z]?\d+[A-Z-]*|[A-Z])\b/g,
  )) {
    if (site.unit_identifier !== m[1]) throw invalidSourceRecord;
  }
  for (const m of upper(r.JobDescription).matchAll(/\bUNIT #([A-Z0-9-]+)\b/g)) {
    if (site.unit_identifier !== m[1]) throw invalidSourceRecord;
  }
  return site
}
function classification(r) {
  const description = upper(r.PermitDescription),
    job = upper(r.JobDescription)
  const trade = {
    Mechanic: 'MechanicalHVAC',
    Gas: 'GasInstallation',
    Plumbing: 'Plumbing',
    Electric: 'Electrical',
  }
  const improvement_type =
    trade[r.CodeDetail] ||
    [
      [/DEMOLITION/, 'Demolition'],
      [/GRADING/, 'SiteDevelopment'],
      [/ROOF/, 'Roofing'],
      [/POOL|SPA INSTALLATION/, 'PoolSpaInstallation'],
      [/FENCE/, 'Fencing'],
      [/SOLAR/, 'Solar'],
      [/ADDITION/, 'BuildingAddition'],
      [/FIRE (?:ALARM|SPRINKLER)/, 'FireProtectionSystem'],
      [/RESIDENTIAL|SINGLE FAMILY/, 'ResidentialConstruction'],
      [/COMMERCIAL/, 'CommercialConstruction'],
    ].find(([pattern]) => pattern.test(description))?.[1] ||
    'GeneralBuilding'
  const action =
    {
      NEW: 'New',
      ADDITION: 'Addition',
      ALTERATION: 'Alteration',
      'CHANGE OUT': 'Replacement',
      REPAIR: 'Repair',
      OTHER: 'Other',
    }[upper(r.ProjectType)] || null
  const described =
    improvement_type === 'Demolition'
      ? 'Remove'
      : /\bREPLAC(?:E|ING|EMENT)\b|CHANGE ?OUT|SWAP OUT/.test(job)
        ? 'Replacement'
        : /\bREPAIR(?:S|ING)?\b/.test(job)
          ? 'Repair'
          : null
  const improvement_action =
    action && action !== 'Other' && described && described !== action ? null : described || action
  return { improvement_type, improvement_action }
}
async function mapPreparedRecord(ctx) {
  const { request, emit, link } = await context(ctx, 'permit')
  const r = detail(JSON.parse(await ctx.readCapture('permit')))
  const q = request.multiValueQueryString
  if (
    request.url !== endpoint ||
    !q ||
    Object.keys(q).length !== 4 ||
    Object.entries(query(r)).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw Error('Wrong permit query')
  const site = permitSite(r)
  const parcel = clean(r.ParcelNo)
  if (parcel && (!/^\d\d \d\d \d\d \d \d{3} \d{3}\.\d{3}$/.test(parcel) || !/[1-9]/.test(parcel)))
    throw invalidSourceRecord;
  if (r.Total_Fee != null && (!Number.isFinite(r.Total_Fee) || r.Total_Fee < 0))
    throw Error('Invalid permit fee')
  const job = upper(r.JobDescription)
  const key = 'property_improvement'
  const status =
    {
      ISSUED: 'Permitted',
      COMPLETED: 'Completed',
      'IN PROGRESS': 'InProgress',
      'ON HOLD': 'OnHold',
      CANCELLED: 'Cancelled',
    }[r.PermitStatus] || null
  await emit(key, {
    permit_number: r.PermitNo,
    permit_issue_date: r.IssuedDate,
    ...classification(r),
    improvement_status: status,
    completion_date: null,
    contractor_type: null,
    fee: r.Total_Fee ?? undefined,
  })
  await emit('normalized_address', site)
  await link('property_improvement_has_address', key, 'normalized_address')
  if (parcel) {
    const parcel_identifier = parcel.replace(/[ .]/g, '')
    await emit('parcel', { parcel_identifier })
    await link('parcel_has_property_improvement', 'parcel', key)
    await emit('property', {
      parcel_identifier,
      property_type: 'LandParcel',
      property_legal_description_text: null,
      property_usage_type: ['Residential', 'Commercial', 'Industrial'].includes(r.UseType)
        ? r.UseType
        : undefined,
      zoning: clean(r.Zoning) || undefined,
    })
    await link('property_has_property_improvement', 'property', key)
  }
  if (
    /\b(?:LLC|INC|CORP|LTD|LP|COMPANY|CORPORATION|CHURCH)\.?$/.test(upper(r.ContractorName)) &&
    !/C\/O| DBA |\//.test(upper(r.ContractorName))
  ) {
    await emit('company', { name: clean(r.ContractorName), sunbiz_document_number: null })
    await link('property_improvement_has_contractor', key, 'company')
  }
  const tons = [...job.matchAll(/\b(\d+(?:\.\d+)?)[ -]+TONS?\b/g)]
  if (r.CodeDetail === 'Mechanic' && tons.length === 1 && Number(tons[0][1]) > 0) {
    const utility = {
      cooling_system_type: null,
      heating_system_type: null,
      public_utility_type: null,
      sewer_type: null,
      water_source_type: null,
      plumbing_system_type: null,
      plumbing_system_type_other_description: null,
      electrical_panel_capacity: null,
      electrical_wiring_type: null,
      hvac_condensing_unit_present: null,
      electrical_wiring_type_other_description: null,
      solar_panel_type: null,
      solar_panel_type_other_description: null,
      smart_home_features: null,
      smart_home_features_other_description: null,
      hvac_unit_condition: null,
      hvac_unit_issues: null,
      hvac_capacity_tons: Number(tons[0][1]),
    }
    if (/\bMINI[ -]?SPLIT\b/.test(job)) utility.hvac_system_configuration = 'MiniSplit'
    else if (/\bSPLIT (AC|SYSTEM)\b/.test(job)) utility.hvac_system_configuration = 'SplitSystem'
    await emit('utility', utility)
    await link('property_improvement_has_utility', key, 'utility')
  }
  await emit('file', {
    name: r.PermitNo + ' ' + clean(r.PermitDescription),
    document_type: 'BuildingPermit',
    original_url:
      endpoint +
      '?where=' +
      encodeURIComponent(q.where[0]).replace(/'/g, '%27') +
      '&outFields=%2A&returnGeometry=false&f=json',
  })
  await link('property_improvement_has_file', key, 'file')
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
