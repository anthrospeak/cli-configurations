const clean = value => (value ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const invalid = /\b(?:UNKNOWN|N\/A|T B D|NOT AVAILABLE|NOT PROVIDED|NO SITUS|UNNAMED|UNASSIGNED|UNDETERMINED|INVALID|NA|N A|NOT ASSIGNED|NO ADDRESS|NO NAME|NO STREET|UNAVAILABLE|REDACTED|VACANT|TBD|PENDING|NONE|NULL|UNK|VARIOUS|MULTIPLE|TEST|MISSING|UNADDRESSED)\b|^X+$/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const suffixes = 'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(' ')
function suffixOf(type) {
  return suffixes.find(t => t.toUpperCase() === type) ||
    ({STREET:'St', ROAD:'Rd', AVENUE:'Ave', BOULEVARD:'Blvd', DRIVE:'Dr', LANE:'Ln',
      COURT:'Ct', PLACE:'Pl', HIGHWAY:'Hwy', PARKWAY:'Pkwy', CIRCLE:'Cir', TRAIL:'Trl'})[type]
}
function address(number, pre, name, type, post, unit, city, zip) {
  const suffix = suffixOf(type)
  const route = /^(?:(?:US|STATE|ID) )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)
  if (!/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^9{5,}/.test(number) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:UNIT|SUITE|STE|APT|APARTMENT|BLDG|LOT|TRLR|BOX|AND|N|E|S|W|NW|NE|SE|SW)\b/.test(name) ||
      [name, unit, city].some(x => invalid.test(x.replaceAll('.', ''))) ||
      (pre && !direction.test(pre)) || (post && !direction.test(post)) ||
      (type && !suffix) || (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(?:0+|APT|UNIT|SUITE|STE|BLDG)$/.test(unit))) ||
      !/^[A-Z][A-Z '-]+$/.test(city) || !/^83[67]\d\d(?:-\d{4})?$/.test(zip))
    throw Error('Invalid or ambiguous Ada County situs')
  return {
    street_number: number, street_pre_directional_text: pre || null, street_name: name,
    street_suffix_type: suffix || null, street_post_directional_text: post || null,
    route_number: route?.[1] || null, unit_identifier: unit || null,
    city_name: city, state_code: 'ID', county_name: 'Ada', country_code: 'US',
    postal_code: zip.slice(0, 5), plus_four_postal_code: zip.slice(6) === '0000' ? null : zip.slice(6) || null,
  }
}

