const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(line, extra, city, postal, state = 'FL') {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|PARK|RDG|HTS|CRES|VW|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|MISSING|NOT APPLICABLE|TBA|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|BLDG|APT|UNIT|SUITE|STE)$/.test(m[6] || unit || '') ||
    /\b(?:BLK|BLOCK|OFF|OR|AND|UNDEFINED|NO ADDRESS|PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
    (clean(extra) && !unit)
  )
    throw invalidSourceRecord;
  if (m[6] && unit && m[6] !== unit) throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}

const service = 'https://parcelview.srcpa.gov/'
function parcel(data, id) {
  const p = data.parcelInformation
  if (
    typeof id !== 'string' ||
    !/^\d{2}-\d[NS]-\d\d-[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{4}$/.test(id) ||
    data.empty !== false ||
    data.parcelStatus !== false ||
    data.parentWebsite !== 'https://srcpa.gov' ||
    p?.number !== id ||
    p.sectionTownshipRange !== id.slice(0, 8)
  )
    throw invalidSourceRecord;
  const m = upper(p.situs).match(/^([^,]+), ([^,]+), (325\d\d)(?:-(\d{4}))?$/)
  if (!m) throw Error('Missing unambiguous situs')
  const site = {
    ...address(m[1], '', m[2], m[3]),
    county_name: 'Santa Rosa',
    plus_four_postal_code: m[4] || null,
  }
  const legal = upper(p.legalDescription)
  const condo =
    data.condoInfo ||
    /\(0004\d\d\)/.test(p.propertyUsage) ||
    /CONDOMINIUM|\bCONDO\b/.test(upper(p.propertyUsage))
  const unit = legal.match(/^(?:CONDO(?:MINIUM)? )?UNIT (?:NO\.? )?#?([A-Z0-9-]+)\b/)?.[1]
  if (
    condo &&
    [...legal.matchAll(/\bUNIT (?:NO\.? )?#?([A-Z0-9-]+)\b/g)].some(
      (m) => m[1] !== site.unit_identifier,
    )
  )
    throw invalidSourceRecord;
  if ((condo && !site.unit_identifier) || (unit && unit !== site.unit_identifier))
    throw invalidSourceRecord;
  return site
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const cap = input.captures,
    req = cap.captures[0]?.request,
    q = req?.multiValueQueryString
  const data = JSON.parse(await readCapture('parcel')),
    p = data.parcelInformation,
    id = p?.number
  const site = parcel(data, id)
  if (
    (cap.request_identifier != null && cap.request_identifier !== id) ||
    cap.captures.length !== 1 ||
    cap.captures[0].name !== 'parcel' ||
    Object.keys(req || {})
      .sort()
      .join() !== 'method,multiValueQueryString,url' ||
    req.url !== service.slice(0, -1) ||
    req.method !== 'GET' ||
    Object.keys(q || {}).length !== 2 ||
    JSON.stringify(q.parcel) !== JSON.stringify([id]) ||
    JSON.stringify(q._data) !== '["routes/_index"]' ||
    cap.sourceUrl !== service + '?parcel=' + id + '&_data=routes%2F_index'
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  await emit('normalized_address', site)
  const buildings = data.buildings.units,
    b = buildings.length === 1 ? buildings[0] : null
  const legal = clean(p.legalDescription) || null
  const use = upper(p.propertyUsage),
    code = use.match(/\(0(\d{3})\d\d\)$/)?.[1]
  const types = {
    '000': 'VacantLand',
    '001': 'SingleFamily',
    '002': 'MobileHome',
    '003': 'MultipleFamily',
    '004': 'Condominium',
    '005': 'Cooperative',
    '006': 'Retirement',
    '007': 'MiscellaneousResidential',
    '008': 'MultipleFamily',
    '009': 'ResidentialCommonElementsAreas',
  }
  const type = /^TOWNHOUSE/.test(use) ? 'Townhouse' : types[code] || 'LandParcel'
  const yr = (n) => (Number.isInteger(n) && n >= 1700 && n <= 2100 ? n : undefined)
  const units = b?.units > 0 && Number.isInteger(b.units) ? b.units : undefined
  const area = (n) => (Number.isInteger(n) && n >= 10 ? String(n) : undefined)
  const zones = [...new Set(data.zonings.map((z) => clean(z.code)).filter(Boolean))]
  await emit('property', {
    parcel_identifier: id,
    property_type: type,
    property_legal_description_text: legal,
    property_usage_type: types[code]
      ? 'Residential'
      : /^0[123]/.test(code)
        ? 'Commercial'
        : /^04/.test(code)
          ? 'Industrial'
          : /^0[56]/.test(code)
            ? 'Agricultural'
            : undefined,
    subdivision: clean(p.subdivision?.description) || undefined,
    zoning: zones.join(', ') || undefined,
    property_structure_built_year: yr(b?.yearBuilt.actual),
    property_effective_built_year: yr(b?.yearBuilt.effective),
    structure_form:
      type === 'MobileHome' ? 'MobileHome' : type === 'Townhouse' ? 'TownhouseRowhouse' : undefined,
    ownership_estate_type:
      code === '004' ? 'Condominium' : code === '005' ? 'Cooperative' : undefined,
    number_of_units: units,
    number_of_units_type: [undefined, 'One', 'Two', 'Three', 'Four'][units],
    build_status: buildings.length ? 'Improved' : /^VACANT/.test(use) ? 'VacantLand' : undefined,
    total_area: area(b?.squareFeet.actual),
    area_under_air: area(b?.squareFeet.heated),
  })
  await link('property_has_address', 'property', 'normalized_address')
  const [section, township, range] = p.sectionTownshipRange.split('-')
  const platted =
    legal &&
    !/\b(?:COM|COMM|THN|THENCE|LOTS|PORTION)\b|\bLOT .+\bLOT (?:\d|[A-Z]\b)|\bLOT \w+ (?:AND|&|TO) \d/.test(
      legal,
    ) &&
    legal.match(/\bLOT ([A-Z0-9-]+)(?: (?:BLK|BLOCK) ([A-Z0-9-]+))?\b/)
  await emit('location', {
    section,
    township,
    range,
    lot: platted?.[1] || null,
    block: platted?.[2] || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Santa Rosa County Property Appraiser ' + id,
    original_url: cap.sourceUrl,
  })
  await link('property_has_file', 'property', 'file')
  const years = new Map(),
    keys = new Set()
  for (const v of data.valuation.values) {
    const label = clean(v.valueType.description)
    if (!Number.isSafeInteger(v.parcelKey) || v.parcelKey <= 0)
      throw Error('Missing assessment parcel key')
    keys.add(v.parcelKey)
    if (
      !Number.isInteger(v.taxYear) ||
      v.taxYear < 1900 ||
      v.taxYear > 2100 ||
      !Number.isFinite(v.amount)
    )
      throw invalidSourceRecord;
    if (!years.has(v.taxYear)) years.set(v.taxYear, new Map())
    const row = years.get(v.taxYear)
    if (row.has(label) && row.get(label) !== v.amount) throw invalidSourceRecord;
    row.set(label, v.amount)
  }
  if (!years.size || keys.size !== 1) throw invalidSourceRecord;
  if (
    data.zonings.some(
      (z) => z.uniqueKey && !String(z.uniqueKey).startsWith(String([...keys][0]) + '-'),
    )
  )
    throw Error('Assessment and zoning refer to different parcels')
  const mill = p.millage
  for (const [year, row] of years) {
    const current = year === data.trimYear
    const assessed = row.get('Co. Assessed Value'),
      taxable =
        row.get('Co. Taxable Value') ?? (row.get('Exempt Value') === assessed ? 0 : undefined),
      market = row.get('Just (Market) Value'),
      exempt = row.get('Exempt Value')
    if (
      !(assessed >= 0 && taxable >= 0 && market >= 0 && taxable <= assessed) ||
      (exempt != null && exempt !== assessed - taxable)
    )
      throw Error('Incomplete or inconsistent county values')
    for (const label of [
      'Building Value',
      'Land Value',
      'Exempt Value',
      'School Taxable',
      'City Taxable',
    ])
      if (row.get(label) < 0) throw invalidSourceRecord;
    if (row.get('School Taxable') > row.get('School Assessed'))
      throw invalidSourceRecord;
    const value = row.get('Building Value')
    const costs =
      current &&
      b &&
      b.value === value &&
      b.replacementCost.newLessDepr === value &&
      b.replacementCost.new > 0
        ? b.replacementCost
        : null
    const tax = 'tax_' + year
    await emit(
      'tax',
      {
        tax_year: year,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
        property_building_amount: value ?? null,
        property_land_amount: row.get('Land Value'),
        property_assessed_value_amount: assessed,
        property_market_value_amount: market,
        property_taxable_value_amount: taxable,
        county_taxable_value_amount: taxable,
        city_taxable_value_amount: row.get('City Taxable'),
        school_taxable_value_amount: row.get('School Taxable'),
        property_exemption_amount: exempt ?? assessed - taxable,
        building_replacement_cost_amount: costs?.new,
        building_depreciated_value_amount: costs?.newLessDepr,
        homestead_cap_loss_amount:
          assessed > 0 && row.get('Homestead Assessed') === assessed && market >= assessed
            ? market - assessed
            : undefined,
        millage_rate:
          mill?.year === year && mill.certified === true && mill.rate > 0
            ? Number((mill.rate * 1000).toFixed(6))
            : undefined,
      },
      tax,
    )
    await link('property_has_tax', 'property', tax)
    const exemptions = current
      ? p.exemptions
          .map((x) => upper(x.description))
          .map(
            (s) =>
              ({
                'HOMESTEAD EXEMPTION': 'Homestead',
                'AFORDABLE HOUSING': 'Affordable Housing',
                'AFFORDABLE HOUSING': 'Affordable Housing',
              })[s],
          )
          .filter(Boolean)
      : []
    const benefit = (type) => ({
      exemption_type: type,
      tax_year: year,
      ...(p.exemptions.length === 1 && exempt > 0 ? { exemption_value: exempt } : {}),
    })

    await link('tax_has_file', tax, 'file')
    if (exemptions.length === 1) {
      await emit('tax_exemption', benefit(exemptions[0]))
      await link('tax_has_exemptions', tax, 'tax_exemption')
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
