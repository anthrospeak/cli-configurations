// OCR parser adapted from the public cli-configurations Pima mortgage workflow at 406be7e.
var MONTHS = [
  'JANUARY',
  'FEBRUARY',
  'MARCH',
  'APRIL',
  'MAY',
  'JUNE',
  'JULY',
  'AUGUST',
  'SEPTEMBER',
  'OCTOBER',
  'NOVEMBER',
  'DECEMBER',
]
function luhn(digits) {
  let total = 0
  ;[...digits].reverse().forEach((c, k) => {
    let d = Number(c)
    if (k % 2) {
      d *= 2
      if (d > 9) d -= 9
    }
    total += d
  })
  return total % 10 === 0
}
function parseDate(s) {
  const m = /^([A-Za-z]{3,10})\.?\s*(\d{1,2})\s*[,.]?\s*(\d{4})/.exec(s.trim())
  if (!m) return null
  const word = m[1].toUpperCase()
  const month = MONTHS.findIndex((m) => word === m || word === m.slice(0, 3))
  const [day, year] = [Number(m[2]), Number(m[3])]
  if (month < 0 || day < 1 || day > 31 || year < 1900 || year > 2100) return null
  const date = new Date(Date.UTC(year, month, day))
  return date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null
}
function creditFacility(text) {
  return /\b(?:HELOC|line of credit|credit (?:line|limit)|revolving (?:credit|line)|open end (?:line|credit)|maximum (?:principal|credit|indebtedness)|reverse mortgage)\b/i.test(
    text.replace(/[\s‐‑–—-]+/g, ' '),
  )
}

