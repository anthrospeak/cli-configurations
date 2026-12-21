const text = value => (value ?? '').trim().replace(/\s+/g, ' ')
const upper = value => text(value).toUpperCase()

function situs(a) {
  const number = upper(a.streetnum)
  const pre = upper(a.streetpre)
  const suffix = upper(a.streetsuf)
  const city = upper(a.streetcity)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.streetzip))
  const raw = upper(a.streetnam)
  const unit = / (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  const street = unit ? raw.slice(0, unit.index) : raw
  const missing = /\b(?:NONE|NA|N A|UNDEFINED|TEST|PLACEHOLDER|UNK|UNKNOWN|UNASSIGNED|UNNAMED|UNDEVELOPED|NO STREET|ADDRESS NOT FOUND|PENDING|UNAVAILABLE|TBD|UNDETERMINED|INVALID|VACANT|NULL|REDACTED|CONFIDENTIAL|NO (?:SITUS|ADDRESS|NAME)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE))\b|^X+$/
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
      !/[A-Z]/.test(street) || /\b(?:[NS][EW]?|[EW]|UNIT|SUITE|APT|STE|BLDG|LOT|P\.?O\.? BOX)\b/.test(street) ||
      [street, city, unit?.[1] || ''].some(v => missing.test(v)) || /^0+$/.test(unit?.[1]) ||
      upper(a.streetstat) !== 'TX' || !city || !zip || (city && !/^[A-Z][A-Z '-]*$/.test(city)) ||
      (text(a.streetzip) && (!zip || /^(00000|99999)$/.test(zip[1]))) ||
      (pre && !/^(?:[NS][EW]?|[EW])$/.test(pre)) ||
      (suffix && !/^(?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(suffix)))
    throw Error('Missing, ambiguous or placeholder Ellis CAD situs')
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Ellis', city_name: city || null,
    postal_code: zip?.[1] || null, plus_four_postal_code: zip?.[2] || null,
    street_number: number, street_name: street, street_pre_directional_text: pre || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: null, route_number: null, unit_identifier: unit?.[1] || null,
  }
}

const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()

