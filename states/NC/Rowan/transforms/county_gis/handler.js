const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
const valid = (id) => typeof id === 'string' && /^(?!0+ ?0+$)\d{3}[ A-Z0-9]\d{3}[A-Z0-9]{0,5}$/.test(id)
function address(value, unit = '') {
  const line = upper(value)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]+?) (RD|ST|AV|AVE|BLVD|LN|CT|HWY|WAY|TRL|CIR|DR|PT|TER|PL|PKWY|LOOP|XING|PATH|RUN|CV|EXT|TRCE|ALY|BND|RIDGE|RDG|SQ|WALK)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |#)\s*([A-Z0-9-]+))?$/.exec(
      line,
    )
  const extra = upper(unit).replace(/^(?:APT |UNIT |STE |SUITE |#)\s*/, '')
  if (
    !m ||
    /^99999/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:PO BOX|P O BOX|UNKNOWN|NONE|NULL|NA|UNNAMED|UNASSIGNED|UNAVAILABLE|TBD|TBA|UNK|N A|NOT ASSIGNED|NOT AVAILABLE|NO NAME|NO ADDRESS|MULTIPLE|MISSING|UNDEFINED|REDACTED|PENDING|VACANT|VARIOUS|UNDETERMINED|TEST|INVALID)\b/.test(
      line + ' ' + extra,
    ) ||
    /\b(?:APT|STE|SUITE|UNIT|BLDG|LOT|OR|AND|\d+)\b/.test(m[3]) ||
    (m[6] && extra && m[6] !== extra) ||
    (clean(unit) && !extra) ||
    ((extra || m[6]) && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(extra || m[6]))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: m[3],
    street_pre_directional_text: m[2] || null,
    street_post_directional_text: m[5] || null,
    street_suffix_type: { AV: 'Ave', RIDGE: 'Rdg' }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase(),
    unit_identifier: extra || m[6] || null,
    city_name: null,
    county_name: 'Rowan',
    state_code: 'NC',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
}
const url = 'https://gis.rowancountync.gov/arcgis/rest/services/Public/RowanTaxParcels/MapServer/0/query'
const query = (id) => ({
  where: ["PARCEL_ID='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function parcel(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (p?.PARCEL_ID !== id || !p.PROP_ADDRESS || upper(p.ST_SUFFIX))
    throw invalidSourceRecord;
  const site = address(p.PROP_ADDRESS, p.UNIT)
  for (const [v, expected] of [
    [p.PHYSADDR, site.street_number],
    [p.ST, site.street_number],
    [p.ST_NAME, site.street_name],
    [p.PHYSSTREET, site.street_name],
    [p.PREDIR, site.street_pre_directional_text],
    [p.SUFDIR, site.street_post_directional_text],
    [p.ST_TYPE, site.street_suffix_type],
  ]) {
    if (upper(v).replace(/^AV$/, 'AVE') !== upper(expected))
      throw Error('Conflicting Rowan street fields')
  }
  return { p, site }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const docs = input.captures.captures,
    request = docs[0]?.request,
    q = request?.multiValueQueryString
  const id = /^PARCEL_ID='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    docs.length !== 1 ||
    docs[0].name !== 'parcel' ||
    request.url !== url ||
    request.method !== 'GET' ||
    !valid(id) ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k])) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const { p, site } = parcel(data, id)
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function put(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await put('normalized_address', site)
  const legal = clean(p.LEG_DESC)
  await put('property', {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: 'LandParcel',
    ...(p.IMP_FMV > 0 ? { build_status: 'Improved' } : {}),
  })
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', {
    township: clean(p.TOWNSHIP) || null,
    lot: /\b(?:LOT |L(?=\d))([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    block: /\bBLK ([A-Z0-9-]+)/.exec(legal)?.[1] || null,
    section: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Rowan County GIS parcel ' + id,
    original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = data.features[0].geometry?.rings
  // The target holds a single exterior ring. Preserve holes and multipart geometry in the capture.
  if (rings?.length === 1) {
    const points = rings[0]
    const first = points[0]
    const last = points[points.length - 1]
    if (
      data.spatialReference?.wkid !== 4326 ||
      points.length < 4 ||
      first[0] !== last[0] ||
      first[1] !== last[1] ||
      points.some(
        ([x, y]) => !Number.isFinite(x) || Math.abs(x) > 180 || !Number.isFinite(y) || Math.abs(y) > 90,
      )
    )
      throw Error('Invalid parcel boundary')
    await put('geometry', {
      polygon: points.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const sqft = Math.round(p['Shape.STArea()'])
  const acres = p.DEEDACRE > 0 ? p.DEEDACRE : p.CALCACRE
  if (acres > 0 || sqft > 0) {
    await put('lot', {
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
      lot_size_acre: acres > 0 ? acres : null,
      lot_area_sqft: sqft > 0 ? sqft : null,
      lot_type:
        acres > 0
          ? acres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre'
          : null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  await owners([p.OWNNAME, p.OWN2], put, link)

  if (
    !Number.isInteger(p.TAX_YEAR) ||
    p.TAX_YEAR < 1901 ||
    p.TAX_YEAR > 2099 ||
    ![p.LANDFMV, p.IMP_FMV, p.TOT_VAL].every((v) => Number.isFinite(v) && v >= 0)
  )
    throw Error('Missing or invalid annual valuation')
  await put('tax', {
    tax_year: p.TAX_YEAR,
    property_land_amount: p.LANDFMV,
    property_building_amount: p.IMP_FMV,
    property_market_value_amount: p.LANDFMV + p.IMP_FMV,
    property_assessed_value_amount: p.TOT_VAL,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  await link('property_has_tax', 'property', 'tax')

  const date =
    Number.isSafeInteger(p.DATESOLD) && p.DATESOLD
      ? new Date(p.DATESOLD).toISOString().slice(0, 10)
      : null
  if (date && date > '1900-01-01' && date < '2100-01-01' && !['SPL', 'PT'].includes(p.SALEINST)) {
    if (p.DEEDYEAR && p.DEEDYEAR !== Number(date.slice(0, 4))) throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date }
    if (
      p.SALE_AMT > 0 &&
      Number.isFinite(p.SALE_AMT) &&
      ['WD', 'SPWD', 'SALE'].includes(p.SALEINST) &&
      ['', '$', 'D', 'V', '1'].includes(clean(p.QUALCODE))
    )
      sale.purchase_price_amount = p.SALE_AMT
    await put('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')

    if ([p.DEEDBOOK, p.DEEDPAGE].every((v) => typeof v === 'string' && /^\d+$/.test(v) && +v > 0)) {
      const type = { WD: 'Warranty Deed', SPWD: 'Special Warranty Deed', LE: 'Life Estate Deed' }[
        p.SALEINST
      ]
      await put('deed', { book: p.DEEDBOOK, page: p.DEEDPAGE, ...(type ? { deed_type: type } : {}) })
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file')
    }
  }
}
async function owners(names, put, link, sale = null) {
  const title = (s) => s.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase())
  let i = 0
  for (const name of new Set(
    names.map((v) => upper(v).replace(/ (?:& (?:HUS|WF)(?: ET AL)?|ET AL)$/, '')),
  )) {
    if (
      !name ||
      /\b(?:SEE|COMMENTS|UNKNOWN|UNASSIGNED|NULL|NONE|ESTATE|ESATE|LIFE|TRUSTEE|TRUST|HEIRS|ADDITIONAL|NAMES|ET AL|ETAL|ETUX|AND|COUNTY|CITY|CHURCH|TOWN|BANK)\b/.test(
        name,
      )
    )
      continue
    if (/\b(?:INC|LLC|LTD|CORP|COMPANY|LLP|LP)\.?$/.test(name)) {
      const key = await put(
        'company',
        { name, sunbiz_document_number: null },
        'company_' + (sale || 'owner') + '_' + ++i,
      )
      if (sale) await link('sales_history_has_company', sale, key)
      else await link('company_has_property', key, 'property')
      continue
    }
    const m =
      /^([A-Z][A-Z'-]+) ([A-Z][A-Z'-]+)(?: (?!JR\.?$|SR\.?$|II$|III$|IV$)([A-Z][A-Z'-]*)\.?)?(?: (JR|SR|II|III|IV)\.?)?$/.exec(
        name,
      )
    if (
      !m ||
      /\b(?:STATE|FAMILY|REALTY|HOMES|DEVELOPMENT|HOLDINGS|GROUP|PROPERTIES|RENTALS|ASSOCIATES|INVESTMENTS)\b/.test(
        name,
      )
    )
      continue
    const key = await put(
      'person',
      {
        first_name: title(m[2]),
        last_name: title(m[1]),
        middle_name: m[3] ? title(m[3]) : null,
        suffix_name: { JR: 'Jr.', SR: 'Sr.' }[m[4]] || m[4] || null,
        birth_date: null,
        prefix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      'person_' + (sale || 'owner') + '_' + ++i,
    )
    if (sale) await link('sales_history_has_person', sale, key)
    else await link('person_has_property', key, 'property')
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
