// Lake clerk detail and mortgage PDF. Address vocabulary adapted from Osceola (406be7e).
import { load } from 'cheerio';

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
];
var DATE = String.raw`([A-Za-z]{3,10}\.?\s*\d{1,2}\s*[,.]?\s*\d{4})`;
function luhn(digits) {
  let total = 0;
  [...digits].reverse().forEach((c, k) => {
    let d = Number(c);
    if (k % 2) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
  });
  return total % 10 === 0;
}

function parseDate(value) {
  const m = /^([a-z]+)\.?\s*(\d{1,2})\s*[,.]?\s*(\d{4})$/i.exec(value || '');
  if (!m) return null;
  const month = MONTHS.findIndex(
    (name) => name === m[1].toUpperCase() || name.slice(0, 3) === m[1].toUpperCase(),
  );
  if (month < 0) return null;
  const date = [m[3], String(month + 1).padStart(2, '0'), m[2].padStart(2, '0')].join('-');
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date
    ? date
    : null;
}

// Require one explicitly labelled collateral address. Preserve units and directionals.
function situs(text) {
  const addresses = new Map();
  // `unread` marks an address this OCR reading shows but that does not validate.
  // The handler may then take another engine's valid reading of the same pages.
  const unread = (failure) => Object.assign(failure, { unread: true });
  const pattern =
    /(?:\bwhich (?:currently )?has the address of|\bthe premises located at\s*:|\bproperty address\s*[:#]|\b(?:real property or its )?address is commonly known as)\s*(\d.{5,180}?\b(?:FL\.?|Florida)\s*,?\s*\d{5}(?:-\d{4})?)(?!\d)/gi;
  for (const m of text.matchAll(pattern)) {
    const value = m[1]
      .replace(/[\[({|]\s*(?:Street|Steet|City|State|Zip Code)\s*[\])}|]/gi, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\s+,/g, ',')
      .trim();
    // Some forms include the county between city and state. Preserve
    // the printed text on the loan and parse only the city as the city.
    const parsed = value.replace(/(,\s*[A-Za-z .'-]+),\s*Lake(?: County)?,(?=\s*(?:Florida|FL)\b)/i, '$1,');
    const address = toAddress(parsed);
    if (
      !address ||
      !address.street_name ||
      !address.street_number ||
      !address.city_name ||
      address.state_code !== 'FL' ||
      !address.postal_code ||
      !/[A-Z]/.test(address.street_name) ||
      !/^[A-Z][A-Z '-]*$/.test(address.city_name) ||
      !/^[1-9]/.test(address.street_number) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(address.street_name) ||
      /\b(?:UNKNOWN|UNASSIGNED|TBD|REDACTED|PO BOX|NO ADDRESS)\b/.test(address.street_name) ||
      (address.unit_identifier && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(address.unit_identifier))
    )
      throw unread(Error('Incomplete or ambiguous Lake mortgage situs'));
    // A damaged suffix can silently become part of the street name. For
    // suffixless streets require a numbered route or a second occurrence
    // of the printed address in the document. Never guess the missing suffix.
    if (!address.street_suffix_type &&
        !/^(?:(?:STATE|COUNTY|US) (?:ROAD|RD|HIGHWAY|HWY)|CR|SR|US) \d+[A-Z]?$/.test(address.street_name)) {
      const words = (s) => s.toUpperCase().replace(/[^A-Z0-9-]+/g, ' ').trim();
      if (words(text).split(words(value)).length < 3)
        throw unread(Error('Uncorroborated Lake mortgage street without a readable suffix'));
    }
    addresses.set(JSON.stringify(address), { address, value });
  }
  if (addresses.size !== 1)
    throw Object.assign(Error('Expected one readable Lake mortgage situs'), { found: addresses.size });
  return [...addresses.values()][0];
}

var PARCEL_LABELS = [
  String.raw`A\.?\s?P\.?\s?N\.?\s*\/\s*Tax\s*I\.?D\.?`,
  String.raw`A\.?\s?P\.?\s?N\.?`,
  String.raw`Assessor'?s?\s+Parcel\s*(?:No\.?|Number|#|I\.?D\.?)`,
  String.raw`Tax\s*\/?\s*Parcel\s*(?:I\.?D\.?)?\s*(?:No\.?|Number\(?s?\)?|#)?`,
  String.raw`Parcel\s*(?:I\.?D\.?|Identification)\s*(?:No\.?|Number\s*\(?s?\)?|#)?`,
  String.raw`Tax\s+Account\s+Number\(?s?\)?(?:\s+of\s+Real\s+Property)?`,
  String.raw`Tax\s+I\.?D\.?\s+or\s+PIN\s*#?`,
  String.raw`Folio`,
  String.raw`(?:Property|Folio)\s*(?:I\.?D\.?|No\.?|Number)`,
  String.raw`(?:Real Property\s+)?tax identification number is`,
  String.raw`\bRE\s?#`,
  String.raw`\bPIN\b`,
].map(
  (label) => new RegExp(String.raw`(?:^|[^A-Za-z])(?:` + label + String.raw`)\s*[#;:.]?\s*[#:]?\s*(.*)`, 'i'),
);
function parcelId(text) {
  // OCR sometimes renders a single group separator as two dash glyphs.
  // Keep every alphanumeric character and validate separator positions below.
  text = text.replace(/[-‐‑‒–—−]+/g, '-');
  const ids = new Set();
  for (const label of PARCEL_LABELS) {
    for (const line of text.split('\n')) {
      const match = label.exec(line);
      if (!match) continue;
      const folio = /^(\d{2}-?\d{2}-?\d{2}-?[A-Z0-9]{4}-?[A-Z0-9]{3}-?[A-Z0-9]{5})(?![A-Z0-9-])/i.exec(
        match[1],
      );
      if (folio) ids.add(folio[1].replace(/-/g, '').toUpperCase());
    }
  }
  if (ids.size > 1) return null;
  return [...ids][0];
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
};
var CODES = new Set(Object.values(STATES));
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
};
var SUFFIX_CODES = new Set(
  'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(
    ' ',
  ),
);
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
};
var suffixOf = (word) => {
  const w = word.replace(/\.$/, '').toUpperCase();
  const code = w.charAt(0) + w.slice(1).toLowerCase();
  return SUFFIX_WORDS[w] ?? (SUFFIX_CODES.has(code) ? code : null);
};
var UNIT = /^(?:APT|APARTMENT|UNIT|STE|SUITE|#|LOT|BLDG|NO)\.?$/i;
function toAddress(printed) {
  const tokens = (printed ?? '')
    .toUpperCase()
    .replace(/#(?=[A-Z0-9])/g, '# ')
    .replace(/,/g, ' , ')
    .split(/\s+/)
    .filter(Boolean);
  let postal = null;
  let plus = null;
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(tokens.at(-1) ?? '');
  if (zip) {
    tokens.pop();
    postal = zip[1];
    plus = zip[2] ?? null;
  }
  while (tokens.at(-1) === ',') tokens.pop();
  let state = null;
  for (const n of [3, 2, 1]) {
    const words = tokens.slice(-n).join(' ').replace(/\./g, '');
    const code = STATES[words] ?? (n === 1 && CODES.has(words) ? words : null);
    if (tokens.length > n && code) {
      state = code;
      tokens.splice(-n);
      break;
    }
  }
  while (tokens.at(-1) === ',') tokens.pop();
  const comma = tokens.lastIndexOf(',');
  let street = comma > 0 ? tokens.slice(0, comma) : tokens;
  let city = comma > 0 ? tokens.slice(comma + 1) : [];
  if (comma < 0) {
    const at = street.findLastIndex((t, i) => i > 1 && suffixOf(t));
    const after = at > 0 && (DIRECTIONS[street[at + 1]] ? at + 2 : at + 1);
    const end = after && UNIT.test(street[after] ?? '') && street[after + 1] ? after + 2 : after;
    if (end) {
      city = street.slice(end);
      street = street.slice(0, end);
    }
  }
  street = street.filter((t) => t !== ',');
  const number = /^\d+[A-Z]?(?:-\d+)?$/.test(street[0] ?? '') ? street.shift() : null;
  let unit = null;
  const marker = street.findIndex((t, i) => i > 0 && UNIT.test(t));
  if (marker === 0) return null;
  if (marker > 0 && street[marker + 1]) {
    unit = street.slice(marker + 1).join(' ');
    street = street.slice(0, marker);
  }
  if (marker >= 0 && !unit) return null;
  let post = null;
  if (street.length > 2 && DIRECTIONS[street.at(-1)] && suffixOf(street.at(-2)))
    post = DIRECTIONS[street.pop()];
  let suffix = null;
  if (street.length > 1 && suffixOf(street.at(-1))) suffix = suffixOf(street.pop());
  let pre = null;
  if (street.length > 1 && DIRECTIONS[street[0]]) pre = DIRECTIONS[street.shift()];
  if (
    !unit &&
    street.length > 2 &&
    suffixOf(street.at(-2)) &&
    /^\d+[A-Z]?$/.test(street.at(-1)) &&
    !/^(?:STATE|COUNTY|US) (?:ROAD|RD|HIGHWAY|HWY) /.test(street.join(' '))
  )
    return null;
  const name = street.join(' ');
  const cityName = city.join(' ').replace(/\./g, '').replace(/\s+/g, ' ').trim();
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
  };
  address.county_name = 'Lake';
  return address;
}
var config = { timeoutMs: 3e5 };
async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship, reject }) {
  const html = await readCapture('mortgage');
  if (typeof html !== 'string' || !html.trim()) throw Error('Expected Lake clerk HTML');
  const $ = load(html);
  const field = (label) =>
    $('.detailLabel')
      .filter((_, el) => $(el).text().trim() === label)
      .next('.formInput, .listDocDetails')
      .text()
      .trim();
  const instrumentNumber = $('#hdnInstrumentNumber').val();
  const date = field('Record Date:').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (
    !/^\d+$/.test(instrumentNumber) ||
    field('Instrument #:') !== instrumentNumber ||
    (input.captures.request_identifier && input.captures.request_identifier !== instrumentNumber) ||
    !/^MTG(?:E[DI]?|C)?\s*-\s*MORTGAGE\b/.test(field('Doc Type:')) ||
    !date
  ) {
    return reject('INVALID_MORTGAGE_DETAIL');
  }
  const recordDate = [date[3], date[1].padStart(2, '0'), date[2].padStart(2, '0')].join('-');
  const transaction = $('#hdnTransactionItemId').val();
  const pdfRequest = input.captures.captures.find((c) => c.name === 'document')?.request;
  if (
    !/^\d+$/.test(transaction) ||
    !/^O\s*-\s*OFFICIAL RECORDS$/i.test(field('Book Type:')) ||
    !Number.isFinite(Date.parse(recordDate)) ||
    new Date(recordDate).toISOString().slice(0, 10) !== recordDate ||
    input.captures.captures.length !== 2 ||
    !input.captures.captures.some(
      (c) =>
        c.name === 'mortgage' &&
        c.request?.method === 'GET' &&
        c.request.url ===
          'https://officialrecords.lakecountyclerk.org/details/JumpToInstrumentNumber/1/' + instrumentNumber,
    ) ||
    pdfRequest?.method !== 'GET' ||
    pdfRequest.url !== 'https://officialrecords.lakecountyclerk.org/Image/DocumentPdfAllPages/' + transaction
  ) {
    throw Error('Mortgage document does not match the Lake clerk transaction');
  }
  const pages = ocr(readCaptureBytes('document'), { engines: true, pages: 4 });
  const texts = pages.map((p) => p.vision || p.tesseract || p.livetext || '');
  if (!texts[0]?.trim()) throw Error('Lake mortgage OCR returned no first page text');
  const first = texts[0].slice(0, 500);
  const stamp =
    /INSTRUMENT\s*#?\s*:?\s*(\d+)\s+OR\s+(?:BK|BOOK)\s*(\d+)\s*\/?\s*(?:PG|PAGE)\s*(\d+)\s+PAGES?:?\s*(\d+)\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\b/i.exec(
      first,
    );
  if (!stamp) return reject('MISSING_RECORDING_STAMP');
  if (
    stamp[1] !== instrumentNumber ||
    field('Book / Page:').replace(/\s/g, '') !== stamp[2] + '/' + stamp[3] ||
    field('Number of Pages:') !== stamp[4] || texts.length !== Math.min(4, Number(stamp[4])) ||
    [stamp[7], stamp[5].padStart(2, '0'), stamp[6].padStart(2, '0')].join('-') !== recordDate
  )
    return reject('CONFLICTING_RECORDING_STAMP');
  for (const page of texts.slice(1)) {
    const stampId = /^\s*INSTRUMENT\s*#?\s*:?\s*(\d+)\s+OR\s+(?:BK|BOOK)\b/i.exec(page)?.[1];
    if (stampId && stampId !== instrumentNumber) return reject('CONFLICTING_PAGE_INSTRUMENT');
  }
  const opening = texts.slice(0, 4).join('\n');
  const flat = opening.replace(/\s+/g, ' ');
  const full = texts.join(' ').replace(/\s+/g, ' ');
  const riders = texts.slice(3).join(' ').replace(/\s+/g, ' ');
  const readings = ['vision', 'livetext', 'tesseract'].map(engine =>
    pages.map(page => page[engine] || '').join(' ').replace(/\s+/g, ' '),
  );
  // Rule: when the address in the page text does not validate and the engines'
  // own texts hold exactly one valid address, take the valid one. Example: one
  // engine reads the caption under `2 SAMPLE WAY, SAMPLETOWN` as `[Cityl`, the
  // other as `[City]`. No valid reading, or two different valid addresses,
  // still refuse with the first failure.
  let found;
  try {
    found = situs(flat);
  } catch (failure) {
    if (failure.found === 0) return reject('MISSING_MORTGAGE_SITUS');
    if (failure.found > 1) return reject('CONFLICTING_MORTGAGE_SITUS');
    if (!failure.unread) throw failure;
    const valid = new Map();
    for (const text of readings) {
      try {
        const reading = situs(text);
        valid.set(JSON.stringify(reading.address), reading);
      } catch (other) {
        // Skip a reading that does not validate either, or shows no address.
        if (other.found > 1) return reject('CONFLICTING_MORTGAGE_SITUS');
        if (!other.unread && other.found !== 0) throw other;
      }
    }
    [found] = valid.values();
    if (!valid.size) return reject('INVALID_MORTGAGE_SITUS');
    if (valid.size > 1) return reject('CONFLICTING_MORTGAGE_SITUS');
  }
  const { address, value } = found;
  let parcel = parcelId(opening);
  if (parcel === null) return reject('CONFLICTING_PARCEL_IDENTIFIERS');
  const legal = field('Doc Legal:').toUpperCase();
  const section = /^(\d{2})-(\d{2})-(\d{2})\b/.exec(legal);
  if (section && parcel && parcel.slice(0, 6) !== section.slice(1).join(''))
    return reject('CONFLICTING_PARCEL_LOCATION');
  // For a simple indexed lot, require that the numeric lot can be read
  // in the parcel's five-character lot segment with only zero padding.
  // A conflict can be OCR damage. Omit the link, never reconstruct the ID.
  const lot = /^(?:LT|LOT)\s+0*([1-9]\d{0,4})(?:\s|$)/.exec(legal)?.[1];
  if (lot && parcel && !new RegExp('^0*' + lot + '0*$').test(parcel.slice(-5))) parcel = null;
  const units = [...legal.matchAll(/\b(?:APT(?: UN)?|UNIT)\s+(?:NO\.?\s+|#\s*)?([A-Z0-9-]*\d[A-Z0-9-]*)\b/g)];
  if (units.some((unit) => unit[1] !== address.unit_identifier))
    return reject('CONFLICTING_PROPERTY_UNIT');
  const note = new RegExp(String.raw`\b(?:promissory )?note,?\s+(?:is )?dated\s+` + DATE, 'i').exec(flat);
  const noteDate = parseDate(note?.[1]);
  const maturity = new RegExp(
    String.raw`(?:in full (?:not )?later than|maturity date (?:is|shall be)|matures on)\s+` + DATE,
    'i',
  ).exec(flat);
  const end = parseDate(maturity?.[1]);
  if ((noteDate && noteDate > recordDate) || (end && end <= (noteDate || recordDate)))
    return reject('INCONSISTENT_MORTGAGE_DATES');
  // Only the printed loan obligation can supply principal. The clerk can corroborate it.
  const credit = readings.some(text =>
    /line of credit|credit line|maximum (?:lien|principal)|credit (?:agreement|limit)|revolving credit/i.test(text),
  );
  const figures = new Set();
  for (const text of readings) {
    for (const match of text.matchAll(
      /(?:signed the Note to pay (?:the )?Lender|principal (?:sum|amount) of|note amount)\b([^$]{0,260})\$\s*(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})(?!\d)/gi,
    )) {
      if (!/\b(?:fee|tax|escrow|penalty|insurance|maximum)\b/i.test(match[1]))
        figures.add(match[2].replace(/,/g, '') + '.' + match[3]);
    }
  }
  const [principal] = figures;
  if (credit) return reject('UNVERIFIED_CREDIT_PRINCIPAL');
  if (!figures.size) return reject('MISSING_LOAN_PRINCIPAL');
  if (figures.size !== 1 || principal !== field('Consideration:').replace(/[$,]/g, ''))
    return reject('CONFLICTING_LOAN_PRINCIPAL');
  const amount = Number(principal);
  if (!Number.isFinite(amount) || amount <= 0) return reject('INVALID_LOAN_PRINCIPAL');
  const min = /\bMIN\s*[:#]?\s*(\d[\d -]{16,25}\d)\b/i.exec(flat)?.[1].replace(/\D/g, '');
  const term =
    /\b(?:term of (?:the |this )?(?:loan|note) (?:is |shall be )?|loan term:\s*)(\d{1,3}) (months?|years?)\b/i.exec(
      flat,
    );
  const loan = {
    loan_identifier: '12069:' + instrumentNumber,
    recording_date: recordDate,
    loan_amount: amount,
    note_amount: note && amount ? amount : null,
    note_date: noteDate,
    end_date: end,
    loan_closing_date: null,
    loan_term_months: term && Number(term[1]) ? Number(term[1]) * (/year/i.test(term[2]) ? 12 : 1) : null,
    property_address_as_written: value,
    mers_mortgage_identification_number: min?.length === 18 && luhn(min) ? min : null,
    mortgage_type: /\bFHA Case (?:No|Number|#)\.?\s*:?\s*\d/i.test(flat)
      ? 'Fha'
      : /\bVA Case (?:No|Number|#)\.?\s*:?\s*\d/i.test(flat)
        ? 'Va'
        : /\bUSDA (?:guaranteed|rural development) loan\b/i.test(flat)
          ? 'UsdaRuralDevelopment'
          : null,
    loan_purpose_type: /\bthis is a purchase money mortgage\b/i.test(flat) ? 'Purchase' : null,
    lien_priority_type: /\bthis mortgage is a first lien\b/i.test(flat)
      ? 'FirstLien'
      : /\bthis mortgage is a second lien\b/i.test(flat)
        ? 'SecondLien'
        : null,
    borrower_count: null,
    lender_name: null,
    trustee_name: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    note_rate_percent: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
    interest_rate_type: /\bthis is a fixed rate loan\b/i.test(flat) ? 'Fixed' : null,
  };
  const parties = (label) =>
    $('.detailLabel')
      .filter((_, el) => $(el).text().trim() === label)
      .next()
      .children('span')
      .toArray()
      .map((el) => $(el).text().trim())
      .filter(Boolean);
  const grantees = parties('Grantee:').filter(
    (s) => s && !/\bMERS\b|MORTGAGE ELECTRONIC REGISTRATION/i.test(s),
  );
  const wordsOf = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const lender = /\bLender["”]?\s+is\s+(.{3,110}?)(?:\.?\s+Lender is|,?\s+(?:an?|whose)\s+)/i.exec(flat);
  if (lender && grantees.length === 1 && wordsOf(lender[1]) === wordsOf(grantees[0]))
    loan.lender_name = grantees[0];
  const borrower =
    /\bBorrower["”]?\s+is\s+(.{2,250}?)(?:,?\s+currently residing|\.?\s+Borrower is the mortgagor)/i.exec(
      flat,
    )?.[1];
  const grantors = [...new Set(parties('Grantor:'))];
  if (
    borrower &&
    grantors.length &&
    grantors.every((name) => {
      const [last, first, middle, extra] = name.split(' ');
      return (
        first &&
        !extra &&
        wordsOf(borrower).includes(wordsOf([first, middle, last].filter(Boolean).join(' ')))
      );
    }) &&
    borrower.split(/\s+and\s+/i).length === grantors.length
  )
    loan.borrower_count = grantors.length;
  if (/\badjustable rate rider (?:is|to)|\bthis (?:fixed\s*\/\s*)?adjustable rate rider\b/i.test(riders)) {
    loan.interest_rate_type = 'Adjustable';
  }
  const initial = full.match(/\binitial (?:fixed )?interest rate of\s*(\d{1,2})\s*\.\s*(\d{1,5})\s*%/i);
  if (initial) loan.note_rate_percent = Number(initial[1] + '.' + initial[2]);
  if (
    /\b(?:planned unit development|PUD) rider (?:is|to)|\bthis (?:planned unit development|PUD) rider\b/i.test(
      riders,
    )
  )
    loan.planned_unit_development_rider_indicator = true;
  if (/\b(?:this condominium rider|condominium rider is made)\b/i.test(riders))
    loan.condominium_rider_indicator = true;
  if (/\bthis second home rider\b/i.test(riders)) loan.occupancy = 'SecondHome';
  await writeJson('loan', loan);
  await writeJson('normalized_address', address);
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }
  async function source(name) {
    const request = input.captures.captures.find((c) => c.name === name)?.request;
    if (!request) throw Error('Missing source request for ' + name);
    const stem = 'source_http_request_' + name;
    await writeJson(stem, request);
    const document = input.capture_documents?.[name];
    if (document) await link('source_http_request_has_source_document', stem, document);
    return stem;
  }
  const detail = await source('mortgage');
  const pdf = await source('document');
  // The clerk indexes surnames first and may include aliases. Only split
  // names independently present in given-name order in the instrument.
  let companyIndex = 0;
  for (const name of new Set(parties('Grantee:'))) {
    if (!/\b(?:BANK|CREDIT UNION|MORTGAGE|LENDING|INC|LLC|CORP|CORPORATION)\b/i.test(name)) continue;
    const key = 'company_' + ++companyIndex;
    await writeJson(key, { name, sunbiz_document_number: null });
    await link('company_has_loan', key, 'loan');
    await link('company_has_source_http_request', key, detail);
  }
  if (grantors.length === loan.borrower_count) {
    const words = ' ' + full.toUpperCase().replace(/[^A-Z]+/g, ' ') + ' ';
    const title = (s) => s[0] + s.slice(1).toLowerCase();
    for (const [index, name] of grantors.entries()) {
      if (
        !/^[A-Z]+ [A-Z]+(?: [A-Z]+)?$/.test(name) ||
        /\b(?:LLC|INC|TRUST|CORP|BANK|JR|SR|III|II)\b/.test(name)
      )
        continue;
      const [last, first, middle] = name.split(' ');
      if (!words.includes(' ' + [first, middle, last].filter(Boolean).join(' ') + ' ')) continue;
      const key = 'person_' + (index + 1);
      await writeJson(key, {
        first_name: title(first),
        last_name: title(last),
        middle_name: middle ? title(middle) : null,
        prefix_name: null,
        suffix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      });
      await link('person_has_loan', key, 'loan');
      await link('person_has_source_http_request', key, detail);
      await link('person_has_source_http_request', key, pdf);
    }
  }
  const bookPage = field('Book / Page:').match(/^(\d+)\s*\/\s*(\d+)$/);
  await writeJson('deed', {
    deed_type: 'Mortgage',
    instrument_number: instrumentNumber,
    ...(bookPage ? { book: bookPage[1], page: bookPage[2] } : {}),
  });
  await link('loan_has_deed', 'loan', 'deed');
  await link('deed_has_source_http_request', 'deed', detail);
  await link('loan_has_address', 'loan', 'normalized_address');
  await link('loan_has_source_http_request', 'loan', detail);
  await link('loan_has_source_http_request', 'loan', pdf);
  await link('normalized_address_has_source_http_request', 'normalized_address', pdf);
  if (parcel) {
    await writeJson('parcel', { parcel_identifier: parcel });
    await link('parcel_has_loan', 'parcel', 'loan');
    await link('parcel_has_source_http_request', 'parcel', pdf);
  }
}
export { config, handler };