// Only the primary property fields establish the situs. Validate every roll
// row, including future rolls, against its own component and display fields.
function rollOf({ results, totalProperty }, id) {
  if (!Array.isArray(results) || !results.length || results.length !== totalProperty?.propertyCount)
    throw Error('Incomplete Ellis roll')
  const years = new Map()
  let current, address
  for (const x of results) {
    const year = Number(x.pYear)
    if (String(x.pid) !== id ||
        !clean(x.geoID) || x.geoID !== results[0].geoID || (x.simpleGeo && x.simpleGeo !== x.geoID) ||
        x.confidential !== 0 || x.confidentialName || x.webSuppression !== 0 ||
        x.propType !== 'R' || x.active !== 'Yes' || x.inactive !== 0 ||
        ![0,1].includes(x.valueReady) || !/^\d{4}$/.test(x.pYear) || year < 1900 ||
        year > new Date().getUTCFullYear() + 1 || !x.ownerID || !x.pAccountID)
      throw Error('Unavailable, duplicate or conflicting Ellis roll')
    // The same PID can have multiple owner accounts with different tax
    // office references. Reject duplicate rows or disagreements on the site.
    const rows = years.get(year) || []
    if (rows.some(r => r.ownerID === x.ownerID || r.pAccountID === x.pAccountID ||
        ['valueReady','legalDescription','additionalLegal','legalAcreage','block','lot','tract',
          'longitude','latitude','deedDt','useCd','zoning'].some(k => clean(r[k]) !== clean(x[k]))))
      throw Error('Duplicate or conflicting Ellis ownership rows')
    rows.push(x)
    years.set(year, rows)
    if (x.valueReady && (!current || x.pYear > current.pYear)) current = x
    const street = [x.streetNum, x.streetPrefix, x.streetName, x.streetSuffix].map(clean).filter(Boolean).join(' ')
    const line = [street, clean(x.streetSecondary)].filter(Boolean).join(' ')
    const full = [line, x.city, x.state, x.zip].map(clean).join(', ')
    const unit = /^(?:APT |UNIT |SUITE |STE |#\s*)([A-Z0-9-]+)$/.exec(clean(x.streetSecondary))?.[1]
    const legal = clean(x.legalDescription)
    if (x.primarySitus !== 1 || street !== clean(x.streetPrimary) || full !== clean(x.fullSitus) ||
        x.international || (x.country && !['US','USA','UNITED STATES'].includes(clean(x.country))) ||
        !clean(x.city) || !clean(x.zip) || x.mhSpaceNum || (clean(x.streetSecondary) && !unit) ||
        (clean(x.condoUnit) && clean(x.condoUnit) !== unit) ||
        (/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && (!unit || [...legal.matchAll(/\bUNIT #?([A-Z0-9-]+)/g)].some(m => m[1] !== unit))))
      throw Error('Unresolved Ellis situs or unit')
    const site = situs({
      streetnum: x.streetNum, streetpre: x.streetPrefix, streetnam: x.streetName,
      streetsuf: x.streetSuffix, streetcity: x.city, streetstat: x.state, streetzip: x.zip,
    })
    if (site.unit_identifier) throw Error('Embedded unit in base street name')
    if (unit && /^(?:0+|NA|NULL|UNKNOWN|TBD|NONE|X+|-+)$/.test(unit)) throw Error('Invalid unit')
    site.unit_identifier = unit || null
    if (address && JSON.stringify(site) !== JSON.stringify(address)) throw Error('Conflicting historical address')
    address = site
  }
  if (!current) throw Error('No published roll')
  const owners = years.get(Number(current.pYear))
  if (owners.some(x => !(Number(x.ownerPct) > 0)) ||
      Math.abs(owners.reduce((sum,x) => sum + Number(x.ownerPct), 0) - 100) > 0.0001)
    throw Error('Incomplete current ownership')
  return { current, address, owners }
}

function transfers({ results }, id, current) {
  if (!Array.isArray(results) || !results.length) throw Error('Missing Ellis deed history')
  const days = new Map()
  const seen = new Set()
  for (const row of results) {
    const key = String(row.deedID)
    if (!/^[1-9]\d*$/.test(key) || seen.has(key) || (row.pid != null && String(row.pid) !== id))
      throw Error('Invalid, duplicate or conflicting deed')
    seen.add(key)
    if (!row.deedDt || clean(row.deedDescription) === 'DO NOT USE') continue
    const day = /^(\d{4}-\d\d-\d\d)(?: 00:00:00)?$/.exec(row.deedDt)?.[1]
    if (!day || day <= '1900-01-01' || !Number.isFinite(Date.parse(day)) ||
        Date.parse(day) > Date.now() || new Date(day).toISOString().slice(0,10) !== day)
      throw Error('Invalid Ellis deed date')
    const description = clean(row.deedDescription)
    // Historical conversions are labeled Other. Require a named grantee
    // and either a grantor or a nonzero book reference before treating these as transfers.
    if (!/^(?:DEED|WARRANTY DEED|SPECIAL WARRANTY DEED|QUITCLAIM DEED|GIFT DEED)$/.test(description) &&
        !(description === 'OTHER' && clean(row.buyer) && (clean(row.seller) || (/[1-9]/.test(row.volume) && /[1-9]/.test(row.page))))) continue
    if (!days.has(day)) days.set(day, [])
    days.get(day).push(row)
  }
  const dates = [...days.keys()].sort().reverse()
  if (!dates.length || !current.deedDt || current.deedDt.split(' ')[0] !== dates[0])
    throw Error('Latest Ellis deed conflicts with roll or is missing')
  return { days, dates }
}

const cad = 'https://prod-container.trueprodigyapi.com'
async function acquireParcel({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^[1-9]\d*$/.test(input.parcel_id)
  )
    throw Error('Expected only a string parcel_id')
  const id = input.parcel_id
  // The public portal initializes its anonymous session from the appraisal district name.
  // Keep it in memory for this fetch only. No session response or auth header is captured.
  const session = await tools.http.request({
    method: 'POST',
    url: cad + '/trueprodigy/cadpublic/auth/token',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ office: 'Ellis' }),
  })
  if (session.status !== 201) throw Error('ECAD portal HTTP ' + session.status)
  const authorization = session.json().user?.token
  if (!authorization) throw Error('Missing ECAD public session')
  const result = await tools.http.request({
    method: 'POST',
    url: cad + '/public/property/search',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ pid: { operator: '=', value: id } }),
  })
  if (result.status !== 200) throw Error('ECAD search HTTP ' + result.status)
  const { current } = rollOf(result.json(), id)
  const deeds = await tools.http.request({
    url: cad + '/public/property/' + id + '/deeds',
    headers: { authorization },
  })
  if (deeds.status !== 200) throw Error('ECAD deed history unavailable')
  transfers(deeds.json(), id, current)
  await tools.capture.save('roll', result)
  await tools.capture.save('deeds', deeds)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