var CHECKED = /^[[(|]?[xX×☒☑✓✔Ⓧ*][\])|IlJ1]?$/
function riderMark(window, name) {
  const words = name
    .replace(/\./g, String.raw`\.?`)
    .split(' ')
    .join(String.raw`\s*`)
  const m = new RegExp(String.raw`(\[\s*[^\]\s]?\s*\]|\S{0,4})\s*` + words, 'i').exec(window)
  if (!m) return null
  const mark = m[1]
  if (CHECKED.test(mark)) return true
  if (/^(?:☐|□|\[\s*\])$/.test(mark)) return false
  if (mark === '' || /^(?:ider|der|er|r|s)$/i.test(mark)) return 'absent'
  return null
}
function riderTicked(flat, name) {
  const list2 =
    /"?Riders"?\s*means/i.exec(flat) ??
    /following Riders are to be|check box(?:es)? as applicable/i.exec(flat)
  if (!list2) return null
  const window = flat.slice(list2.index, list2.index + 900)
  const mark = riderMark(window, name)
  return mark === 'absent' ? null : mark
}
var SMALL = {
  ZERO: 0,
  ONE: 1,
  TWO: 2,
  THREE: 3,
  FOUR: 4,
  FIVE: 5,
  SIX: 6,
  SEVEN: 7,
  EIGHT: 8,
  NINE: 9,
  TEN: 10,
  ELEVEN: 11,
  TWELVE: 12,
  THIRTEEN: 13,
  FOURTEEN: 14,
  FIFTEEN: 15,
  SIXTEEN: 16,
  SEVENTEEN: 17,
  EIGHTEEN: 18,
  NINETEEN: 19,
  TWENTY: 20,
  THIRTY: 30,
  FORTY: 40,
  FIFTY: 50,
  SIXTY: 60,
  SEVENTY: 70,
  EIGHTY: 80,
  NINETY: 90,
}
var SCALE = {
  THOUSAND: 1e3,
  MILLION: 1e6,
  BILLION: 1e9,
}
var WORDS = [...Object.keys(SMALL), 'HUNDRED', ...Object.keys(SCALE)]
function numberWord(token) {
  const t = token.toUpperCase().replace(/[^A-Z]/g, '')
  if (t.length < 3) return t === 'AND' ? 'AND' : null
  if (t === 'AND') return 'AND'
  if (WORDS.includes(t)) return t
  return null
}
function amountInWords(text) {
  const flat = text.replace(/\s+/g, ' ')
  for (const m of flat.matchAll(/Dollars/gi)) {
    if (/^\s*AND\s+(?:\d{2}|NO)\s+CENTS/i.test(flat.slice(m.index + 7, m.index + 30))) continue
    const before = flat.slice(Math.max(0, m.index - 260), m.index)
    const cents =
      /(\d{2}|NO)\s*\/\s*100(?:THS)?[\s*.-]*$/i.exec(before) ??
      /DOLLARS\s+AND\s+(\d{2}|NO)\s+CENTS[\s*.-]*$/i.exec(before)
    const head = cents ? before.slice(0, cents.index) : before
    const tokens = head
      .replace(/[*_.,]/g, ' ')
      .replace(/&/g, ' AND ')
      .split(/[\s-]+/)
      .filter(Boolean)
    const run = []
    for (let i = tokens.length - 1; i >= 0; i--) {
      const w = numberWord(tokens[i])
      if (!w) break
      run.unshift(w)
    }
    while (run[0] === 'AND') run.shift()
    if (!run.some((w) => w !== 'AND')) continue
    let total = 0
    let current = 0
    for (const w of run) {
      if (w === 'AND') continue
      if (w in SMALL) current += SMALL[w]
      else if (w === 'HUNDRED') current = (current || 1) * 100
      else {
        total += (current || 1) * SCALE[w]
        current = 0
      }
    }
    const value = total + current + (cents && /\d/.test(cents[1]) ? Number(cents[1]) / 100 : 0)
    if (value >= 1e3) return value
  }
  return null
}
var STATES = {
  ALABAMA: 'AL',
  ALASKA: 'AK',
  ARIZONA: 'AZ',
  ARKANSAS: 'AR',
  CALIFORNIA: 'CA',
  COLORADO: 'CO',
  CONNECTICUT: 'CT',
  DELAWARE: 'DE',
  'DISTRICT OF COLUMBIA': 'DC',
  FLORIDA: 'FL',
  GEORGIA: 'GA',
  HAWAII: 'HI',
  IDAHO: 'ID',
  ILLINOIS: 'IL',
  INDIANA: 'IN',
  IOWA: 'IA',
  KANSAS: 'KS',
  KENTUCKY: 'KY',
  LOUISIANA: 'LA',
  MAINE: 'ME',
  MARYLAND: 'MD',
  MASSACHUSETTS: 'MA',
  MICHIGAN: 'MI',
  MINNESOTA: 'MN',
  MISSISSIPPI: 'MS',
  MISSOURI: 'MO',
  MONTANA: 'MT',
  NEBRASKA: 'NE',
  NEVADA: 'NV',
  'NEW HAMPSHIRE': 'NH',
  'NEW JERSEY': 'NJ',
  'NEW MEXICO': 'NM',
  'NEW YORK': 'NY',
  'NORTH CAROLINA': 'NC',
  'NORTH DAKOTA': 'ND',
  OHIO: 'OH',
  OKLAHOMA: 'OK',
  OREGON: 'OR',
  PENNSYLVANIA: 'PA',
  'RHODE ISLAND': 'RI',
  'SOUTH CAROLINA': 'SC',
  'SOUTH DAKOTA': 'SD',
  TENNESSEE: 'TN',
  TEXAS: 'TX',
  UTAH: 'UT',
  VERMONT: 'VT',
  VIRGINIA: 'VA',
  WASHINGTON: 'WA',
  'WEST VIRGINIA': 'WV',
  WISCONSIN: 'WI',
  WYOMING: 'WY',
}
var CODES = new Set(Object.values(STATES))
var DIRECTIONS = {
  N: 'N',
  S: 'S',
  E: 'E',
  W: 'W',
  NE: 'NE',
  NW: 'NW',
  SE: 'SE',
  SW: 'SW',
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
}
var SUFFIX_CODES = new Set(
  'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(
    ' ',
  ),
)
var SUFFIX_WORDS = {
  ALLEY: 'Aly',
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  BEND: 'Bnd',
  BLUFF: 'Blf',
  BOULEVARD: 'Blvd',
  BRANCH: 'Br',
  BRIDGE: 'Brg',
  BROOK: 'Brk',
  BYPASS: 'Byp',
  CANYON: 'Cyn',
  CAUSEWAY: 'Cswy',
  CENTER: 'Ctr',
  CIRCLE: 'Cir',
  CLIFF: 'Clf',
  CLUB: 'Clb',
  COMMON: 'Cmn',
  CORNER: 'Cor',
  COURSE: 'Crse',
  COURT: 'Ct',
  COURTS: 'Cts',
  COVE: 'Cv',
  CREEK: 'Crk',
  CRESCENT: 'Cres',
  CREST: 'Crst',
  CROSSING: 'Xing',
  CROSSROAD: 'Xrd',
  CURVE: 'Curv',
  DALE: 'Dl',
  DRIVE: 'Dr',
  ESTATE: 'Est',
  ESTATES: 'Ests',
  EXPRESSWAY: 'Expy',
  EXTENSION: 'Ext',
  FALLS: 'Fls',
  FERRY: 'Fry',
  FIELD: 'Fld',
  FIELDS: 'Flds',
  FLAT: 'Flt',
  FLATS: 'Flts',
  FOREST: 'Frst',
  FORGE: 'Frg',
  FORK: 'Frk',
  FORT: 'Ft',
  FREEWAY: 'Fwy',
  GARDEN: 'Gdn',
  GARDENS: 'Gdns',
  GATEWAY: 'Gtwy',
  GLEN: 'Gln',
  GREEN: 'Grn',
  GROVE: 'Grv',
  HARBOR: 'Hbr',
  HAVEN: 'Hvn',
  HEIGHTS: 'Hts',
  HIGHWAY: 'Hwy',
  HILL: 'Hl',
  HILLS: 'Hls',
  HOLLOW: 'Holw',
  INLET: 'Inlt',
  ISLAND: 'Is',
  JUNCTION: 'Jct',
  KEY: 'Ky',
  KNOLL: 'Knl',
  LAKE: 'Lk',
  LAKES: 'Lks',
  LANDING: 'Lndg',
  LANE: 'Ln',
  LODGE: 'Ldg',
  MANOR: 'Mnr',
  MEADOW: 'Mdw',
  MEADOWS: 'Mdws',
  MILL: 'Ml',
  MOUNT: 'Mt',
  MOUNTAIN: 'Mtn',
  ORCHARD: 'Orch',
  PARKWAY: 'Pkwy',
  PASSAGE: 'Psge',
  PINES: 'Pnes',
  PLACE: 'Pl',
  PLAIN: 'Pln',
  PLAINS: 'Plns',
  PLAZA: 'Plz',
  POINT: 'Pt',
  POINTE: 'Pt',
  PORT: 'Prt',
  PRAIRIE: 'Pr',
  RANCH: 'Rnch',
  RAPIDS: 'Rpds',
  REST: 'Rst',
  RIDGE: 'Rdg',
  RIVER: 'Riv',
  ROAD: 'Rd',
  ROUTE: 'Rte',
  SHOAL: 'Shl',
  SHORE: 'Shr',
  SHORES: 'Shrs',
  SKYWAY: 'Skwy',
  SPRING: 'Spg',
  SPRINGS: 'Spgs',
  SQUARE: 'Sq',
  STATION: 'Sta',
  STREAM: 'Strm',
  STREET: 'St',
  SUMMIT: 'Smt',
  TERRACE: 'Ter',
  TRACE: 'Trce',
  TRAIL: 'Trl',
  TRAILER: 'Trlr',
  TUNNEL: 'Tunl',
  TURNPIKE: 'Tpke',
  VALLEY: 'Vly',
  VIEW: 'Vw',
  VILLAGE: 'Vlg',
  VILLE: 'Vl',
  VISTA: 'Vis',
  WY: 'Way',
}
var suffixOf = (word) => {
  const w = word.replace(/\.$/, '').toUpperCase()
  const code = w.charAt(0) + w.slice(1).toLowerCase()
  return SUFFIX_WORDS[w] ?? (SUFFIX_CODES.has(code) ? code : null)
}
var UNIT = /^(?:APT|APARTMENT|UNIT|STE|SUITE|#|LOT|BLDG|NO)\.?$/i
function toAddress(printed, place) {
  const tokens = (printed ?? '')
    .replace(/•/g, ' ')
    .replace(/#(?=\w)/g, '# ')
    .toUpperCase()
    .replace(/,/g, ' , ')
    .split(/\s+/)
    .filter(Boolean)
  let postal = null
  let plus = null
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(tokens.at(-1) ?? '')
  if (zip) {
    tokens.pop()
    postal = zip[1]
    plus = zip[2] ?? null
  }
  while (tokens.at(-1) === ',') tokens.pop()
  let state = null
  for (const n of [3, 2, 1]) {
    const words = tokens.slice(-n).join(' ').replace(/\./g, '')
    const code = STATES[words] ?? (n === 1 && CODES.has(words) ? words : null)
    if (tokens.length > n && code) {
      state = code
      tokens.splice(-n)
      break
    }
  }
  while (tokens.at(-1) === ',') tokens.pop()
  const comma = tokens.lastIndexOf(',')
  let street = comma > 0 ? tokens.slice(0, comma) : tokens
  let city = comma > 0 ? tokens.slice(comma + 1) : []
  if (comma < 0) {
    const at = street.findLastIndex((t, i) => i > 1 && suffixOf(t))
    const after = at > 0 && (DIRECTIONS[street[at + 1]] ? at + 2 : at + 1)
    const end = after && UNIT.test(street[after] ?? '') && street[after + 1] ? after + 2 : after
    if (end) {
      city = street.slice(end)
      street = street.slice(0, end)
    }
  }
  street = street.filter((t) => t !== ',')
  const number = /^\d+[A-Z]?(?:-\d+)?$/.test(street[0] ?? '') ? street.shift() : null
  let unit = null
  const marker = street.findIndex((t, i) => i > 0 && UNIT.test(t))
  if (marker > 0 && street[marker + 1]) {
    unit = street.slice(marker + 1).join(' ')
    street = street.slice(0, marker)
  }
  if (!unit && street.length > 2 && /^\d+[A-Z]?$/.test(street.at(-1)) && suffixOf(street.at(-2)))
    unit = street.pop()
  let post = null
  if (street.length > 2 && DIRECTIONS[street.at(-1)] && suffixOf(street.at(-2)))
    post = DIRECTIONS[street.pop()]
  let suffix = null
  if (street.length > 1 && suffixOf(street.at(-1))) suffix = suffixOf(street.pop())
  let pre = null
  if (street.length > 1 && DIRECTIONS[street[0]]) pre = DIRECTIONS[street.shift()]
  if (
    !suffix &&
    !/^(?:AVENIDA|CAMINO|CALLE|VIA|PASEO|PLACITA|VISTA|PLAZA|VEREDA|SENDERO)\b/.test(street.join(' '))
  )
    throw invalidSourceRecord;
  const name = street.join(' ')
  if (
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNIT|APT|SUITE)\b|#/.test(name) ||
    !city.length ||
    city.some((c) => !/^[A-Z'-]+$/.test(c))
  )
    throw invalidSourceRecord;
  const cityName = city
    .join(' ')
    .replace(/[^A-Z\s\-']/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const address = {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name || null,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: cityName || null,
    state_code: state,
    postal_code: postal,
    plus_four_postal_code: plus,
    country_code: 'US',
  }
  if (place) address.county_name = place.county
  return address
}

// Yavapai's stamped instrument number includes the hyphen. A guest result's
// attachment number and recording date must both survive the OCR check.
export const config = { timeoutMs: 300000 }
function principal(texts) {
  const amounts = new Set()
  let signed = false
  for (const text of texts) {
    if (creditFacility(text) || /\b(?:maximum loan amount|credit agreement)\b/i.test(text))
      throw invalidSourceRecord;
    const flat = text.replace(/\s+/g, ' ')
    for (const match of flat.matchAll(
      /\b(Borrower owes Lender|Note Amount|principal (?:sum|amount))\b/gi,
    )) {
      const clause = flat
        .slice(match.index + match[0].length, match.index + 360)
        .split(/\b(?:interest|taxes|late fee|escrow|maximum|balance)\b/i)[0]
      if (/not to exceed|up to a maximum/i.test(clause)) throw Error('Uncertain principal')
      const payment = /\$\s*((?:\d{1,3}(?:[,.]\s*\d{3})+|\d+)\s*\.\s*\d{2})(?!\d)/.exec(clause)
      if (!payment) continue
      if (/\$\s*\d/.test(clause.slice(payment.index + payment[0].length)))
        throw Error('Ambiguous payment amounts')
      const value = Number(payment[1].replace(/\D/g, '')) / 100
      if (!Number.isFinite(value) || value <= 0) throw Error('Invalid principal')
      amounts.add(value)
      if (/^Borrower owes/i.test(match[1])) {
        signed = true
        const written = amountInWords(clause.replace(/((?:NO|\d{2})\s*\/100).*?Dollars/i, '$1 Dollars'))
        if (written && written !== value) throw Error('Conflicting written and numeric amounts')
      }
    }
  }
  if (!signed || amounts.size !== 1) throw Error('Missing or conflicting repayment principal')
  return [...amounts][0]
}
function collateral(text) {
  const clauses = [
    ...text
      .replace(/\s+/g, ' ')
      .matchAll(
        /\bwhich (?:currently )?has the address of\s+(\d.{4,160}?\b(?:AZ|Arizona)\s+8[56]\d{3}(?:-\d{4})?)(?![\d-])(?=.{0,40}?Property Address)/gi,
      ),
  ]
  if (clauses.length !== 1) throw Error('Missing or ambiguous collateral address')
  const printed = clauses[0][1]
    .replace(/,?\s*\[Street\](?!\s*\[City\])/gi, ', ')
    .replace(/\[(?:Street|Ci[rt]y)\]/gi, '')
    .replace(/\s+,/g, ',')
    .replace(/\s+/g, ' ')
    .trim()
  const site = toAddress(printed, { county: 'Yavapai' })
  if (
    !site.street_number ||
    /^0+[A-Z]?$/.test(site.street_number) ||
    !site.street_name ||
    !site.city_name ||
    site.state_code !== 'AZ' ||
    !site.postal_code ||
    /\b(?:UNASSIGNED|TBD|UNKNOWN|NONE|UNNAMED)\b/.test(
      site.street_name + ' ' + site.city_name + ' ' + (site.unit_identifier || ''),
    )
  )
    throw invalidSourceRecord;
  return { printed, site }
}
function borrowers(flat) {
  const clause = /\(B\)\s*["“]?Borrower["”]?\s*is\s+(.{3,280}?)\s+Borrower is the trustor/i.exec(
    flat,
  )?.[1]
  if (!clause) return []
  if (
    !/\b(?:AND|AS TRUSTEE|TRUST)\b/i.test(clause) &&
    /^[A-Za-z0-9 .,'-]+\b(?:LLC|INC\.?|CORPORATION|LTD\.?)$/i.test(clause)
  )
    return [{ type: 'company', value: { name: clause, sunbiz_document_number: null } }]
  const names = clause
    .replace(
      /[,\.]+ (?:an? (?:unmarried|single|married) (?:man|woman)|husband and wife|co-truste{1,2}s? of\b).*$/i,
      '',
    )
    .replace(/ as an individual,? and /i, ' and ')
    .replace(/, as trustee of\b.*/i, '')
    .replace(/\.$/, '')
    .split(/\s+and\s+/i)
  if (
    names.some(
      (n) =>
        !/^[A-Z'-]+(?: [A-Z'-]+){1,2}$/i.test(n) ||
        /\b(?:TRUST|TRUSTEE|ESTATE|LLC|CORP|INC|BANK|COMPANY|II|III|JR|SR)\b/i.test(n),
    )
  )
    return []
  return names.map((n) => {
    const parts = n.split(' ').map((x) => x[0].toUpperCase() + x.slice(1).toLowerCase())
    return {
      type: 'person',
      value: {
        first_name: parts[0],
        last_name: parts.at(-1),
        middle_name: parts.length === 3 ? parts[1] : null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    }
  })
}
function party(texts, label) {
  const pattern = new RegExp('\\([CD]\\)\\s*["“]' + label + '["”]\\s*is\\s+([^\\n]{2,125})', 'i')
  for (const body of texts) {
    const row = pattern
      .exec(body)?.[1]
      .split(/\.\s+(?:Trustee|Lender)\b/i)[0]
      .trim()
    if (row && !/\baddress\b/i.test(row))
      return row.replace(/\.\s*\.$/, '.').replace(/(Company|AZ)\.$/i, '$1')
  }
  return null
}
async function mapPreparedRecord({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const pdf = captures[0]
  const id = /^recording-(\d{4}-\d{7})-(\d{4}-\d\d-\d\d)$/.exec(pdf?.name)
  const req = pdf?.request
  const q = req?.multiValueQueryString
  if (
    captures.length !== 1 ||
    !id ||
    pdf.type !== 'pdf' ||
    req?.method !== 'GET' ||
    req.url !== 'https://yavapaicountyaz-recorder.tylerhost.net/recorder/eagleweb/downloads/' + id[1] ||
    Object.keys(q).length !== 4 ||
    !/^DOC(?:\d+S\d+|C\d+)$/.test(q.parent.join()) ||
    q.id.join() !== q.parent[0] + '.A0' ||
    q.preview.join() !== 'false' ||
    q.noredirect.join() !== 'true'
  )
    throw invalidSourceRecord;
  const pages = ocr(readCaptureBytes(pdf.name), { pages: 4, engines: true })
  const primary = pages.map((p) => p.vision || p.tesseract || p.livetext || '')
  const texts = [primary.join('\n')]
  if (pages.some((p) => p.livetext)) texts.push(pages.map((p) => p.livetext || '').join('\n'))
  const stamp = primary[0].slice(0, 360)
  const number = /\b(\d{4}-\d{7})\s+(DOT(?:FS|SA|FSSA)?|RM(?:FSSA)?|PMM)\b/.exec(stamp)
  const date = /Recorder\s+(\d\d)\/(\d\d)\/(\d{4})/.exec(stamp)
  const count = /Recorded in Yavapai County, AZ\s+Page 1 of (\d+)/i.exec(stamp)
  if (
    !number ||
    number[1] !== id[1] ||
    !date ||
    date[3] + '-' + date[1] + '-' + date[2] !== id[2] ||
    !count ||
    pages.length !== Math.min(4, Number(count[1])) ||
    primary.some((p) => /^\d{4}-\d{7}\b/.test(p) && !p.startsWith(id[1]))
  )
    throw invalidSourceRecord;
  const text = texts[0]
  const flat = text.replace(/\s+/g, ' ')
  if (
    !/Borrower is the trustor/i.test(flat) ||
    !/TRANSFER OF RIGHTS IN THE PROPERTY/i.test(flat) ||
    !/Borrower irrevocably grants and conveys/i.test(flat) ||
    !number[2].startsWith('DOT')
  )
    throw invalidSourceRecord;
  const amount = principal(texts)
  const { printed, site } = collateral(text)
  for (const alternate of texts.slice(1)) {
    let other
    try {
      other = collateral(alternate).site
    } catch {
      continue
    }
    if (JSON.stringify(other) !== JSON.stringify(site))
      throw invalidSourceRecord;
  }
  const parties = borrowers(flat)
  function uniqueDate(pattern) {
    const values = new Set(
      texts.flatMap((t) =>
        [...t.replace(/\s+/g, ' ').matchAll(pattern)].map((m) => parseDate(m[1])).filter(Boolean),
      ),
    )
    if (values.size > 1) throw Error('Conflicting instrument dates')
    return [...values][0] || null
  }
  const note = uniqueDate(/promissory note signed by Borrower and dated (.{8,23})/gi)
  const end = uniqueDate(/debt in full not later than (.{8,23})/gi)
  if ((note && note > id[2]) || (end && end <= (note || id[2]))) throw invalidSourceRecord;
  const min = /\bMIN[:_ ]+([0-9-]{18,20})\b/.exec(flat)?.[1].replace(/-/g, '')
  const loan = {
    loan_identifier: '04025:' + id[1],
    recording_date: id[2],
    loan_amount: amount,
    note_amount: amount,
    borrower_count: parties.length || null,
    loan_closing_date: null,
    note_date: note,
    end_date: end,
    loan_term_months: null,
    property_address_as_written: printed,
    mers_mortgage_identification_number: min?.length === 18 && luhn(min) ? min : null,
    lender_name: party(texts, 'Lender'),
    trustee_name: party(texts.slice().reverse(), 'Trustee'),
    loan_purpose_type: /\bpurchase money\b/i.test(flat) ? 'Purchase' : null,
    lien_priority_type: null,
    mortgage_type: /\bFHA Case (?:No|Number)/i.test(flat) ? 'Fha' : null,
    note_rate_percent: null,
    prepayment_penalty_indicator: null,
    interest_rate_type: riderTicked(flat, 'Adjustable Rate Rider') ? 'Adjustable' : null,
    condominium_rider_indicator: riderTicked(flat, 'Condominium Rider'),
    planned_unit_development_rider_indicator: riderTicked(flat, 'Planned Unit Development Rider'),
    occupancy: riderTicked(flat, 'Second Home Rider') ? 'SecondHome' : null,
  }
  const parcels = [
    ...flat.matchAll(
      /\b(?:Parcel ID Number|A\.?P\.?N\.?|Tax ID|PIN)\s*[#.:]*\s*(\d{3}-\d{2}-\d{3}(?:[A-Z]|-\d{2})?)(?![A-Z\d-])/gi,
    ),
  ]
  if (parcels.length > 1 || /\d{3}-\d{2}-\d{3}[A-Z]?\s*(?:,|&|and)\s*\d{3}-\d{2}-\d{3}/i.test(flat))
    throw Error('Multiple parcel designations')
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[pdf.name],
  )
  async function entity(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await entity('loan', loan)
  await entity('normalized_address', site)
  await link('loan_has_address', 'loan', 'normalized_address')
  await entity('deed', { instrument_number: id[1], deed_type: 'Deed of Trust' })
  await link('loan_has_deed', 'loan', 'deed')
  if (parcels.length) {
    // Do not guess how a fourth numeric segment maps to the assessor's APN.
    const raw = parcels[0][1].toUpperCase()
    await entity('parcel', {
      parcel_identifier: raw.split('-').length === 4 ? raw : raw.replace(/-/g, ''),
    })
    await link('parcel_has_loan', 'parcel', 'loan')
  }
  for (const [i, { type, value }] of parties.entries()) {
    const key = type + '_' + (i + 1)
    await entity(type, value, key)
    await link(type + '_has_loan', key, 'loan')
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
