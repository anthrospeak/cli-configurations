const endpoint =
  'https://gcgis.guilfordcountync.gov/arcgis/rest/services/Deveolpment_Tracking/Building_Permits/MapServer/0/query'

function situs(p) {
  const clean = (value) => typeof value === 'string'
    ? value.toUpperCase().trim().replace(/\s+/g, ' ').replace(/ +,/g, ',') : ''
  const street =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9' -]+?) (DR|RD|AVE|LN|CT|ST|WAY|PL|CIR|TRL|BLVD|PKWY|TER|LOOP|HWY|XING|RUN|GRV|PT|CV|RDG|PLZ|SQ|TRCE|WALK|PASS|ALY|PARK|PIKE|PATH|EXT|GLN|VW|BND|HOLW|MDWS)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      clean(p.PERMITADDRESS1),
    )
  const locality = /^([A-Z][A-Z .'-]+),? NC ((?!00000)\d{5})(?:-(\d{4}))?$/.exec(
    clean(p.PERMITADDRESS2).replace(/,\s*(?=NC )/, ' '),
  )
  if (
    !street ||
    !locality ||
    [street[3], locality[1]].some(
      (v) =>
        /^(UNKNOWN|NOT PROVIDED|UNASSIGNED ADDRESS|NOT ASSIGNED|UNNAMED|NO SITUS|NO STREET|NOT APPLICABLE|PENDING|TBA|NULL|NONE|TBD|NA|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NOT AVAILABLE|VACANT|GUILFORD)$/.test(
          v,
        ) || /\b(?:UNIT|APT|SUITE|STE)\b/.test(v),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: street[1],
    street_name: street[3],
    street_pre_directional_text: street[2] || null,
    street_post_directional_text: street[5] || null,
    street_suffix_type: street[4][0] + street[4].slice(1).toLowerCase(),
    unit_identifier: street[6] || null,
    route_number: null,
    city_name: locality[1],
    county_name: 'Guilford',
    state_code: 'NC',
    country_code: 'US',
    postal_code: locality[2],
    plus_four_postal_code: locality[3] || null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0].request
  const query = request.multiValueQueryString
  const result = JSON.parse(await readCapture('permit'))
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    request.url !== endpoint ||
    query.objectIds?.length !== 1 ||
    result.features?.length !== 1 ||
    result.exceededTransferLimit
  )
    throw invalidSourceRecord;
  const p = result.features[0].attributes
  if (
    p.COUNTY !== 'GUILFORD' ||
    p.JURISDICTION !== 'GUILFORD' ||
    !Number.isSafeInteger(p.OBJECTID) ||
    String(p.OBJECTID) !== query.objectIds[0] ||
    !p.PERMITNUMBER ||
    p.PERMITNUMBER !== input.captures.request_identifier ||
    typeof p.PARCELNUMBER !== 'string' ||
    !/^\d+$/.test(p.PARCELNUMBER) ||
    !/[1-9]/.test(p.PARCELNUMBER)
  )
    throw invalidSourceRecord;
  if (
    !Number.isSafeInteger(p.FINALIZEDATE) ||
    p.FINALIZEDATE <= 0 ||
    (p.APPLYDATE != null &&
      (!Number.isSafeInteger(p.APPLYDATE) || p.APPLYDATE <= 0 || p.APPLYDATE > p.FINALIZEDATE))
  )
    throw Error('Missing or conflicting permit dates')
  const kind = p.PERMITTYPE
  if (
    !['Residential', 'Commercial'].includes(kind) ||
    !p.WORKCLASS ||
    p.APPLICATIONTYPE !== kind + ' - Building - ' + p.WORKCLASS
  )
    throw Error('Unresolved permit class')
  const work = p.WORKCLASS
  const action = /^New\b/.test(work)
    ? 'New'
    : /\bAddition\b/.test(work)
      ? 'Addition'
      : /\bAlteration\b/.test(work)
        ? 'Alteration'
        : /\bRepair\b/.test(work)
          ? 'Repair'
          : null
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  async function entity(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await entity('normalized_address', situs(p))
  await entity('property_improvement', {
    permit_number: p.PERMITNUMBER,
    application_received_date:
      p.APPLYDATE == null ? null : new Date(p.APPLYDATE).toISOString().slice(0, 10),
    permit_close_date: new Date(p.FINALIZEDATE).toISOString().slice(0, 10),
    improvement_type: action === 'Addition' ? 'BuildingAddition' : kind + 'Construction',
    improvement_action: action,
    improvement_status: 'Completed',
    completion_date: null,
    contractor_type: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await entity('parcel', { parcel_identifier: p.PARCELNUMBER })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  // Only whole-building permits support a property area. Permit valuation is not a fee.
  if (/^(New Single Family - Detached|New Commercial|Modular Home)$/.test(work)) {
    const property = {
      parcel_identifier: p.PARCELNUMBER,
      property_legal_description_text: null,
      property_type: 'Building',
      property_usage_type: kind,
    }
    if (work === 'New Single Family - Detached') property.structure_form = 'SingleFamilyDetached'
    if (work === 'Modular Home') property.structure_form = 'Modular'
    if (p.TOTALSQUAREFEET >= 10 && Number.isFinite(p.TOTALSQUAREFEET))
      property.total_area = String(p.TOTALSQUAREFEET)
    await entity('property', property)
    await link('property_has_property_improvement', 'property', 'property_improvement')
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
