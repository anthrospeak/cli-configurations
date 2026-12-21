const url = 'https://appsweb.mohave.gov/data_apps/api/assessor_parcel_search/parcel_summary'
function checked(data, pin) {
  if (data?.status !== 200 || !Array.isArray(data.result) || data.result.length !== 1)
    throw Error('Expected one real property summary')
  const row = data.result[0],
    owners = row.owner_summary
  if (
    !Array.isArray(owners) ||
    owners.length !== 1 ||
    owners[0].parcel_no !== pin ||
    owners[0].account_no !== 'R' + pin.replace(/-/g, '') ||
    owners[0].flag_type ||
    !owners[0].site_address?.trim()
  )
    throw invalidSourceRecord;
  return row
}
const suffixes = new Map(
  'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'
    .split(' ')
    .map((x) => [x.toUpperCase(), x]),
)
function address(raw) {
  const line = raw?.trim().toUpperCase().replace(/\s+/g, ' ')
  const m =
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:# *|(?:UNIT|APT|STE|SPACE|SPC|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (
    !m ||
    /\b(?:UNKNOWN|UNK|NO SITUS|NOT AVAILABLE|TO BE DETERMINED|NULL|NO ADDRESS|NONE|NOT ASSIGNED|UNASSIGNED|UNNAMED|TBD|VACANT|UNDETERMINED|N\/A|P\.?O\.? BOX)\b/.test(
      line,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(m[2]) ||
    /\b(?:UNIT|APT|SUITE|STE|SPC|SPACE|BLDG|LOT|PMB|TRLR)\b/.test(m[2])
  )
    throw invalidSourceRecord;
  const parts = m[2].split(' ')
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.get(parts.pop())
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  if (
    !suffix ||
    /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(parts.join(' ')) ||
    !/[A-Z]/.test(parts.join(' ')) ||
    parts.slice(0, -1).some((x, i) => suffixes.has(x) && /^\d/.test(parts[i + 1]))
  )
    throw Error('Unresolved street or unit')
  return {
    street_number: m[1],
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'AZ',
    county_name: 'Mohave',
    country_code: 'US',
  }
}
function amount(value) {
  if (!/^\$(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?$/.test(value)) throw Error('Invalid dollar amount')
  return Number(value.replace(/[$,]/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const docs = input.captures.captures,
    request = docs[0]?.request,
    q = request?.multiValueQueryString,
    pin = q?.parcel?.[0]
  if (
    docs.length !== 1 ||
    docs[0].name !== 'summary' ||
    !input.capture_documents?.summary ||
    request?.url !== url ||
    request.method !== 'GET' ||
    Object.keys(request).length !== 3 ||
    !Array.isArray(q?.parcel) ||
    !Array.isArray(q?.type) ||
    !/^\d{3}-\d{2}-\d{3}[A-Z]?$/.test(pin) ||
    Object.keys(q).length !== 2 ||
    q.parcel.length !== 1 ||
    q.type?.length !== 1 ||
    q.type[0] !== 'real'
  )
    throw invalidSourceRecord;
  const row = checked(JSON.parse(await readCapture('summary')), pin)
  const owner = row.owner_summary[0],
    site = address(owner.site_address)
  if (
    !Array.isArray(row.property_reference_summary) ||
    row.property_reference_summary.length !== 1 ||
    !Array.isArray(row.improvement_data)
  )
    throw invalidSourceRecord;
  const ref = row.property_reference_summary[0],
    id = pin.replace(/-/g, '')
  const location = {
    township: ref.parcel_town || null,
    range: ref.parcel_range || null,
    section: ref.parcel_section || null,
    block: null,
  }
  const coords = owner.coordinates
  if (coords?.latitude != null && coords?.longitude != null) {
    if (
      !Number.isFinite(coords.latitude) ||
      !Number.isFinite(coords.longitude) ||
      coords.latitude < 31 ||
      coords.latitude > 38 ||
      coords.longitude < -115.5 ||
      coords.longitude > -109
    )
      throw invalidSourceRecord;
    Object.assign(location, { latitude: coords.latitude, longitude: coords.longitude })
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: ref.assessor_description?.trim() || null,
  }
  const buildings = row.improvement_data.filter((x) => !/Yard Improvements$/i.test(x.description))
  if (new Set(buildings.map((x) => x.bldg_id)).size !== buildings.length)
    throw Error('Duplicate improvement')
  const homes = buildings.filter((x) =>
    /^(Single Family Residential|Duplex|Townhouse|Condominium|Affixed Mobile Home)$/i.test(
      x.description,
    ),
  )
  const home = homes.length === 1 ? homes[0] : null
  if (row.improvement_data.length) property.build_status = 'Improved'
  if (row.improvement_data.some((r) => r.description === 'Residential Yard Improvements'))
    property.property_usage_type = 'Residential'
  if (home) {
    property.property_type = home.description === 'Affixed Mobile Home' ? 'ManufacturedHome' : 'Building'
    property.property_usage_type = 'Residential'
    if (property.property_type === 'ManufacturedHome') property.structure_form = 'MobileHome'
    const years = /^(\d{4}) \/ (\d{4})$/.exec(home.base_year_adjusted_year)
    if (years && Number(years[1]) >= 1800 && Number(years[1]) <= Number(home.tax_year)) {
      property.property_structure_built_year = Number(years[1])
      if (Number(years[2]) >= Number(years[1]) && Number(years[2]) <= Number(home.tax_year))
        property.property_effective_built_year = Number(years[2])
    }
    if (
      buildings.every(
        (r) =>
          (r === home || /^(Garage|Stable|Guest House)$/i.test(r.description)) &&
          /^[1-9]\d+$/.test(r.sf),
      )
    )
      property.total_area = String(buildings.reduce((n, x) => n + Number(x.sf), 0))
  }
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function entity(type, data, key = type) {
    await writeJson(key, data)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.summary,
  )
  await entity('property', property)
  await entity('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await entity('location', location)
  await link('property_has_location', 'property', 'location')
  await entity('file', {
    name: 'Mohave County Assessor parcel summary ' + pin,
    original_url: url + '?parcel=' + pin + '&type=real',
  })
  await link('property_has_file', 'property', 'file')
  const years = row.summary_by_year
  if (!Array.isArray(years) || years.length !== 1 || !Array.isArray(years[0]) || !years[0].length)
    throw invalidSourceRecord;
  const seen = new Set()
  for (const y of years[0]) {
    if (!Number.isInteger(y.tax_year) || y.tax_year < 1900 || y.tax_year > 2100 || seen.has(y.tax_year))
      throw Error('Missing or duplicate roll year')
    seen.add(y.tax_year)
    const tax = {
      tax_year: y.tax_year,
      property_land_amount: amount(y.land_value),
      property_building_amount: amount(y.improvement_value),
      property_market_value_amount: amount(y.full_cash_val),
      property_assessed_value_amount: amount(y.assessed_limited_val),
      property_exemption_amount: amount(y.exempt_amt),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (
      Math.abs(
        tax.property_land_amount + tax.property_building_amount - tax.property_market_value_amount,
      ) > 1
    )
      throw invalidSourceRecord;
    if (tax.property_exemption_amount === 0)
      tax.property_taxable_value_amount = tax.property_assessed_value_amount
    const key = 'tax_' + y.tax_year
    await entity('tax', tax, key)
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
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
