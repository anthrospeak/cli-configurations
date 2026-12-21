const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const unknown =
  /\b(?:UNK|UNKNOWN|INVALID|UNSPECIFIED|UNLISTED|NOT PROVIDED|TO BE DETERMINED|NOT KNOWN|UNAVAILABLE|UNASSIGNED|UNNAMED|UNDETERMINED|UNADDRESSED|UNDEFINED|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:STREET|ADDRESS|NAME)|WITHHELD|REDACTED|VARIOUS|MULTIPLE|PENDING|TBD|TBA|NOT FOUND|MISSING|RESTRICTED|ADDRESS UNKNOWN|NONE|NULL|VACANT|TEST|N\/?A|P\.?\s*O\.? BOX)\b/
const suffixes =
  'Rd St Cir Dr Ln Ct Ave Pike Way Blvd Pl Pkwy Ter Sq Aly Hwy Trl Path Run Xing Walk Loop Mews Rdg Bnd Plz Pt Row Grn Vw Cv Ctr Gln Park Ext Tpke Hts Lndg'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function address(line, city = null, postal = null, state = 'DE') {
  // Some records print the unit between house number and street.
  const text = clean(line).replace(/^(\d+[A-Z]?) (APT|UNIT|STE|SUITE) ([A-Z0-9-]+) (.+)$/, '$1 $4 $2 $3')
  const m = /^(.+?)(?:,? (?:APT |UNIT |SUITE |STE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(text)
  if (!m || unknown.test(text) || /^0+$/.test(m[2])) throw Error('Missing or placeholder street or unit')
  const words = m[1].split(' '),
    number = words.shift()
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const raw = words.pop()
  const suffix =
    suffixes.find((s) => s.toUpperCase() === raw) ??
    {
      DRIVE: 'Dr',
      ROAD: 'Rd',
      STREET: 'St',
      AVENUE: 'Ave',
      COURT: 'Ct',
      LANE: 'Ln',
      HIGHWAY: 'Hwy',
      BOULEVARD: 'Blvd',
    }[raw]
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const zip = /^([0-9][0-9][0-9]\d\d)(?:-(\d{4})?)?$/.exec(postal)
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !words.length ||
    words.some(
      (w) =>
        /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(w) ||
        !/^[-A-Z0-9']+$/.test(w) ||
        /^(?:APT|STE|SUITE|BLDG|UNIT|LOT)$/.test(w),
    ) ||
    !/[A-Z]/.test(words.join('')) ||
    words.some((w) => /^0+$/.test(w)) ||
    (city !== null && (!/^[A-Z][A-Z '-]+$/.test(city) || unknown.test(city))) ||
    (postal !== null && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    county_name: 'Kent',
    city_name: city,
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: m[2] ?? null,
    route_number: null,
  }
}

const url = 'https://pride.kentcountyde.gov/print/print/'
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{17}$)\d{17}$/.test(id))
    throw invalidSourceRecord;
  return { propertyid: [id] }
}
function field(s, label) {
  const parts = s.split('<b>' + label + ':</b>')
  if (parts.length !== 2) throw Error('Expected a single ' + label)
  return clean(
    parts[1]
      .split('</div>')[0]
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;/g, "'"),
  )
}
function card(s, id) {
  const models = [...s.matchAll(/var model = (\{[^\r\n]+\});/g)]
  if (
    models.length !== 1 ||
    !s.includes('KENT COUNTY LEVY COURT') ||
    !s.includes('PROPERTY RECORD REPORT') ||
    !s.includes('</html>')
  )
    throw invalidSourceRecord;
  const a = JSON.parse(models[0][1])
  query(a.PropertyID)
  const parts = [a.ParcelID1, a.ParcelID2, a.ParcelID3, a.ParcelID4, a.ParcelID5, a.ParcelID6]
  if (
    a.PropertyID !== id ||
    a.ParcelID !== field(s, 'Parcel ID') ||
    !/^\d \d{2} \d{5} \d{2} \d{4} \d{3}$/.test(a.ParcelID) ||
    parts.join(' ') !== a.ParcelID ||
    parts.join('') !== id ||
    a.ParcelID7 ||
    a.IsMultiPropertyLocation ||
    a.LocationEndNumber ||
    a.AlternateStreetNumber
  )
    throw invalidSourceRecord;
  const line = field(s, 'Location Address')
  if (
    !/^199\d{2}$/.test(a.LocationZip) ||
    !clean(a.LocationCity) ||
    line !== clean(a.FormattedLocation) + ', ' + clean(a.LocationCity) + ', DE ' + a.LocationZip
  )
    throw Error('Unverified location address')
  const site = address(a.FormattedLocation, clean(a.LocationCity), a.LocationZip)
  if (
    site.street_number !== clean(a.StreetNumber) ||
    site.street_name !== clean(a.StreetName) ||
    clean(site.street_pre_directional_text) !== clean(a.StreetDirection) ||
    [a.CondoUnit, a.ApartmentUnitNumber].some((u) => clean(u) && clean(u) !== site.unit_identifier)
  )
    throw invalidSourceRecord;
  if (
    field(s, 'Property Type') !== clean(a.LandUseCodeDescription) ||
    field(s, 'Legal Description') !== clean(a.LegalDescription)
  )
    throw Error('Contradictory property details')
  return { a, site }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'record' ||
    req?.method !== 'GET' ||
    req.url !== url.slice(0, -1) ||
    req.body != null
  )
    throw invalidSourceRecord;
  function verify(q) {
    const actual = req.multiValueQueryString
    if (
      !actual ||
      Object.keys(actual).length !== Object.keys(q).length ||
      Object.keys(q).some((k) => JSON.stringify(q[k]) !== JSON.stringify(actual[k]))
    )
      throw Error('Conflicting record selector')
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + type + '_' + from + '_' + to })
  const source = 'source_http_request_record'
  await writeJson(source, req)
  if (input.capture_documents?.record)
    await link('source_http_request_has_source_document', source, input.capture_documents.record)
  async function entity(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source)
  }
  const value = (s) => (clean(s) && !unknown.test(clean(s)) && !/^0+$/.test(clean(s)) ? clean(s) : null)

  const s = await readCapture('record')
  const { a, site } = card(s, req.multiValueQueryString?.propertyid?.[0])
  verify(query(a.PropertyID))
  const property = {
    parcel_identifier: a.PropertyID,
    property_type: 'LandParcel',
    property_legal_description_text: value(a.LegalDescription),
  }
  if (a.LandUseCode === 'R') property.property_usage_type = 'Residential'
  if (a.LandUseCodeDescription === 'Single Family Dwelling') property.property_type = 'SingleFamily'
  if (a.LandUseCodeDescription === 'Residential - Vacant Land') property.build_status = 'VacantLand'
  if (a.ImprovedStatusDescription === 'IMPROVED') property.build_status = 'Improved'
  if (a.YearBuilt > 0) {
    if (
      !Number.isInteger(a.YearBuilt) ||
      a.YearBuilt < 1600 ||
      a.YearBuilt > a.YearID + 1 ||
      property.build_status === 'VacantLand'
    )
      throw Error('Conflicting construction year')
    property.property_structure_built_year = a.YearBuilt
    if (field(s, 'Year Built') !== String(a.YearBuilt)) throw invalidSourceRecord;
    if (/^TWNHSE/.test(field(s, 'Building Type'))) property.structure_form = 'TownhouseRowhouse'
  }
  if (a.TotalFinishedArea >= 10) property.livable_floor_area = String(a.TotalFinishedArea)
  if (value(a.SubdivisionDescription)) property.subdivision = value(a.SubdivisionDescription)
  if (value(a.Zone1)) property.zoning = value(a.Zone1)
  await entity('property', property)
  await entity('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await entity('location', {
    lot: value(a.Lot),
    block: value(a.Block),
    section: value(a.Section),
    range: value(a.Range),
    township: null,
  })
  await link('property_has_location', 'property', 'location')
  await entity('file', {
    name: 'Kent County Levy Court property record',
    original_url: url + '?propertyid=' + a.PropertyID,
  })
  await link('property_has_file', 'property', 'file')

  await entity('parcel', { parcel_identifier: a.PropertyID })
  await link('property_has_parcel', 'property', 'parcel')
  const acres =
    a.xrTotalAreaUOMID === 1 && Number.isFinite(a.TotalArea) && a.TotalArea > 0 ? a.TotalArea : null
  if (acres) {
    await entity('lot', {
      lot_size_acre: acres,
      lot_type: !acres
        ? null
        : acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: null,
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  async function addOwner(a, idx) {
    const owner = value(a.ownerName)
    if (!owner) return
    const personKey = 'person_' + idx,
      companyKey = 'company_' + idx
    let kind
    if (/\b(?:LLC|INC|LP|LLP|CORP|CORPORATION|LTD)\.?$/.test(owner) && !owner.includes(' & ')) {
      kind = 'company'
      await entity(kind, { name: owner, sunbiz_document_number: null }, companyKey)
    } else {
      // Kent prints surname first. A second partial name does not supply a surname.
      const first = owner.split(' & ')[0].replace(/ TTEE$/, '')
      const person =
        /^([A-Z]{2,}) ([A-Z]{2,})(?: ((?!JR\b|SR\b|III?\b|IV\b)[A-Z]+))?(?: (JR|SR|II|III|IV))?$/.exec(
          first,
        )
      if (
        !person ||
        /\b(?:TRUST|TRUSTEE|TTEE|ESTATE|ET|AL|LLC|CORP|INC|COUNTY|CITY|STATE|CHURCH|ASSOCIATION|BANK|HOLDINGS|PROPERTIES|GROUP|COMPANY|SCHOOL|DISTRICT|AUTHORITY|OF|LAND|DEVELOPMENT|FAMILY|FOUNDATION|HOA|PARTNERSHIP|INVESTMENTS|REALTY)\b/.test(
          first,
        )
      )
        return
      const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
      kind = 'person'
      await entity(
        kind,
        {
          last_name: title(person[1]),
          first_name: title(person[2]),
          middle_name: title(person[3]),
          suffix_name: { JR: 'Jr.', SR: 'Sr.' }[person[4]] ?? person[4] ?? null,
          prefix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        personKey,
      )
    }
    const key = kind + '_' + idx
    await link(kind + '_has_property', key, 'property')
    // Mailing records are independent of the property address.
    const line = clean(a.OWNADDR),
      other = clean(a.OWNADDR2)
    // A firm on the first line can be followed by its numeric delivery address.
    const street = !other
      ? line
      : /\b(?:LLP|LLC|INC|CORP)\b/.test(line) && /^\d+ /.test(other)
        ? other
        : null
    if (
      street &&
      a.OWNCITY &&
      a.OWNZIP &&
      /^[A-Z]{2}$/.test(clean(a.OWNSTATE)) &&
      (!a.OWNCOUNTRY || /^(US|USA|UNITED STATES)$/.test(clean(a.OWNCOUNTRY)))
    ) {
      let mail
      try {
        mail = address(street, clean(a.OWNCITY), clean(a.OWNZIP), clean(a.OWNSTATE))
      } catch {
        return
      }
      let name = 'normalized_address'
      if (JSON.stringify(mail) !== JSON.stringify(site)) {
        delete mail.county_name
        name = 'normalized_address_owner_' + idx
        await entity('normalized_address', mail, name)
      }
      await link(kind + '_has_mailing_address', key, name)
    }
  }

  // The displayed owner block may carry an additional full name even when
  // the model's secondary fields are empty.
  const owners = field(s, 'Name(s)')
    .split(/<BR\s*\/?\s*>/)
    .map(clean)
    .filter(Boolean)
  if (
    owners.some((v) => v.includes('<')) ||
    new Set(owners).size !== owners.length ||
    [a.Owner1, a.Owner2, a.Owner3].some((name, i) => name && clean(name) !== owners[i])
  )
    throw Error('Conflicting property owners')
  for (const [idx, name] of owners.entries()) {
    const given = a['Owner' + (idx + 1) + 'FirstName'],
      last = a['Owner' + (idx + 1) + 'LastName']
    if (given && last && clean(last + ' ' + given) !== name) continue
    await addOwner(
      {
        ownerName: name,
        OWNADDR: a.BillingAddress,
        OWNADDR2: a.BillingAddress2,
        OWNCITY: a.City,
        OWNSTATE: a.State,
        OWNZIP: a.ZipCode,
        OWNCOUNTRY: a.Country,
      },
      idx,
    )
  }
  if (a.YearBuilt) {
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
    const height = /^(\d+(?:\.\d+)?) STORY$/.exec(field(s, 'Height'))
    if (height) structure.number_of_stories = Number(height[1])
    structure.architectural_style_type =
      { COLONIAL: 'Colonial', RANCH: 'Ranch' }[field(s, 'Building Type')] ?? null
    await entity('structure', structure)
    await link('property_has_structure', 'property', 'structure')
    if (field(s, 'Heat') === 'CENTRAL AIR CONDITIONING') {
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
      }
      utility.cooling_system_type = 'CentralAir'
      await entity('utility', utility)
      await link('property_has_utility', 'property', 'utility')
    }
  }
  // Counts alone cannot establish the required room finish and exterior flags.

  // Keep the assessment and transfer rows printed on this same record.
  // No additional requests, no assumption that a transaction price is per lot.
  if (
    Number.isInteger(a.YearID) &&
    a.YearID > 1900 &&
    a.YearID <= 2100 &&
    s.includes('<legend>Assessed Values:</legend>')
  ) {
    const amounts = [a.TotalLandValue, a.TotalBuildingValue, a.TotalYardItemValue, a.TotalValue]
    if (amounts.every((v) => Number.isFinite(v) && v >= 0)) {
      if (a.TotalLandValue + a.TotalBuildingValue + a.TotalYardItemValue !== a.TotalValue)
        throw Error('Contradictory assessment')
      await entity('tax', {
        tax_year: a.YearID,
        property_land_amount: a.TotalLandValue,
        property_building_amount: a.TotalBuildingValue,
        property_assessed_value_amount: a.TotalValue,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      })
      await link('property_has_tax', 'property', 'tax')
    }
  }
  const dates = new Map()
  for (const block of s.split('<b>Recorded Date:</b>').slice(1)) {
    const raw = field(block, 'Sale Date')
    if (!raw || ['1/1/1900', '12/30/1899'].includes(raw)) continue
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
    if (!m) throw Error('Invalid report sale date')
    const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    if (date < '1800-01-01' || date > '2100-01-01' || new Date(date).toISOString().slice(0, 10) !== date)
      throw invalidSourceRecord;
    const ref = field(block, 'Legal Ref')
    if (!dates.has(date)) dates.set(date, new Set())
    if (ref) dates.get(date).add(ref)
  }
  for (const [i, date] of [...dates.keys()].sort().reverse().entries()) {
    const sale = 'sales_history_' + i
    await entity('sales_history', { ownership_transfer_date: date }, sale)
    await link('property_has_sales_history', 'property', sale)
    for (const [j, ref] of [...dates.get(date)].entries()) {
      const parts = /^(D\s*\d+)-(\d+)$/.exec(ref)
      if (!parts) continue
      const deed = 'deed_' + i + '_' + j
      await entity('deed', { book: parts[1], page: parts[2] }, deed)
      await link('sales_history_has_deed', sale, deed)
      await link('deed_has_file', deed, 'file')
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["assessment"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('t')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
