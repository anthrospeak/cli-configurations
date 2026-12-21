function ensure(condition, message) {
  if (!condition) throw Error(message)
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parts(id) {
  ensure(
    typeof id === 'string' &&
      /^18(?:0[1-9]|1\d|2[01])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Somerset County PAMS PIN',
  )
  const [district, block, lot, qual = ''] = id.split('_')
  return { district, block, lot, qual }
}
function site(line, municipality) {
  let text = clean(line).toUpperCase().replace(/\./g, '')
  const unit = text.match(
    /,?\s+(?:#\s*|(?:APT|APARTMENT|UNIT|SUITE|STE)\s+#?)([A-Z0-9-]+)$/,
  )
  if (unit) text = text.slice(0, unit.index)
  const match = text.match(/^([1-9]\d*[A-Z]?(?:-[1-9]\d*[A-Z]?)?)\s+(.+)$/)
  ensure(
    match &&
      !/\b(?:UNKNOWN|UNK|TBD|NOT AVAILABLE|NOT PROVIDED|NOT KNOWN|UNLISTED|NO LOCATION|NOT ON FILE|NOT LISTED|UNSPECIFIED|UNIDENTIFIED|TEMPORARY|TEST|N A|NA|WITHHELD|NO SITUS|NO HOUSE NUMBER|NO PROPERTY LOCATION|NOT APPLICABLE|NOT DISCLOSED|NO STREET|NO NAME|UNDEVELOPED|TBA|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|ADDRESS PENDING|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|APARTMENT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
        text,
      ),
    'Missing or ambiguous property location',
  )
  const tokens = match[2].split(' ')
  const dirs = {
    NORTH: 'N',
    SOUTH: 'S',
    WEST: 'W',
    EAST: 'E',
    N: 'N',
    S: 'S',
    E: 'E',
    W: 'W',
    NW: 'NW',
    NE: 'NE',
    SE: 'SE',
    SW: 'SW',
  }
  const suffix = {
    ST: 'St',
    STREET: 'St',
    RD: 'Rd',
    ROAD: 'Rd',
    AVE: 'Ave',
    AV: 'Ave',
    AVENUE: 'Ave',
    LA: 'Ln',
    LN: 'Ln',
    LANE: 'Ln',
    DR: 'Dr',
    DRIVE: 'Dr',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    PL: 'Pl',
    PLACE: 'Pl',
    MEWS: 'Mews',
    TER: 'Ter',
    TERRACE: 'Ter',
    CT: 'Ct',
    COURT: 'Ct',
    WAY: 'Way',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
    PKWY: 'Pkwy',
    PLAZA: 'Plz',
    PLZ: 'Plz',
    TRL: 'Trl',
    OVAL: 'Oval',
  }
  const post =
    tokens.length > 2 && dirs[tokens.at(-1)] ? dirs[tokens.pop()] : null
  const end =
    tokens.length > 1 && suffix[tokens.at(-1)] ? suffix[tokens.pop()] : null
  const pre = tokens.length > 1 && dirs[tokens[0]] ? dirs[tokens.shift()] : null
  const name = tokens.join(' ')
  ensure(
    /^[A-Z0-9' -]+$/.test(name) &&
      (/[A-Z]/.test(name) || (end && /^[1-9]\d*$/.test(name))) &&
      !/^(?:E|W|N|S|NE|NW|SE|SW|NORTH|SOUTH|EAST|WEST)$/.test(name) &&
      !Object.hasOwn(suffix, name) &&
      !/\b(?:ST|AVE|RD|BLVD|DR|CT|LN|WAY)\s+\d/.test(name) &&
      !/^(?:UNKNOWN|NULL|TBD|NA|NONE|UNK|REDACTED|UNASSIGNED|TBA|MISSING|UNDEFINED|0+|-+)$/.test(
        unit?.[1] || '',
      ),
    'Invalid property address',
  )
  ensure(
    /^[A-Z][A-Z .'-]+$/.test(municipality) &&
      !/^(UNKNOWN|NONE|NULL|TBD|NA)$/.test(municipality),
    'Invalid district',
  )
  return {
    country_code: 'US',
    state_code: 'NJ',
    county_name: 'Somerset',
    municipality_name: municipality,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: match[1],
    street_name: name,
    street_suffix_type: end,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}

// Civil Solutions myiDV, Somerset County parcel layer. No owner, account or mailing fields.
const url =
  'https://ags.civilsolutions.biz/server/rest/services/myiDV/SomersetCo/MapServer/3/query'
const fields =
  'MUN,BLOCK,LOT,QUAL,PAMS_PIN,PAMSPIN,HNUM,HADD,X_UID,UNIQUEID,LEADLOT,Block_1,Lot_1,Qualifier,PropertyClass,ParcelAddress,BldgDesc,LandDesc,Acreage,AddLots,New_AddLots,New_RecordLeadLot,Addlots2,Zoning,DeedBkNum,DeedBkPg,SalesCode,SalesDate,SalesPrice,SR1ACode,NumDwell,NumCDwell,YearConst,BuildingSqft,BLOCKTRIM,LOTTRIM,QUALTRIM,Error,Duplicate,SoldPrice,DateSale,LastUpdate,StreetView,OTHER1'
const query = (id) => ({
  method: 'GET',
  url,
  multiValueQueryString: {
    where: ["PAMS_PIN='" + id + "'"],
    outFields: [fields],
    returnGeometry: ['false'],
    f: ['json'],
  },
})
function parcel(data, id) {
  const { district, block, lot, qual } = parts(id)
  ensure(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected a single Somerset parcel',
  )
  const a = data.features[0].attributes
  const towns = {
    1801: 'BEDMINSTER TOWNSHIP',
    1802: 'BERNARDS TOWNSHIP',
    1803: 'BERNARDSVILLE BOROUGH',
    1804: 'BOUND BROOK BOROUGH',
    1805: 'BRANCHBURG TOWNSHIP',
    1806: 'BRIDGEWATER TOWNSHIP',
    1807: 'FAR HILLS BOROUGH',
    1808: 'FRANKLIN TOWNSHIP',
    1809: 'GREEN BROOK TOWNSHIP',
    1810: 'HILLSBOROUGH TOWNSHIP',
    1811: 'MANVILLE BOROUGH',
    1812: 'MILLSTONE BOROUGH',
    1813: 'MONTGOMERY TOWNSHIP',
    1814: 'NORTH PLAINFIELD BOROUGH',
    1815: 'PEAPACK-GLADSTONE BOROUGH',
    1816: 'RARITAN BOROUGH',
    1817: 'ROCKY HILL BOROUGH',
    1818: 'SOMERVILLE BOROUGH',
    1819: 'SOUTH BOUND BROOK BOROUGH',
    1820: 'WARREN TOWNSHIP',
    1821: 'WATCHUNG BOROUGH',
  }
  function pair(key, raw) {
    const m = /^(\d{1,5})(?:\.(\d{1,4}))?$/.exec(key)
    ensure(m && typeof raw === 'string', 'Unsupported block or lot')
    const main = m[1].padStart(5, '0')
    ensure(
      clean(raw) === clean(main + (m[2] ? ' ' + m[2] : '')),
      'Assessment parcel component conflict',
    )
    return main + (m[2] || '').padStart(4, '0')
  }
  ensure(
    a.PAMS_PIN === id &&
      a.PAMSPIN === id &&
      a.Error === 'No' &&
      a.X_UID === a.LEADLOT &&
      a.BLOCKTRIM === block &&
      a.LOTTRIM === lot &&
      Object.hasOwn(a, 'QUALTRIM') &&
      clean(a.QUALTRIM) === qual &&
      a.BLOCK === block &&
      a.LOT === lot &&
      Object.hasOwn(a, 'QUAL') &&
      Object.hasOwn(a, 'Qualifier') &&
      clean(a.QUAL) === qual &&
      clean(a.Qualifier) === qual &&
      a.LEADLOT === id.replace(/_/g, '-') &&
      a.UNIQUEID ===
        [
          district,
          pair(block, a.Block_1),
          pair(lot, a.Lot_1),
          qual || '00000',
        ].join('-'),
    'Conflicting parcel keys',
  )
  ensure(
    typeof a.MUN === 'string' &&
      clean(a.MUN).toUpperCase() === towns[district] &&
      typeof a.ParcelAddress === 'string' &&
      typeof a.HNUM === 'string' &&
      typeof a.HADD === 'string' &&
      clean(a.HNUM) &&
      clean(a.HADD) &&
      clean(a.ParcelAddress) === clean(a.HNUM + ' ' + a.HADD),
    'Conflicting or incomplete property address',
  )
  const address = site(a.ParcelAddress, clean(a.MUN).toUpperCase())
  ensure(
    address.street_number === clean(a.HNUM) &&
      ((clean(a.LandDesc) !== 'CONDO' && !/^C/.test(qual)) ||
        address.unit_identifier),
    'Unverified street number or unit',
  )
  // Only parse the layer's own place address. Do not open the map or deed URL.
  if (clean(a.StreetView)) {
    const target = decodeURIComponent(a.StreetView.replace(/\+/g, ' ')).match(
      /^https:\/\/www\.google\.com\/maps\/place\/([^,]+),\s*([A-Za-z .'-]+),\s*NJ (0[78]\d{3})$/,
    )
    ensure(
      target &&
        clean(target[1]).toUpperCase() === clean(a.ParcelAddress).toUpperCase(),
      'Conflicting place address',
    )
    const city = clean(target[2]).toUpperCase()
    ensure(
      /^[A-Z][A-Z .'-]+$/.test(city) &&
        !/^(NA|N A|UNKNOWN|NONE|TBD|NULL|REDACTED|UNAVAILABLE|UNASSIGNED|NO CITY|MISSING|NOT AVAILABLE|WITHHELD|UNDEFINED|UNK)$/.test(
          city,
        ),
      'Invalid map city',
    )
    address.city_name = city
    address.postal_code = target[3]
  }
  return { a, address }
}
function transfer(a) {
  if (
    a.DateSale == null &&
    /^0*$/.test(clean(a.SalesDate)) &&
    !Number(a.SalesPrice) &&
    !a.SoldPrice &&
    !clean(a.DeedBkNum) &&
    !clean(a.DeedBkPg)
  )
    return null
  ensure(
    [a.DeedBkNum, a.DeedBkPg].every(
      (v) => typeof v === 'string' && /^[A-Z0-9]+$/.test(v) && !/^0+$/.test(v),
    ),
    'Incomplete deed',
  )
  ensure(
    Number.isSafeInteger(a.DateSale) &&
      a.DateSale % 86400000 === 0 &&
      Number.isSafeInteger(a.LastUpdate) &&
      a.DateSale <= a.LastUpdate,
    'Invalid deed date',
  )
  const date = new Date(a.DateSale).toISOString().slice(0, 10)
  ensure(
    date > '1900-01-01' &&
      date !== '1970-01-01' &&
      a.SalesDate === date.slice(5, 7) + date.slice(8) + date.slice(2, 4),
    'Conflicting deed dates',
  )
  if (clean(a.OTHER1)) {
    const link = a.OTHER1.match(
      /^https:\/\/liveacclaim\.co\.somerset\.nj\.us\/AcclaimWeb\/Details\/GetDocumentbyBookPage\/DEED\/(\d+)\/(\d+)$/,
    )
    ensure(
      link && link[1] === a.DeedBkNum && link[2] === a.DeedBkPg,
      'Conflicting deed reference',
    )
  }
  const sale = { ownership_transfer_date: date }
  if (a.SalesPrice == null && a.SoldPrice == null) return sale
  ensure(
    typeof a.SalesPrice === 'string' &&
      /^\d+$/.test(a.SalesPrice) &&
      Number.isSafeInteger(a.SoldPrice) &&
      Number(a.SalesPrice) === a.SoldPrice,
    'Conflicting sale amounts',
  )
  // NJ SR1A 07 denotes improvement after assessment, not a combined sale.
  if (
    a.SoldPrice > 1 &&
    a.Duplicate === 'No' &&
    Object.hasOwn(a, 'SalesCode') &&
    ['AddLots', 'Addlots2', 'New_AddLots', 'New_RecordLeadLot'].every(
      (k) => Object.hasOwn(a, k) && !clean(a[k]),
    ) &&
    Object.hasOwn(a, 'SR1ACode') &&
    ['', '00', '07', '10'].includes(clean(a.SR1ACode)) &&
    ['', 'A', 'F', 'Q'].includes(clean(a.SalesCode))
  )
    sale.purchase_price_amount = a.SoldPrice
  return sale
}
// The same recorded reference can be stored with or without leading zeros.
// Count features only, never pull another parcel's facts. Preserve the original strings for output.
function coverage(a) {
  const variants = (value) => {
    const plain = /^\d+$/.test(value) ? value.replace(/^0+/, '') : value
    const forms = [plain]
    if (/^\d+$/.test(plain)) {
      for (let n = plain.length + 1; n <= 5; n++)
        forms.push(plain.padStart(n, '0'))
    }
    return '(' + forms.map((v) => "'" + v + "'").join(',') + ')'
  }
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [
        'DeedBkNum IN ' +
          variants(a.DeedBkNum) +
          ' AND DeedBkPg IN ' +
          variants(a.DeedBkPg),
      ],
      returnCountOnly: ['true'],
      f: ['json'],
    },
  }
}
function checkCoverage(result, sale) {
  ensure(
    !result.error &&
      !result.exceededTransferLimit &&
      Number.isSafeInteger(result.count) &&
      result.count > 0,
    'Invalid deed coverage',
  )
  if (result.count !== 1) delete sale.purchase_price_amount
}
async function acquireParcel({ input, params, tools }) {
  ensure(
    input &&
      !Array.isArray(input) &&
      Object.keys(input).length === 1 &&
      Object.hasOwn(input, 'parcel_id') &&
      !Object.keys(params || {}).length,
    'Only parcel_id is accepted',
  )
  const id = input.parcel_id
  parts(id)
  async function get(name, request) {
    const r = await tools.http.request(request)
    ensure(r.status === 200, name + ' HTTP ' + r.status)
    await tools.capture.save(name, r)
    return r
  }

  const { a } = parcel((await get('parcel', query(id))).json(), id)
  const sale = transfer(a)

  if (sale?.purchase_price_amount)
    checkCoverage((await get('coverage', coverage(a))).json(), sale)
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