// City of Boise PDS High Impact Building Permits. IssuedDate is an ArcGIS DateOnly field.
const endpoint = 'https://services1.arcgis.com/WHM6qC35aMtyAAlN/arcgis/rest/services/PDS_BuildingPermits_HighImpact/FeatureServer/0/query'
function day(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value)
    throw Error('Invalid permit date')
  return value
}
function query({OBJECTID, GlobalID, RecordID, IssuedDate}) {
  if (!Number.isSafeInteger(OBJECTID) || OBJECTID <= 0 ||
      typeof GlobalID !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(GlobalID) ||
      typeof RecordID !== 'string' || !/^BLD\d{2}-\d{5}$/.test(RecordID))
    throw Error('Invalid Boise permit key')
  return {where:["OBJECTID=" + OBJECTID + " AND GlobalID='" + GlobalID + "' AND RecordID='" + RecordID +
    "' AND IssuedDate=DATE '" + day(IssuedDate) + "'"], outFields:['*'], returnGeometry:['false'], f:['json']}
}
function records(data) {
  if (data.error || !Array.isArray(data.features) || data.objectIdFieldName !== 'OBJECTID' ||
      data.globalIdFieldName !== 'GlobalID') throw Error('Unexpected Boise response')
  return data.features.map(feature => feature.attributes)
}
function permit(data) {
  const rows = records(data)
  if (data.exceededTransferLimit || rows.length !== 1) throw Error('Expected one Boise permit')
  const a = rows[0]
  query(a)
  if (a.IssuedDate > new Date().toISOString().slice(0,10) ||
      (a.ReceiveDate != null && day(a.ReceiveDate) > a.IssuedDate) ||
      (a.FinaledDate != null && day(a.FinaledDate) < a.IssuedDate) ||
      (a.ReceivedYear != null && a.ReceiveDate && String(a.ReceivedYear) !== a.ReceiveDate.slice(0,4)))
    throw Error('Inconsistent permit dates')
  if (a.ParcelNumber && (typeof a.ParcelNumber !== 'string' || !/^[A-Z](?!0{10}$)\d{10}$/.test(a.ParcelNumber)))
    throw Error('Ambiguous permit parcel')
  if (!['Issued','Issued Revision Pending','Finaled'].includes(a.PermitStatus))
    throw Error('Unconfirmed issuance status')
  // The geocoder may point to a different street or city. Only accept a complete,
  // exact point match to the permit situs, including any unit, before using its ZIP.
  const line = clean(a.PropertyAddress), city = clean(a.City)
  const geo = /^(.+), BOISE, ID, (837\d{2}(?:-\d{4})?)$/.exec(clean(a.Match_addr))
  if (city !== 'BOISE' || !['IDAHO','ID'].includes(clean(a.State)) || !geo || geo[1] !== line ||
      a.Score !== 100 || a.Status !== 'M' || !['PointAddress','Subaddress'].includes(a.Addr_type))
    throw Error('Missing or conflicting Boise property location')
  const parsed = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?(.+?) ([A-Z]+)(?: ([NS][EW]?|[EW]))?(?:,? (?:#\s*|(?:UNIT|SUITE|STE|APT|BLDG) ?#? ?)([A-Z0-9-]+))?$/.exec(line)
  if (!parsed || !suffixOf(parsed[4]) || (a.Addr_type === 'Subaddress' && !parsed[6]))
    throw Error('Ambiguous permit street or unit')
  const [,number,pre,street,type,post,unit] = parsed
  const site = address(number,pre,street,type,post,unit || '',city,geo[2])
  for (const value of [a.RecordName,a.Description]) {
    const text = clean(value).replaceAll('.','')
    for (const match of text.matchAll(/\b(?:SUITE|STE|APT|UNIT) #?([A-Z]?\d+[A-Z-]*|[A-Z])\b/g))
      if (match[1] !== unit) throw Error('Conflicting permit unit evidence')
    for (const match of text.matchAll(/\b(\d+ [NSEW] [A-Z0-9 '-]+?) (STREET|ST|AVENUE|AVE|RD|ROAD|DRIVE|DR|LN|LANE|WAY|PL|BLVD|CT)\b/g))
      if (match[1] !== [number,pre,street].filter(Boolean).join(' ') || suffixOf(match[2]) !== suffixOf(type))
        throw Error('Conflicting permit street evidence')
  }
  return {a,site}
}

export async function list({from, to, tools, params, ...extra}) {
  if (Object.keys(extra).length || day(from) > day(to) || Object.keys(params || {}).length) throw Error('Use inclusive issue dates only')
  const rows = [], seen = new Set()
  let last = 0
  for (;;) {
    const where = "IssuedDate >= DATE '" + from + "' AND IssuedDate <= DATE '" + to + "' AND OBJECTID>" + last
    const response = await tools.http.request({method:'GET',url:endpoint,multiValueQueryString:{
      where:[where], outFields:['OBJECTID,GlobalID,RecordID,IssuedDate'], returnGeometry:['false'],
      orderByFields:['OBJECTID ASC'], resultRecordCount:['1000'], f:['json'],
    }})
    if (response.status !== 200) throw Error('Boise list HTTP ' + response.status)
    const data = response.json(), page = records(data)
    if (!page.length && data.exceededTransferLimit) throw Error('Truncated permit page')
    for (const row of page) {
      query(row)
      if (row.OBJECTID <= last || row.IssuedDate < from || row.IssuedDate > to || seen.has(row.GlobalID))
        throw Error('Duplicate, unordered or out-of-range permit')
      seen.add(row.GlobalID)
      rows.push(row)
      last = row.OBJECTID
    }
    if (!data.exceededTransferLimit) return rows
  }
}

export async function fetch({input,params,tools}) {
  if (Object.keys(params || {}).length || Object.keys(input || {}).sort().join() !== 'GlobalID,IssuedDate,OBJECTID,RecordID')
    throw Error('Supply an unchanged Boise date-list row')
  const response = await tools.http.request({url:endpoint,method:'GET',multiValueQueryString:query(input)})
  if (response.status !== 200) throw Error('Boise permit HTTP ' + response.status)
  const {a} = permit(response.json())
  if (Object.keys(input).some(k => a[k] !== input[k])) throw Error('Permit key differs from list')
  await tools.capture.save('permit',response)
}
