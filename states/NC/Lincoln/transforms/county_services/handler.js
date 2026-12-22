const endpoint =
  'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
function address(raw) {
  const line = clean(raw)
  if (
    typeof raw !== 'string' ||
    /\b(?:UNKNOWN|UNK|NULL|NONE|NA|TBD|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO NAME|MULTIPLE|VACANT|UNDEFINED|NOT AVAILABLE|NO SITUS|PO BOX|P O BOX|AND|OR)\b/.test(
      line,
    )
  )
    throw invalidSourceRecord;
  const unit = / (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    dir = /^(N|S|W|E|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    last === 'TR'
      ? 'Trl'
      : 'St Rd Ave Dr Ln Cir Ct Blvd Trl Hwy Way Pl Ter Path Loop Pkwy Ext Run Aly Cv Pt Bnd Sq'
          .split(' ')
          .find((s) => s.toUpperCase() === last)
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|BOX)\b/.test(name) ||
    /^(?:0+|-+)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Lincoln',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (
    !/^[1-9]\d{9}(?:\d{3})?$/.test(id) ||
    p.parno !== id ||
    p.stcntyfips !== '37109' ||
    p.cntyname !== 'Lincoln' ||
    p.stfips !== '37' ||
    p.cntyfips !== '109' ||
    p.nparno !== '37109_' + id ||
    p.sstate !== 'NC'
  )
    throw invalidSourceRecord;
  if (!['Y', 'N'].includes(p.struct)) throw Error('Uncertain structure status')
  const site = address(p.siteadd)
  const unit = clean(p.sunit).replace(/^(?:UNIT |APT |SUITE |STE |#)\s*/, '')
  if (unit) {
    if (
      !/^[A-Z0-9-]+$/.test(unit) ||
      /^(?:0+|-+|NA|UNK|UNKNOWN|NONE|NULL|TBD)$/.test(unit) ||
      (site.unit_identifier && site.unit_identifier !== unit)
    )
      throw invalidSourceRecord;
    site.unit_identifier = unit
  }
  const city = clean(p.scity),
    zip = clean(p.szip)
  if (
    city &&
    (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:UNK|UNKNOWN|NULL|NONE|NA|TBD|UNASSIGNED)$/.test(city))
  )
    throw Error('Invalid situs city')
  if (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) throw Error('Invalid situs ZIP')
  site.city_name = city || null
  site.postal_code = zip.slice(0, 5) || null
  site.plus_four_postal_code = zip.replace('-', '').slice(5) || null
  for (const [raw, expected] of [
    [p.saddno, site.street_number],
    [p.saddpref, site.street_pre_directional_text],
    [p.saddstname, site.street_name],
    [p.saddstsuf, site.street_post_directional_text],
    [p.saddsttyp, site.street_suffix_type],
  ]) {
    if (clean(raw) && clean(raw) !== clean(expected)) throw Error('Conflicting dedicated situs field')
  }
  if (clean(p.saddstr) && clean(p.saddstr) !== clean(p.siteadd).replace(/^\S+ /, ''))
    throw Error('Conflicting dedicated street')
  return { p, site: { ...site, county_name: 'Lincoln' } }
}

function lastSale(p) {
  // Only the published Last Sale Date can support a transfer.
  const printed = clean(p.saledatetx)
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(printed)
  const text = m ? m[3] + '-' + m[1] + '-' + m[2] : null
  const stamp =
    Number.isSafeInteger(p.saledate) && p.saledate !== 0
      ? new Date(p.saledate).toISOString().slice(0, 10)
      : null
  if ((printed && !text) || (text && stamp && text !== stamp))
    throw Error('Invalid or conflicting sale date')
  const date = text || stamp
  if (
    !date ||
    date <= '1900-01-01' ||
    date >= '2100-01-01' ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    return null
  return date
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'parcel') throw invalidSourceRecord;
  const request = captures[0].request
  const q = request.multiValueQueryString
  const id = /^stcntyfips='37109' AND parno='([1-9]\d{9}(?:\d{3})?)'$/.exec(q?.where?.[0])?.[1]
  if (
    request.method !== 'GET' ||
    request.url !== endpoint ||
    !id ||
    q.where.length !== 1 ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const { p, site } = parcel(data, id)
  let sequence = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await put('normalized_address', site)
  const property = {
    parcel_identifier: p.parno,
    property_legal_description_text: clean(p.legdecfull) || null,
    property_type: p.struct === 'Y' ? 'Building' : 'LandParcel',
  }
  if (p.struct === 'Y') property.build_status = 'Improved'
  if (Number.isInteger(p.structyear) && p.structyear >= 1600 && p.structyear < 2100) {
    if (p.struct === 'N') throw Error('Contradictory structure year')
    property.property_structure_built_year = p.structyear
  }
  const usage = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  }[clean(p.parusedesc)]
  if (usage) property.property_usage_type = usage
  if (clean(p.subdivisio)) property.subdivision = clean(p.subdivisio)
  await put('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const point = data.features[0].centroid
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(point?.x) ||
    !Number.isFinite(point?.y) ||
    Math.abs(point.x) > 180 ||
    Math.abs(point.y) > 90
  )
    throw Error('Invalid parcel centroid')
  await put('location', {
    longitude: point.x,
    latitude: point.y,
    block: null,
    lot: /^LOT ([A-Z0-9-]+)\b/.exec(clean(p.legdecfull))?.[1] || null,
    range: null,
    section: null,
    township: null,
  })
  await link('property_has_location', 'property', 'location')
  const date = lastSale(p)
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
  const sqft = Math.round(p.Shape__Area)
  const acres = p.recareano > 0 ? p.recareano : p.gisacres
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
  if (date) {
    await put('sales_history', { ownership_transfer_date: date })
    await link('property_has_sales_history', 'property', 'sales_history')
    const ref = /^Deed Book\/Page (\d+)\/(\d+)$/i.exec(p.sourceref)
    if (ref && Number(ref[1]) && Number(ref[2])) {
      await put('deed', { book: ref[1], page: ref[2] })
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  let index = 0
  const first = clean(p.ownname),
    second = clean(p.ownname2)
  const combined =
    /^(INC|LLC|LTD|CORP|LP)$/.test(second) || (/\bOF$/.test(first) && / INC$/.test(second))
  for (const owner of new Set(combined ? [first + ' ' + second] : [first, second])) {
    const name = clean(owner).replace(/ JOINT TENANTS \(WROS\)$/, '')
    if (/\b(?:LLC|INC|CORP|LTD|LLP|LP|COMPANY|ASSOCIATION)$/.test(name)) {
      const key = await put('company', { name, sunbiz_document_number: null }, 'company_' + ++index)
      await link('company_has_property', key, 'property')
      continue
    }
    const m = /^([A-Z'-]+),? ([A-Z'-]+)(?: ([A-Z]))?$/.exec(name)
    if (
      !m ||
      /\b(?:DEPARTMENT|COMPANY|HOLDINGS|PROPERTIES|BANK|HEIRS|UNKNOWN|ET AL|TRUST|ESTATE|TRUSTEE|JR|SR|II|III|IV)\b/.test(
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
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      'person_' + ++index,
    )
    await link('person_has_property', key, 'property')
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
