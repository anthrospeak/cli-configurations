const unknown =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNDEFINED|NOT AVAILABLE|MULTIPLE|AND|OR|PO BOX|P O BOX)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row'.split(
    ' ',
  )
const endpoint =
  'https://services1.arcgis.com/W6gamXPYQeLXrdAd/arcgis/rest/services/Permit_Locations/FeatureServer/0/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const types = {
  'NEW HOME': 'ResidentialConstruction',
  'NEW DECK': 'GeneralBuilding',
  POOL: 'PoolSpaInstallation',
  'CHANGE OUT MECHANICAL': 'MechanicalHVAC',
  MECHANICAL: 'MechanicalHVAC',
  ELECTRICAL: 'Electrical',
  PLUMBING: 'Plumbing',
  'INC ELEC': 'Electrical',
  'INCLUDED ELECTRICAL': 'Electrical',
  'INC PLUMB': 'Plumbing',
  'INCLUDED PLUMBING': 'Plumbing',
  'INC MECH': 'MechanicalHVAC',
  'INCLUDED MECHANICAL': 'MechanicalHVAC',
  'INC MECH-GAS': 'GasInstallation',
  'INCLUDED MECHANICAL-GAS': 'GasInstallation',
  'T-POLE': 'Electrical',
  'INCLUDED T-POLE': 'Electrical',
  'TEMPORARY ELECTRICAL POWER': 'Electrical',
  'REMODEL/REPAIR': 'GeneralBuilding',
  DEMOLITION: 'Demolition',
  ADDITION: 'BuildingAddition',
  ROOFING: 'Roofing',
  SOLAR: 'Solar',
  'MOBILE HOME ( SINGLE WIDE)': 'MobileHomeRV',
  'MOBILE HOME ( DOUBLE WIDE)': 'MobileHomeRV',
}
function day(d) {
  if (
    typeof d !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    d <= '1900-01-01' ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw invalidSourceRecord;
  return d
}
function where(row) {
  if (
    Object.keys(row || {})
      .sort()
      .join() !== 'DateIssued,PermitNumber,request_identifier' ||
    ![row.request_identifier, row.PermitNumber].every(
      (n) => typeof n === 'string' && /^(?!0+$)\d{1,20}$/.test(n),
    ) ||
    typeof row.DateIssued !== 'string' ||
    !/^\d{4}-\d\d-\d\d [0-2]\d:[0-5]\d:[0-5]\d(?:\.\d{1,9})?$/.test(row.DateIssued)
  )
    throw invalidSourceRecord;
  day(row.DateIssued.slice(0, 10))
  return (
    "ProjectNumber='" +
    row.request_identifier +
    "' AND PermitNumber='" +
    row.PermitNumber +
    "' AND DateIssued='" +
    row.DateIssued +
    "'"
  )
}
const identity = ({ ProjectNumber, PermitNumber, DateIssued }) => ({
  request_identifier: ProjectNumber,
  PermitNumber,
  DateIssued,
})
function permit(data, filter) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    where(identity(r)) !== filter ||
    !Object.hasOwn(types, clean(r.PermitType)) ||
    Number(r.DateIssued.slice(0, 4)) !== r.PermitYear ||
    Number(r.DateIssued.slice(5, 7)) !== r.PermitMonth ||
    !/^(?!0+$)\d{3}[A-Z0-9]{5,9}$/.test(clean(r.ParcelID))
  )
    throw Error('Permit, date or parcel conflict')
  const match = /^(.*?) (\d{5})(?:-(\d{4}))?$/.exec(clean(r.ParcelAddress))
  if (!match || unknown.test(match[1]) || /^(00000|99999)$/.test(match[2])) throw Error('Missing situs')
  const unit = / (?:UNIT |APT |STE |SUITE |#)\s*([A-Z0-9-]+)$/.exec(match[1])
  const parts = (unit ? match[1].slice(0, unit.index) : match[1]).split(' ')
  const number = parts.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes.find((x) => x.toUpperCase() === last)
  const name = parts.join(' ')
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(name) ||
    /^0+$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    r,
    site: {
      street_number: number,
      street_name: name,
      street_suffix_type: suffix,
      street_pre_directional_text: pre,
      street_post_directional_text: post,
      unit_identifier: unit?.[1] || null,
      city_name: null,
      postal_code: match[2],
      plus_four_postal_code: match[3] || null,
      state_code: 'NC',
      county_name: 'Brunswick',
      country_code: 'US',
      route_number: null,
    },
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const req = caps[0]?.request
  const q = req?.multiValueQueryString
  if (
    caps.length !== 1 ||
    caps[0].name !== 'permit' ||
    req.method !== 'GET' ||
    req.url !== endpoint ||
    q?.where?.length !== 1 ||
    q.outFields?.[0] !== '*'
  )
    throw invalidSourceRecord;
  const { r, site } = permit(JSON.parse(await readCapture('permit')), q.where[0])
  if (input.captures.request_identifier !== r.ProjectNumber) throw invalidSourceRecord;
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  async function put(name, data) {
    await writeJson(name, data)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await put('normalized_address', site)
  await put('parcel', { parcel_identifier: clean(r.ParcelID) })
  const kind = clean(r.PermitType)
  const work = clean(r.Description)
  const status = clean(r.PermitStatus)
  const pi = 'property_improvement'
  const data = {
    permit_number: r.PermitNumber,
    permit_issue_date: r.DateIssued.slice(0, 10),
    improvement_type: types[kind],
    improvement_action: /^NEW (HOME|DECK)\b/.test(work)
      ? 'New'
      : kind === 'CHANGE OUT MECHANICAL'
        ? 'Replacement'
        : kind === 'ADDITION'
          ? 'Addition'
          : null,
    improvement_status: /^(VOID|CANCELLED|CANCELED)$/.test(status)
      ? 'Cancelled'
      : clean(r.PemitProjectStatus) === 'COMPLETE'
        ? 'Completed'
        : status === 'ACTIVE'
          ? 'Permitted'
          : null,
    completion_date: null,
    contractor_type: null,
  }
  if (Number.isFinite(r.PermitAmount) && r.PermitAmount >= 0) data.fee = r.PermitAmount
  await put(pi, data)
  await link('parcel_has_property_improvement', 'parcel', pi)
  await link('property_improvement_has_address', pi, 'normalized_address')
  await put('file', {
    name: 'Brunswick project ' + r.ProjectNumber + ' permit ' + r.PermitNumber,
    document_type: 'BuildingPermit',
    original_url:
      endpoint +
      '?where=' +
      encodeURIComponent(q.where[0]).replace(/'/g, '%27') +
      '&outFields=%2A&returnGeometry=false&f=json',
  })
  await link('property_improvement_has_file', pi, 'file')
  const name = clean(r.SubContractor)
  if (/\b(?:LLC|INC|CORP|COMPANY|LTD|LLP)\b/.test(name)) {
    await put('company', { name, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', pi, 'company')
  }
  const stories = /\bSTORIES: (\d+(?:\.\d+)?)\b/.exec(work)
  const slab = /FOUNDATION TYPE: MONO SLAB\b/.test(work)
  const stem = /FOUNDATION TYPE: STEM WALL/.test(work)
  if (stories || slab || stem) {
    const structure = {
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
    }
    if (stories && Number(stories[1]) > 0) structure.number_of_stories = Number(stories[1])
    if (slab) structure.foundation_type = 'Slab on Grade'
    if (stem) structure.foundation_type = 'Stem Wall'
    await put('structure', structure)
    await link('property_improvement_has_structure', pi, 'structure')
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
