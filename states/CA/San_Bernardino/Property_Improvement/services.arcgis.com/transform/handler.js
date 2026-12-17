// The historical layer mixes MM/DD/YYYY with YYYY/MM/DD and a few malformed strings.
function issueDate(value) {
  const us = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value)
  const iso = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(value)
  const date = us ? [us[3], us[1], us[2]] : iso?.slice(1)
  if (!date) return null
  const day = date.join('-')
  return Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day)
    ? day
    : null
}

const text = (value) => String(value ?? '').trim() || null

function address(number, direction, name, suffix, city, zip) {
  const street = text(name)?.toUpperCase()
  const town = text(city)?.toUpperCase()
  const type = text(suffix)?.toUpperCase()
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(zip))
  const suffixes =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'.split(
      ' ',
    )
  const typeCode = suffixes.find((s) => s.toUpperCase() === type)
  const dir = text(direction)?.toUpperCase() ?? null
  const missing =
    /^(?:UNKNOWN|UNASSIGNED|NONE|NULL|N\/?A|NOT AVAILABLE|VACANT|NO ADDRESS|UNNAMED|TBD|PRIVATE|ADDRESS NOT ASSIGNED)$|PROTECTED|GOV\.? CODE/
  if (
    !/^[1-9]\d*[A-Z]?$/.test(text(number) ?? '') ||
    !street ||
    !/[A-Z0-9]/.test(street) ||
    missing.test(street) ||
    /#|\b(?:APT|UNIT|SUITE|STE|E|N|NE|NW|S|SE|SW|W)\b/.test(street) ||
    (dir && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(dir)) ||
    (type && !typeCode) ||
    !town ||
    !/^[A-Z][A-Z '-]*$/.test(town) ||
    missing.test(town) ||
    !postal ||
    !/^9[0-6]\d{3}$/.test(postal[1])
  )
    throw Error('Incomplete or unsupported property situs')
  return {
    street_number: text(number),
    street_pre_directional_text: dir,
    street_name: street,
    street_suffix_type: typeCode ?? null,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    city_name: town,
    county_name: 'San Bernardino',
    state_code: 'CA',
    country_code: 'US',
    postal_code: postal[1],
    plus_four_postal_code: postal?.[2] ?? null,
  }
}

const parcels =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Internal_SB_County_Parcels_ForPublicView/FeatureServer/0/query'

function parcelEvidence(data, request) {
  const p = data.features?.[0]?.attributes
  const where = request.multiValueQueryString?.where
  if (
    request.method !== 'GET' ||
    request.url !== parcels ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    typeof p?.APN !== 'string' ||
    !/^\d{9}$/.test(p.APN) ||
    where?.length !== 1 ||
    where[0] !== "APN='" + p.APN + "'"
  )
    throw Error('Parcel mismatch')
  const situs = address(
    p.SITUS_NBR,
    p.SITUS_PREDIR,
    p.SITUS_NAME,
    p.SITUS_TYPE,
    p.SITUS_CITY,
    p.SITUS_ZIP,
  )
  // The component fields have no separate unit. Reject extra text in the full situs.
  const full = [
    situs.street_number,
    situs.street_pre_directional_text,
    situs.street_name,
    situs.street_suffix_type,
    situs.city_name,
    'CA',
    text(p.SITUS_ZIP),
  ]
    .filter(Boolean)
    .join(' ')
    .toUpperCase()
  if (
    text(p.SITUS_ADDRESS)?.toUpperCase().replace(/\s+/g, ' ') !== full ||
    text(p.SITUS_UNIT) ||
    text(p.SITUS_APT) ||
    text(p.SITUS_POSTDIR)
  )
    throw Error('Parcel situs has conflicting or unparsed components')
  return { situs, apn: p.APN, p, centroid: data.features[0].centroid }
}

const permits =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Replacement_or_Repair_of_Onsite_Waste_Water_Treatment_Systems_Building_and_Safety_WFL1/FeatureServer/0/query'

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    const request = input.captures.captures.find((c) => c.name === name).request
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  const data = JSON.parse(await readCapture('parcel'))
  const request = input.captures.captures.find((c) => c.name === 'parcel').request
  const { apn, situs } = parcelEvidence(data, request)
  const dataSet = JSON.parse(await readCapture('permits'))
  const permitRequest = input.captures.captures.find((c) => c.name === 'permits').request
  const row = dataSet.features?.[0]?.attributes
  const number = row?.Sheet1__RECORD_ID
  const where = permitRequest.multiValueQueryString?.where
  const issued = issueDate(row?.Sheet1__DATE_PERMIT_ISSUED)
  if (
    permitRequest.method !== 'GET' ||
    permitRequest.url !== permits ||
    dataSet.exceededTransferLimit ||
    dataSet.features?.length !== 1 ||
    !issued ||
    typeof number !== 'string' ||
    !/^[A-Z0-9-]+$/.test(number) ||
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID < 1 ||
    String(row.OBJECTID) !== input.captures.request_identifier ||
    row.Sheet1__APN !== apn + '0000' ||
    where?.length !== 1 ||
    where[0] !== 'OBJECTID=' + row.OBJECTID
  )
    throw Error('Missing, ambiguous or mismatched issued permit')
  const description = text(row.Sheet1__DESCRIPTION) ?? ''
  const replacement = /\breplac/i.test(description)
  const repair = /\brepair/i.test(description)
  const parcelSource = await source('parcel')
  await writeJson('parcel', { parcel_identifier: apn })
  await writeJson('normalized_address', situs)
  await link('parcel_has_source_http_request', 'parcel', parcelSource)
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)
  await writeJson('property_improvement', {
    permit_number: number,
    permit_issue_date: issued,
    improvement_type: /^PLMB-/.test(number) ? 'Plumbing' : null,
    improvement_status: 'Permitted',
    improvement_action: replacement === repair ? null : replacement ? 'Replacement' : 'Repair',
    completion_date: null,
    contractor_type: null,
  })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link(
    'property_improvement_has_source_http_request',
    'property_improvement',
    await source('permits'),
  )
}
