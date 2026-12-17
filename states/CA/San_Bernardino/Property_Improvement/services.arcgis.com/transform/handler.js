// The historical layer mixes MM/DD/YYYY with YYYY/MM/DD and a few malformed strings.
function issueDate(value) {
  const us = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value)
  const iso = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(value)
  const date = us ? [us[3], us[1], us[2]] : iso?.slice(1)
  if (!date) return null
  const day = date.join('-')
  return Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day) ? day : null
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
  return {
    street_number: text(number),
    street_pre_directional_text: /^(N|S|E|W|NE|NW|SE|SW)$/.test(text(direction))
      ? text(direction)
      : null,
    street_name: street && !/\b(E|N|NE|NW|S|SE|SW|W)\b/.test(street) ? street : null,
    street_suffix_type: suffixes.find((s) => s.toUpperCase() === type) ?? null,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    city_name: town && /^[A-Z '-]+$/.test(town) ? town : null,
    county_name: 'San Bernardino',
    state_code: 'CA',
    country_code: 'US',
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    const request = input.captures.captures.find((c) => c.name === name).request
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return key
  }
  const data = JSON.parse(await readCapture('parcel'))
  const { attributes: p, centroid } = data.features[0]
  const apn = p.APN
  const request = input.captures.captures.find((c) => c.name === 'parcel').request
  if (
    data.features.length !== 1 ||
    !/^\d{9}$/.test(apn) ||
    request.multiValueQueryString.where[0] !== "APN='" + apn + "'"
  )
    throw Error('Parcel mismatch')
  const parcelSource = await source('parcel')
  await writeJson('parcel', { parcel_identifier: apn })
  await writeJson(
    'normalized_address',
    address(p.SITUS_NBR, p.SITUS_PREDIR, p.SITUS_NAME, p.SITUS_TYPE, p.SITUS_CITY, p.SITUS_ZIP),
  )
  await link('parcel_has_source_http_request', 'parcel', parcelSource)
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)
  // This group has a single parcel-to-improvement link. Select the most recent issued permit.
  const permits = JSON.parse(await readCapture('permits'))
    .features.map(({ attributes: row }) => {
      if (row.Sheet1__APN !== apn + '0000') throw Error('Permit parcel mismatch')
      const description = text(row.Sheet1__DESCRIPTION) ?? ''
      return {
        permit_number: text(row.Sheet1__RECORD_ID),
        permit_issue_date: issueDate(row.Sheet1__DATE_PERMIT_ISSUED),
        improvement_type: /^PLMB-/.test(row.Sheet1__RECORD_ID) ? 'Plumbing' : 'GeneralBuilding',
        improvement_status: 'Permitted',
        improvement_action: /\breplac/i.test(description)
          ? 'Replacement'
          : /\brepair/i.test(description)
            ? 'Repair'
            : null,
        completion_date: null,
        contractor_type: null,
      }
    })
    .filter((p) => p.permit_number && p.permit_issue_date)
  permits.sort(
    (a, b) =>
      b.permit_issue_date.localeCompare(a.permit_issue_date) ||
      a.permit_number.localeCompare(b.permit_number),
  )
  if (!permits.length) throw Error('No issued permit found')
  await writeJson('property_improvement', permits[0])
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link(
    'property_improvement_has_source_http_request',
    'property_improvement',
    await source('permits'),
  )
}
