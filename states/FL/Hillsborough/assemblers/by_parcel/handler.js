// Hillsborough County, FL — Offline unsorted bulk assembler for HCPA sources.
// Joins four complementary HCPA bulk feeds strictly offline using hash-partitioned disk spill
// storage (tools.createSpillStore) and streaming binary DBF chunk reading (tools.openChunks):
//   - hcpa_parcels     HCPA_Parcels_Daily ArcGIS layer 0 (anchor; keyed by STRAP, bridges FOLIO -> STRAP)
//   - hcpa_owners      HCPA_Parcels_Daily ArcGIS layer 5 (joined by FOLIO -> STRAP)
//   - hcpa_exemptions  HCPA_Parcels_Daily ArcGIS layer 3 (keyed by STRAP, cross-checked against FOLIO)
//   - hcpa_sales       allsales_*.zip -> allsales.dbf (streamed binary dBASE III, joined by FOLIO -> STRAP)
//
// First-acquisition scope only: no historical Seed reconstruction or registered parcel geometry.
// Emits record-specific JSON evidence per originating page/file (never duplicates full pages or
// the sales DBF into per-parcel archives) with exact request and row/byte provenance.
//
// Optional verification subset mode (params.verification_ids: 1..25 unique 10-digit string FOLIOs):
//   Verifies that hcpa_parcels, hcpa_owners, and hcpa_exemptions carry matching exact FOLIO IN (...)
//   SQL provenance and in-scope rows (rejecting mixed scopes, truncated keyset pagination, or
//   unrequested FOLIOs), while streaming bulk hcpa_sales unmodified and joining only requested anchors.
//   Scope limitations when params.verification_ids is active:
//     1. homes_at_street_address reflects only parcels inside the verification subset, not county-wide
//        multi-home street multiplicity (unrequested sibling parcels on the same street are unobserved).
//     2. owner_name_style is inferred only from layer 5 owner rows inside the verification subset, not
//        county-wide owner rows.

const SOURCE_PARCELS = 'hcpa_parcels';
const SOURCE_OWNERS = 'hcpa_owners';
const SOURCE_EXEMPTIONS = 'hcpa_exemptions';
const SOURCE_SALES = 'hcpa_sales';

const ALLOWED_PARAMS = new Set(['tax_year', 'buckets', 'chunk_bytes', 'sales_file_date', 'verification_ids']);
const MAX_VERIFICATION_IDS = 25;
const VERIFICATION_ID_RE = /^[0-9]{10}$/;
const FULL_PAGE_WHERE_RE = /^OBJECTID > (0|[1-9][0-9]*)$/;
const SUBSET_WHERE_RE = /^FOLIO IN \(([0-9',]+)\)(?: AND OBJECTID > (0|[1-9][0-9]*))?$/;
const QUOTED_FOLIO_RE = /^'([0-9]{10})'$/;
const ALLOWED_ARCGIS_QUERY_KEYS = new Set(['f', 'orderbyfields', 'outfields', 'resultrecordcount', 'returngeometry', 'where']);
const DEFAULT_BUCKETS = 64;
const DEFAULT_CHUNK_BYTES = 262144;
const VALID_DBF_VERSIONS = new Set([0x02, 0x03, 0x04, 0x05, 0x30, 0x31, 0x32, 0x83, 0x8b, 0xcb, 0xf5]);
const REQUIRED_DBF_FIELDS = ['FOLIO', 'S_DATE', 'S_AMT'];

// === Shared DOR use classes, confidentiality masks, owner-name style, and USPS address parser ===
const TYPE = {
  '00': 'VacantLand', '01': 'SingleFamily', '02': 'ManufacturedHousing', '03': 'MultiFamilyMoreThan10',
  '04': 'Condominium', '05': 'Cooperative', '06': 'Retirement', '07': 'MiscellaneousResidential',
  '08': 'MultiFamilyLessThan10', '09': 'ResidentialCommonElementsAreas',
  '10': 'VacantLand', '40': 'VacantLand', '70': 'VacantLand',
};
const NOT_A_HOME = new Set(['LandParcel', 'VacantLand', 'ResidentialCommonElementsAreas']);

const MASK_WORD = /\b(CONFIDENTIAL|PROTECTED|REDACTED|WITHHELD)\b/i;
const MASK_ALLOW = /\b(L ?L ?C|INC|CORP|CORPORATION|CO|COMPANY|LTD|L ?P|LLP|TRUST|HOLDINGS?|PROPERT(Y|IES|IE)|STORAGE|HARBOR|ACCOUNTING|ASSOC|ASSOCIATES?|ASSOCIATION|ASSN|SERVICES?|GROUP|PARTNERS|SERIES|BANK|CHURCH|FUND|FOUNDATION)\b|\bA PROTECTED$/i;

const ORG = /(^\d)|(^THE\b)|\b(L ?L ?C|L ?L ?L ?P|INC|INCORPORATED|CORP|CORPORATION|CO|COMPANY|L ?P|LLP|LTD|LIMITED|TRUST|TRUSTEES?|TR|TRS|TRE|TTEE|TTEES|BANK|BANCORP|ASSN|ASSOC|ASSOCIATES?|ASSOCIATION|REALTY|HOLDINGS?|PROPERTIES|PROPERTY|PROP|PROPS|DEVELOPMENT|DEV|DEVELOPERS?|MANAGEMENT|MGMT|GROUP|ENTERPRISES?|PARTNERS|PARTNERSHIP|PTNRSHP|CHURCH|TEMPLE|SYNAGOGUE|CONGREGATION|SOCIETY|FOUNDATION|AUTHORITY|DISTRICT|DIST|TOWN|VILLAGE|CITY|COUNTY|CNTY|STATE|SCHOOL|UNIVERSITY|COLLEGE|HOSPITAL|CLUB|FUND|INSTITUTE|CENTER|CENTRE|RAILROAD|RAILWAY|DEPT|DEPARTMENT|ELECTRIC|GAS|WATER|TELEPHONE|CONDO|CONDOMINIUM|HOMEOWNERS|HOA|POA|ESTATE|ESTATES|EST|SERVICES?|SYSTEMS?|NATIONAL|AMERICA|AMERICAN|UNITED|USA|INTERNATIONAL|INTL|MAINTENANCE|CIVIC|COMMUNITY|HOMES|BUILDERS|CONSTRUCTION|INVESTMENTS?|INVESTORS?|CAPITAL|VENTURES?|FUNDING|MINISTRIES|MINISTRY|HEIRS|RENTALS?|LEASING|DST|UNKNOWN|FLORIDA|FL|TIITF|BOARD|BD|COMMISSION|COMMISSIONERS|PLLC|PC|PA|FAMILY|LIVING|REVOCABLE|REV|IRREVOCABLE|IRREV|BAPTIST|METHODIST|CATHOLIC|LUTHERAN|PRESBYTERIAN|EPISCOPAL|ARCHDIOCESE|DIOCESE|CEMETERY|PARK|OWNERS|REAL|LAND|LANDS|RANCH|FARMS?|GROVES?|NURSERY|AUTO|MOTORS|STORAGE|APARTMENTS?|APTS|HUD|SECRETARY|FEDERAL|MORTGAGE|FINANCIAL|FINANCE|CREDIT|UNION|LOAN|SAVINGS|INSURANCE|N ?A|FSB|PLAZA|MALL|SHOPPES?|CENTERS?|RESORT|HOTEL|MOTEL|INN|MARINA|YACHT|GOLF|COUNTRY|VILLAS?|TOWNHOMES?|ASSO|ASSC|SUBDIVISION|UTILITIES|UTILITY|COOPERATIVE|CO-?OP|TRANSPORTATION|HIGHWAY|AIRPORT|PORT|HOUSING|REDEVELOPMENT|AGENCY|GOVERNMENT|GOVT|US|U S A?|STATES|ARMY|NAVY|VETERANS|LODGE|POST|LEGION|ELKS|MOOSE|VFW|FRATERNAL|ORDER|SOLUTIONS|ENERGY|POWER|LIGHT|COMMUNICATIONS|TELECOM|WIRELESS|TOWERS?|PIPELINE|MINING|MATERIALS|INDUSTRIES|INDUSTRIAL|MANUFACTURING|MFG|PRODUCTS|SUPPLY|DISTRIBUTORS?|WHOLESALE|RETAIL|STORES?|MARKETS?|RESTAURANTS?|FOODS?|MEDICAL|HEALTH|HEALTHCARE|CLINIC|DENTAL|PHARMACY|LABORATORIES|LABS|ACADEMY|LEARNING|DAYCARE|CHILDCARE|STUDIOS?|GALLERY|MUSEUM|LIBRARY|THEATRE|THEATER|CINEMA|BROADCASTING|MEDIA|PUBLISHING|PRESS|AIRLINES|AVIATION|MARINE|SHIPPING|LOGISTICS|TRUCKING|FREIGHT|TOWING|PARKING|GARAGE|CAR WASH|LAUNDRY|CLEANERS|SALON|SPA|FITNESS|GYM|ORTHODOX|CHRISTIAN|ASSEMBLY|CHAPEL|FELLOWSHIP|MISSION|TABERNACLE|PENTECOSTAL|ADVENTIST|MOSQUE|ISLAMIC|JEWISH|HEBREW|GOD|CHRIST|PUBLIC)\b/;
const NAME_TOKEN = /^[A-Z]+(['\-][A-Z]+)*$/;
const NOISE = /\b(ET ?AL|ET ?UX|ET ?VIR|H ?\/ ?W|H ?& ?W|W ?\/ ?H|JT ?RS|JTWROS|JTRS|T ?\/ ?E|TBE|TIC|L ?\/ ?E|H ?\/ ?E|LIFE EST(ATE)?)\b\.?|\(.*?\)/g;
const GIVEN = new Set('JAMES JOHN ROBERT MICHAEL WILLIAM DAVID RICHARD JOSEPH CHARLES MARY PATRICIA JENNIFER LINDA ELIZABETH BARBARA SUSAN JESSICA SARAH KAREN DANIEL MATTHEW ANTHONY MARK DONALD STEVEN ANDREW KENNETH NANCY LISA BETTY MARGARET SANDRA DOROTHY CAROL RUTH SHARON MICHELLE LAURA DEBORAH JOSE JUAN CARLOS LUIS MARIA ANA CHRISTOPHER BRIAN KEVIN TIMOTHY RONALD EDWARD JEFFREY GARY STEPHEN LARRY SCOTT ERIC FRANK RAYMOND GREGORY DENNIS PETER DEBRA DONNA CYNTHIA KATHLEEN AMY ANGELA HELEN BRENDA PAMELA NICOLE CHRISTINE CATHERINE VIRGINIA JANET DIANE JULIE JOYCE'.split(' '));

// Minimal USPS street-key parser aligned with shared address-repair Decision D3
// (used strictly to count non-confidential homes per normalized street address).
const DIRS = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW']);
const DIR_WORDS = {
  NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W',
  NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW',
};
const STATE_CODES = 'AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC';
const SUFFIX_FORMS = {
  Aly: ['ALLEY', 'ALLY', 'ALY'], Ave: ['AVENUE', 'AVE', 'AV', 'AVEN', 'AVENU', 'AVN', 'AVNUE'],
  Blvd: ['BOULEVARD', 'BLVD', 'BOUL', 'BOULV'], Bnd: ['BEND', 'BND'], Cir: ['CIRCLE', 'CIR', 'CIRC', 'CIRCL', 'CRCL', 'CRCLE'],
  Cirs: ['CIRCLES', 'CIRS'], Ct: ['COURT', 'CT', 'CRT'], Cts: ['COURTS', 'CTS'], Cv: ['COVE', 'CV'], Cres: ['CRESCENT', 'CRES', 'CRSENT', 'CRSNT'],
  Crk: ['CREEK', 'CRK'], Xing: ['CROSSING', 'XING', 'CRSSNG'], Dr: ['DRIVE', 'DR', 'DRIV', 'DRV'], Drs: ['DRIVES', 'DRS'],
  Expy: ['EXPRESSWAY', 'EXPY', 'EXP', 'EXPR', 'EXPRESS', 'EXPW'], Fwy: ['FREEWAY', 'FWY', 'FREEWY', 'FRWAY', 'FRWY'],
  Gln: ['GLEN', 'GLN'], Grn: ['GREEN', 'GRN'], Grv: ['GROVE', 'GRV', 'GROV'], Hbr: ['HARBOR', 'HBR', 'HARB', 'HARBR', 'HRBOR'],
  Hts: ['HEIGHTS', 'HTS', 'HT'], Hwy: ['HIGHWAY', 'HWY', 'HIGHWY', 'HIWAY', 'HIWY', 'HWAY'], Hl: ['HILL', 'HL'], Hls: ['HILLS', 'HLS'],
  Holw: ['HOLLOW', 'HOLW', 'HLLW', 'HOLLOWS', 'HOLWS'], Is: ['ISLAND', 'IS', 'ISLND'], Jct: ['JUNCTION', 'JCT', 'JCTION', 'JCTN', 'JUNCTN', 'JUNCTON'],
  Knl: ['KNOLL', 'KNL', 'KNOL'], Lk: ['LAKE', 'LK'], Lks: ['LAKES', 'LKS'], Lndg: ['LANDING', 'LNDG', 'LNDNG'], Ln: ['LANE', 'LN'],
  Loop: ['LOOP', 'LOOPS'], Mall: ['MALL'], Mdw: ['MEADOW', 'MDW'], Mdws: ['MEADOWS', 'MDWS', 'MEDOWS'], Mews: ['MEWS'], Ml: ['MILL', 'ML'],
  Mnr: ['MANOR', 'MNR'], Oval: ['OVAL', 'OVL'], Park: ['PARK', 'PRK'], Pkwy: ['PARKWAY', 'PKWY', 'PARKWY', 'PKWAY', 'PKY'],
  Pass: ['PASS'], Path: ['PATH', 'PATHS'], Pike: ['PIKE', 'PIKES'], Pl: ['PLACE', 'PL'], Plz: ['PLAZA', 'PLZ', 'PLZA'], Pt: ['POINT', 'PT'],
  Pnes: ['PINES', 'PNES'], Prt: ['PORT', 'PRT'], Rd: ['ROAD', 'RD'], Rds: ['ROADS', 'RDS'], Rdg: ['RIDGE', 'RDG', 'RDGE'], Riv: ['RIVER', 'RIV', 'RVR', 'RIVR'],
  Row: ['ROW'], Rue: ['RUE'], Run: ['RUN'], Shr: ['SHORE', 'SHR', 'SHOAR'], Shrs: ['SHORES', 'SHRS', 'SHOARS'], Spg: ['SPRING', 'SPG', 'SPNG', 'SPRNG'],
  Spgs: ['SPRINGS', 'SPGS', 'SPNGS', 'SPRNGS'], Sq: ['SQUARE', 'SQ', 'SQR', 'SQRE', 'SQU'], St: ['STREET', 'ST', 'STRT', 'STR'], Sts: ['STREETS', 'STS'],
  Ter: ['TERRACE', 'TER', 'TERR'], Trce: ['TRACE', 'TRCE', 'TRACES'], Trl: ['TRAIL', 'TRL', 'TRAILS', 'TRLS'], Tpke: ['TURNPIKE', 'TPKE', 'TRNPK', 'TURNPK'],
  Vw: ['VIEW', 'VW'], Vis: ['VISTA', 'VIS', 'VIST', 'VST', 'VSTA'], Vlg: ['VILLAGE', 'VLG', 'VILL', 'VILLAG', 'VILLG', 'VILLIAGE'], Vly: ['VALLEY', 'VLY', 'VALLY', 'VLLY'],
  Walk: ['WALK', 'WALKS'], Way: ['WAY', 'WY'], Ways: ['WAYS'], Xrd: ['CROSSROAD', 'XRD'], Cswy: ['CAUSEWAY', 'CSWY', 'CAUSWA'], Ctr: ['CENTER', 'CTR', 'CEN', 'CENT', 'CENTR', 'CNTER', 'CNTR'],
  Est: ['ESTATE', 'EST'], Ests: ['ESTATES', 'ESTS'], Fls: ['FALLS', 'FLS'], Frst: ['FOREST', 'FRST', 'FORESTS'], Gdns: ['GARDENS', 'GDNS', 'GARDNS'], Gdn: ['GARDEN', 'GDN', 'GARDN', 'GRDEN', 'GRDN'],
  Isle: ['ISLE', 'ISLES'], Cyn: ['CANYON', 'CYN', 'CANYN', 'CNYN'], Br: ['BRANCH', 'BR', 'BRNCH'], Brg: ['BRIDGE', 'BRG', 'BRDGE'], Bch: ['BEACH', 'BCH'],
  Cmn: ['COMMON', 'CMN'], Crse: ['COURSE', 'CRSE'], Cor: ['CORNER', 'COR'], Frk: ['FORK', 'FRK'], Byp: ['BYPASS', 'BYP', 'BYPA', 'BYPAS', 'BYPS'], Trak: ['TRACK', 'TRAK', 'TRACKS', 'TRK', 'TRKS'],
};
const SUFFIX = new Map();
for (const [abbr, forms] of Object.entries(SUFFIX_FORMS)) {
  for (const f of forms) SUFFIX.set(f, abbr);
}
const TWO_LETTER_SUFFIX = new Map([['CR', 'Cir'], ['BV', 'Blvd'], ['PY', 'Pkwy'], ['TL', 'Trl']]);
const UNIT_DESIGNATOR = /^(APT|APARTMENT|UNIT|STE|SUITE|#|LOT|LT|TRLR|BLDG|RM|ROOM|SPC|SPACE|FL|FLOOR|PH|DEPT)$/;
const UNIT_VALUE = /^[A-Z0-9]+(?:[- ][A-Z0-9]+)*$/;
const TRAILING_UNIT = /^(?=[A-Z0-9-]*\d)[A-Z0-9]+(?:-[A-Z0-9]+)*$|^[A-Z]$/;
const STATE_ZIP = /^([A-Z]{2})(?:\s+(\d{5})(?:-?(\d{4}))?)?$/;
const HOUSE = /^(\d+[A-Z]?|\d+-\d+[A-Z]?|[A-Z]?\d+)$/;
const ROUTE_RE = new RegExp(`^((US|STATE|COUNTY|SR|CR|FM|RM|RR|I|INTERSTATE|OLD|${STATE_CODES}) )*(HIGHWAY|HWY|ROAD|RD|ROUTE|RTE|FM|SR|CR)\\s+\\d+[A-Z]?$`);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

const str = (v) => (v == null ? null : String(v).replace(/\s+/g, ' ').trim() || null);
const zip5 = (v) => {
  const m = /^(\d{5})(?:-?\d{4})?$/.exec(String(v ?? '').trim());
  return m ? m[1] : null;
};
const dorCode = (v) => {
  const s = str(v);
  return s && /^\d{4}$/.test(s) ? s.slice(0, 2) : null;
};
const siteStreet = (a) => {
  const s = str(a.SITE_ADDR);
  return s ? str(s.replace(/^0+(\s+|$)/, '')) : null;
};
const isMask = (v) => {
  const t = str(v);
  if (!t || !MASK_WORD.test(t)) return false;
  // An explicit HCPA mask takes precedence over business names such as LLC or Trust.
  return !MASK_ALLOW.test(t) || /\*{2,}\s*(CONFIDENTIAL|PROTECTED|REDACTED|WITHHELD)\s*\*{2,}/i.test(t);
};
const isConfidentialParcelRow = (a) => [a.OWNER, a.SITE_ADDR, a.ADDR_1, a.ADDR_2, a.CITY].some(isMask);

function strictStringField(obj, field, context) {
  const v = obj[field];
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') {
    throw new Error(`${context}: expected string ${field}, received ${typeof v} (refusing silent numeric coercion)`);
  }
  return v.trim();
}

function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

function slugCapturePart(name) {
  const s = String(name).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
  return s || 'capture';
}

function isValidIsoDate(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

function extractDateFromName(text) {
  if (typeof text !== 'string' || !text) return null;
  const isoMatch = text.match(/\b((?:19|20)\d{2})-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    const iso = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    if (isValidIsoDate(iso)) return iso;
  }
  const mdy4 = text.match(/(?:^|[^0-9])(\d{2})[_-](\d{2})[_-]((?:19|20)\d{2})(?=[^0-9]|$)/);
  if (mdy4) {
    const iso = `${mdy4[3]}-${mdy4[1]}-${mdy4[2]}`;
    if (isValidIsoDate(iso)) return iso;
  }
  return null;
}

function extractDateFromCaptureName(captureName) {
  if (typeof captureName !== 'string' || !captureName) return null;
  const portalMatch = /^sales-(\d{2})-(\d{2})-(\d{4})$/.exec(captureName);
  if (portalMatch) {
    const year = Number(portalMatch[3]);
    const iso = `${portalMatch[3]}-${portalMatch[1]}-${portalMatch[2]}`;
    if (year < 1900 || year > 2099 || !isValidIsoDate(iso)) {
      throw new Error(`Invalid date in sales capture name "${captureName}"`);
    }
    return iso;
  }
  return extractDateFromName(captureName);
}

function resolveSalesFileDate(paramVal, requestUrl, captureName) {
  let explicit = null;
  if (paramVal !== undefined && paramVal !== null) {
    if (!isValidIsoDate(paramVal)) {
      throw new Error('Invalid params.sales_file_date: expected YYYY-MM-DD');
    }
    explicit = paramVal;
  }
  let urlDate = null;
  if (typeof requestUrl === 'string') {
    try {
      urlDate = extractDateFromName(new URL(requestUrl).pathname);
    } catch {
      urlDate = extractDateFromName(requestUrl);
    }
  }
  const captureDate = extractDateFromCaptureName(captureName);
  if (urlDate && captureDate && urlDate !== captureDate) {
    throw new Error(`Conflicting sales_file_date: sales URL indicates ${urlDate} but sales capture name indicates ${captureDate}`);
  }
  const inferred = urlDate ?? captureDate ?? null;
  if (explicit && inferred && explicit !== inferred) {
    const sourceLabel = urlDate ? 'sales URL' : 'sales capture name';
    throw new Error(`Conflicting sales_file_date: params specify ${explicit} but ${sourceLabel} indicates ${inferred}`);
  }
  return explicit ?? inferred ?? null;
}

function cleanAddr(s) {
  return s.toUpperCase().replace(/[.]/g, '').replace(/\s+/g, ' ').trim();
}
const suffixAt = (toks, i, twoLetter) => SUFFIX.has(toks[i])
  || (twoLetter && TWO_LETTER_SUFFIX.has(toks[i]) && i === toks.length - 1 && !/^\d+$/.test(toks[i - 1])
    && SUFFIX.get(toks[i - 1]) !== TWO_LETTER_SUFFIX.get(toks[i]));
const suffixOf = (t) => SUFFIX.get(t) ?? TWO_LETTER_SUFFIX.get(t);

function splitLine(text, hint) {
  const parts = cleanAddr(text).split(',').map((p) => p.trim()).filter(Boolean);
  const out = { street: parts[0] ?? '', city: null, state: null, zip: null, zip4: null, unit: null };
  if (parts.length >= 3 && /^#?[0-9][0-9A-Z-]{0,5}$/.test(parts[1])) {
    out.unit = parts[1].replace(/^#/, '');
    parts.splice(1, 1);
  }
  if (parts.length < 2) {
    if (hint?.city && hint?.state && out.street) {
      const hc = cleanAddr(String(hint.city));
      const hs = cleanAddr(String(hint.state));
      if (hc && /^[A-Z]{2}$/.test(hs)) {
        const esc = hc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const hm = out.street.match(new RegExp(`^(.+?)\\s+${esc}\\s+${hs}(?:\\s+(\\d{5})(?:-?(\\d{4}))?)?$`));
        if (hm) {
          out.street = hm[1].trim();
          out.city = hc;
          out.state = hs;
          out.zip = hm[2] ?? null;
          out.zip4 = hm[3] && hm[3] !== '0000' ? hm[3] : null;
        }
      }
    }
    return out;
  }
  const last = parts[parts.length - 1];
  const cz = last.match(/^([A-Z][A-Z\s\-']*?)\s+(\d{5})(?:-?(\d{4}))?$/);
  if (cz && !/(^|\s)[A-Z]{2}$/.test(cz[1].trim())) {
    out.city = cz[1].trim();
    out.zip = cz[2];
    out.zip4 = cz[3] && cz[3] !== '0000' ? cz[3] : null;
    return out;
  }
  const m = last.match(/^(.*?)\s*\b([A-Z]{2})(?:\s+(\d{5})(?:-?(\d{4}))?)?$/);
  if (m && STATE_ZIP.test(`${m[2]}${m[3] ? ' ' + m[3] : ''}`)) {
    out.state = m[2];
    out.zip = m[3] ?? null;
    out.zip4 = m[4] && m[4] !== '0000' ? m[4] : null;
    if (m[1]) out.city = m[1].trim();
    else if (parts.length >= 3) out.city = parts[parts.length - 2];
  } else if (parts.length >= 2) {
    out.city = last;
  }
  return out;
}

function parseStreetFields(text, hint, twoLetter) {
  if (!text || !String(text).trim() || /[()]/.test(String(text))) return null;
  const line = splitLine(String(text), hint);
  let toks = line.street.replace(/'/g, '').replace(/\bU S\b/g, 'US').split(' ').filter(Boolean);
  if (!toks.length || !HOUSE.test(toks[0]) || /^0+$/.test(toks[0])) return null;
  let number = toks.shift();
  if (toks[0] && /^\d\/\d$/.test(toks[0])) number += ' ' + toks.shift();

  let unit = line.unit;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.startsWith('#') && t.length > 1) { unit = t.slice(1); toks = toks.slice(0, i); break; }
    if (UNIT_DESIGNATOR.test(t) && i + 1 < toks.length && i > 0) {
      unit = toks.slice(i + 1).join(' ').replace(/^#/, '');
      toks = toks.slice(0, i);
      break;
    }
  }

  let pre = null;
  const d0 = DIR_WORDS[toks[0]] ?? toks[0];
  const dirIsName = toks[0] in DIR_WORDS && suffixAt(toks, 1, twoLetter) && !toks.slice(2).some((_, j) => suffixAt(toks, j + 2, twoLetter));
  if (DIRS.has(d0) && toks.length >= 2 && !dirIsName) { pre = d0; toks.shift(); }

  const lastTok = DIR_WORDS[toks[toks.length - 1]] ?? toks[toks.length - 1];
  const routeToks = toks.length >= 2 && DIRS.has(lastTok) ? toks.slice(0, -1) : toks;
  const isRoute = ROUTE_RE.test(routeToks.join(' '));

  let sIdx = -1;
  if (!isRoute) for (let i = toks.length - 1; i >= 1; i--) if (suffixAt(toks, i, twoLetter)) { sIdx = i; break; }
  let suffix = null;
  let post = null;
  let nameToks = toks;
  if (sIdx >= 1) {
    suffix = suffixOf(toks[sIdx]);
    nameToks = toks.slice(0, sIdx);
    let rest = toks.slice(sIdx + 1);
    const r0 = DIR_WORDS[rest[0]] ?? rest[0];
    if (rest.length && DIRS.has(r0)) { post = r0; rest = rest.slice(1); }
    if (rest.length && line.city && rest.join(' ') === line.city) rest = [];
    if (rest.length === 1 && UNIT_DESIGNATOR.test(rest[0])) rest = [];
    if (rest.length && !unit) {
      if (rest.length !== 1 || !TRAILING_UNIT.test(rest[0])) return null;
      unit = rest[0];
    } else if (rest.length && rest.join(' ') !== unit) return null;
  } else {
    const last = DIR_WORDS[toks[toks.length - 1]] ?? toks[toks.length - 1];
    if (toks.length >= 2 && DIRS.has(last)) { post = last; nameToks = toks.slice(0, -1); }
  }
  if (!nameToks.length || (unit != null && !UNIT_VALUE.test(unit))) return null;
  const name = nameToks.join(' ');
  if (/\b(E|N|NE|NW|S|SE|SW|W)\b/.test(name)) return null;
  if (line.city && !/^[A-Z\s\-']+$/.test(line.city)) return null;
  if (line.state && !/^[A-Z]{2}$/.test(line.state)) return null;
  if (line.zip && !/^\d{5}$/.test(line.zip)) return null;
  if (line.zip4 && !/^\d{4}$/.test(line.zip4)) return null;
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    postal_code: line.zip,
  };
}

function parseStreetKey(text, hint) {
  return parseStreetFields(text, hint, false) ?? parseStreetFields(text, hint, true);
}

function homeKey(a) {
  const code = dorCode(a.DOR_C);
  const propType = (code && TYPE[code]) || 'LandParcel';
  if (NOT_A_HOME.has(propType)) return null;
  const street = siteStreet(a);
  if (!street || !/^\d/.test(street)) return null;
  const f = parseStreetKey(street, { city: str(a.SITE_CITY), state: 'FL' });
  if (!f) return null;
  const zip = f.postal_code || zip5(a.SITE_ZIP) || '';
  return [f.street_number, f.street_pre_directional_text, f.street_name, f.street_suffix_type, f.street_post_directional_text, zip].map((x) => x ?? '').join('|');
}

function plainOwnerTokens(raw) {
  const t = str(raw);
  const up = t ? t.toUpperCase() : null;
  if (!up || up.includes(',') || ORG.test(up)) return null;
  const toks = up.split(/\s*[&;+]\s*|\s+AND\s+/)[0].replace(NOISE, ' ').replace(/[.]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  return toks.length >= 2 && toks.every((x) => NAME_TOKEN.test(x)) ? toks : null;
}

function recordStyleEvidence(raw, ev) {
  const t = str(raw);
  const up = t ? t.toUpperCase() : null;
  if (!up || ORG.test(up)) return;
  if (/^[A-Z][A-Z '\-]*,\s*[A-Z]/.test(up)) { ev.comma += 1; return; }
  const k = plainOwnerTokens(raw);
  if (!k) return;
  ev.plain += 1;
  if (GIVEN.has(k[0])) ev.given_first += 1;
  if (GIVEN.has(k[1])) ev.given_second += 1;
}

function computeNameStyle(ev) {
  return { comma: ev.comma > ev.plain, order: ev.given_first > ev.given_second * 2 ? 'FIRST LAST' : 'LAST FIRST' };
}

function readLatin1(bytes, start, end) {
  let out = '';
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function u16LE(buf, off) {
  return buf[off] | (buf[off + 1] << 8);
}

function u32LE(buf, off) {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

function concatBytes(a, b) {
  if (!a.length) return b;
  if (!b.length) return a;
  const merged = new Uint8Array(a.length + b.length);
  merged.set(a, 0);
  merged.set(b, a.length);
  return merged;
}

// Stream dBASE III records from a nested ZIP member via tools.openChunks.
// Handles arbitrary chunk boundaries (including headers and records straddling multiple chunks),
// skips deleted records (0x2a), rejects corrupt flags/headers and truncated feeds, and yields
// exact 0-based record index and byte offset/length locators.
function* streamDbfRecords(chunkReader, label, stats) {
  let pending = new Uint8Array(0);
  let headerParsed = false;
  let recordCount = 0;
  let headerLength = 0;
  let recordLength = 0;
  let fields = null;
  let seen = 0;

  for (const chunk of chunkReader) {
    const bytes = chunk.bytes;
    if (!bytes || !bytes.length) continue;
    pending = concatBytes(pending, bytes);

    if (!headerParsed) {
      if (pending.length < 32) continue;
      const version = pending[0];
      if (!VALID_DBF_VERSIONS.has(version)) {
        throw new Error(`${label}: invalid dBASE version byte 0x${version.toString(16)}`);
      }
      recordCount = u32LE(pending, 4);
      headerLength = u16LE(pending, 8);
      recordLength = u16LE(pending, 10);
      if (recordCount < 1) {
        throw new Error(`${label}: required DBF feed declares 0 records`);
      }
      if (headerLength < 65) {
        throw new Error(`${label}: corrupt DBF header length ${headerLength}`);
      }
      if (recordLength < 2) {
        throw new Error(`${label}: corrupt DBF record length ${recordLength}`);
      }
      if (pending.length < headerLength) continue;

      fields = [];
      const seenNames = new Set();
      let foundTerminator = false;
      let fieldLenSum = 0;
      let p = 32;
      while (p < headerLength) {
        if (pending[p] === 0x0d) {
          foundTerminator = true;
          break;
        }
        if (p + 32 > headerLength) {
          throw new Error(`${label}: truncated DBF field descriptor at byte ${p}`);
        }
        let nameEnd = p;
        while (nameEnd < p + 11 && pending[nameEnd] !== 0) nameEnd += 1;
        const name = readLatin1(pending, p, nameEnd).trim();
        const len = pending[p + 16];
        if (!name || seenNames.has(name)) {
          throw new Error(`${label}: invalid or duplicate DBF field name "${name}"`);
        }
        if (len < 1) {
          throw new Error(`${label}: invalid DBF field "${name}" length ${len}`);
        }
        seenNames.add(name);
        fields.push({ name, len });
        fieldLenSum += len;
        p += 32;
      }
      if (!foundTerminator) {
        throw new Error(`${label}: missing 0x0d terminator in DBF header`);
      }
      if (!fields.length) {
        throw new Error(`${label}: DBF header declares 0 fields`);
      }
      if (1 + fieldLenSum !== recordLength) {
        throw new Error(`${label}: DBF record length mismatch (header=${recordLength}, 1+fields=${1 + fieldLenSum})`);
      }
      for (const reqField of REQUIRED_DBF_FIELDS) {
        if (!seenNames.has(reqField)) {
          throw new Error(`${label}: DBF missing required HCPA sales column "${reqField}"`);
        }
      }

      pending = headerLength < pending.length ? new Uint8Array(pending.subarray(headerLength)) : new Uint8Array(0);
      headerParsed = true;
    }

    let pos = 0;
    while (seen < recordCount && pos + recordLength <= pending.length) {
      const recordIndex = seen;
      const byteOffset = headerLength + recordIndex * recordLength;
      const flag = pending[pos];
      if (flag === 0x1a) {
        throw new Error(`${label}: truncated DBF — premature EOF marker (0x1a) at record ${recordIndex} of ${recordCount}`);
      }
      if (flag !== 0x20 && flag !== 0x2a) {
        throw new Error(`${label}: corrupt DBF delete flag 0x${flag.toString(16)} at record ${recordIndex} (byte offset ${byteOffset})`);
      }
      seen += 1;
      if (flag === 0x2a) {
        stats.sales_dbf_deleted_skipped += 1;
        pos += recordLength;
        continue;
      }
      const row = {};
      let fPos = pos + 1;
      for (let i = 0; i < fields.length; i++) {
        const f = fields[i];
        row[f.name] = readLatin1(pending, fPos, fPos + f.len).trim();
        fPos += f.len;
      }
      pos += recordLength;
      yield { recordIndex, byteOffset, byteLength: recordLength, row };
    }

    if (pos > 0) {
      pending = pos < pending.length ? new Uint8Array(pending.subarray(pos)) : new Uint8Array(0);
    }
    if (seen === recordCount && pending.length > 0) {
      if (pending[0] !== 0x1a) {
        throw new Error(`${label}: unexpected trailing non-EOF byte 0x${pending[0].toString(16)} after ${recordCount} DBF records`);
      }
      for (let k = 1; k < pending.length; k++) {
        if (pending[k] !== 0x00 && pending[k] !== 0x1a) {
          throw new Error(`${label}: unexpected trailing byte 0x${pending[k].toString(16)} after DBF EOF marker`);
        }
      }
      pending = new Uint8Array([0x1a]);
    }
  }

  if (!headerParsed) {
    throw new Error(`${label}: truncated or empty DBF header`);
  }
  if (seen < recordCount) {
    throw new Error(`${label}: truncated DBF — read ${seen} of ${recordCount} declared records`);
  }
}

function validateVerificationIds(raw) {
  if (raw === undefined) {
    return null;
  }
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_VERIFICATION_IDS) {
    throw new Error(`Invalid params.verification_ids: expected array of 1..${MAX_VERIFICATION_IDS} unique 10-digit string FOLIOs`);
  }
  const seen = new Set();
  for (let i = 0; i < raw.length; i++) {
    const id = raw[i];
    if (typeof id !== 'string' || !VERIFICATION_ID_RE.test(id)) {
      throw new Error(`Invalid params.verification_ids[${i}]: expected exact 10-digit string FOLIO (no trimming or number coercion)`);
    }
    if (seen.has(id)) {
      throw new Error('Invalid params.verification_ids: duplicate FOLIO entries are not allowed');
    }
    seen.add(id);
  }
  return seen;
}

function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function extractArcgisRequestMeta(request, sourceId, captureName, verificationSet) {
  if (request.method !== undefined && request.method !== 'GET') {
    throw new Error(`Source "${sourceId}" capture "${captureName}" must use GET request provenance (found "${request.method}")`);
  }
  if (request.body !== undefined || request.json !== undefined) {
    throw new Error(`Source "${sourceId}" capture "${captureName}" must not carry a request body in ArcGIS GET provenance`);
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    throw new Error(`Source "${sourceId}" capture "${captureName}" has invalid originating request.url`);
  }
  const wheres = [];
  const orderBys = [];
  const recordCounts = [];
  const collectParam = (lk, v) => {
    if (lk === 'where') wheres.push(v);
    else if (lk === 'orderbyfields') orderBys.push(v);
    else if (lk === 'resultrecordcount') recordCounts.push(v);
  };
  for (const [k, v] of parsedUrl.searchParams.entries()) {
    const lk = k.toLowerCase();
    if (!ALLOWED_ARCGIS_QUERY_KEYS.has(lk)) {
      throw new Error(`Source "${sourceId}" capture "${captureName}" has unsupported query parameter "${k}" in ArcGIS request provenance`);
    }
    collectParam(lk, v);
  }
  if (request.multiValueQueryString !== undefined) {
    if (!isPlainObject(request.multiValueQueryString)) {
      throw new Error(`Source "${sourceId}" capture "${captureName}" has invalid request.multiValueQueryString`);
    }
    for (const [k, vals] of Object.entries(request.multiValueQueryString)) {
      const lk = k.toLowerCase();
      if (!ALLOWED_ARCGIS_QUERY_KEYS.has(lk)) {
        throw new Error(`Source "${sourceId}" capture "${captureName}" has unsupported query parameter "${k}" in ArcGIS request provenance`);
      }
      if (lk !== 'where' && (verificationSet === null || (lk !== 'orderbyfields' && lk !== 'resultrecordcount'))) {
        continue;
      }
      if (!Array.isArray(vals)) {
        throw new Error(`Source "${sourceId}" capture "${captureName}" has non-array ${k} query parameter`);
      }
      for (const v of vals) {
        if (typeof v !== 'string') {
          throw new Error(`Source "${sourceId}" capture "${captureName}" has non-string ${k} query parameter`);
        }
        collectParam(lk, v);
      }
    }
  }
  if (wheres.length !== 1) {
    throw new Error(`Source "${sourceId}" capture "${captureName}" must declare exactly one SQL where clause in request provenance (found ${wheres.length})`);
  }
  let resultRecordCount = null;
  if (verificationSet !== null) {
    if (orderBys.length > 1) {
      throw new Error(`Source "${sourceId}" capture "${captureName}" declares multiple orderByFields parameters in verification subset provenance`);
    }
    if (orderBys.length === 1 && !/^OBJECTID\s+ASC$/i.test(orderBys[0].trim())) {
      throw new Error(`Source "${sourceId}" capture "${captureName}" must order by "OBJECTID ASC" in verification subset provenance (found "${orderBys[0]}")`);
    }
    if (recordCounts.length > 1) {
      throw new Error(`Source "${sourceId}" capture "${captureName}" declares multiple resultRecordCount parameters in verification subset provenance`);
    }
    if (recordCounts.length === 1) {
      if (!/^[1-9][0-9]*$/.test(recordCounts[0])) {
        throw new Error(`Source "${sourceId}" capture "${captureName}" has invalid resultRecordCount "${recordCounts[0]}" in verification subset provenance`);
      }
      resultRecordCount = Number(recordCounts[0]);
      if (!Number.isSafeInteger(resultRecordCount)) {
        throw new Error(`Source "${sourceId}" capture "${captureName}" has out-of-range resultRecordCount in verification subset provenance`);
      }
    }
  }
  return { where: wheres[0], resultRecordCount };
}

function parseArcgisWhereScope(where, sourceId, captureName) {
  if (where === '1=1') {
    return { mode: 'full', afterOid: null, ids: null };
  }
  const fullPageMatch = FULL_PAGE_WHERE_RE.exec(where);
  if (fullPageMatch) {
    const afterOid = Number(fullPageMatch[1]);
    if (!Number.isSafeInteger(afterOid)) {
      throw new Error(`Source "${sourceId}" capture "${captureName}" has invalid OBJECTID cursor in SQL where provenance`);
    }
    return { mode: 'full', afterOid, ids: null };
  }
  const subsetMatch = SUBSET_WHERE_RE.exec(where);
  if (subsetMatch) {
    const tokens = subsetMatch[1].split(',');
    if (tokens.length < 1 || tokens.length > MAX_VERIFICATION_IDS) {
      throw new Error(`Source "${sourceId}" capture "${captureName}" has out-of-range FOLIO IN (...) SQL provenance`);
    }
    const ids = new Set();
    for (const tok of tokens) {
      const qm = QUOTED_FOLIO_RE.exec(tok);
      if (!qm || ids.has(qm[1])) {
        throw new Error(`Source "${sourceId}" capture "${captureName}" has malformed or duplicate FOLIO in SQL where provenance`);
      }
      ids.add(qm[1]);
    }
    let afterOid = null;
    if (subsetMatch[2] !== undefined) {
      afterOid = Number(subsetMatch[2]);
      if (!Number.isSafeInteger(afterOid)) {
        throw new Error(`Source "${sourceId}" capture "${captureName}" has invalid OBJECTID cursor in subset SQL where provenance`);
      }
    }
    return { mode: 'subset', afterOid, ids };
  }
  throw new Error(`Source "${sourceId}" capture "${captureName}" has unsupported SQL where clause in request provenance`);
}

function compareByKeysetCursor(a, b) {
  if (a.scope.afterOid === null && b.scope.afterOid === null) return 0;
  if (a.scope.afterOid === null) return -1;
  if (b.scope.afterOid === null) return 1;
  return a.scope.afterOid - b.scope.afterOid;
}

function verifyKeysetChain(caps, sourceId, verificationSet) {
  const ordered = caps.slice().sort(compareByKeysetCursor);
  if (ordered.length === 0 || ordered[0].scope.afterOid !== null) {
    throw new Error(`Source "${sourceId}" is missing initial keyset page (truncated pagination)`);
  }
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const cur = ordered[i];
    if (cur.scope.afterOid === null) {
      throw new Error(`Source "${sourceId}" contains duplicate initial keyset pages`);
    }
    if (cur.scope.afterOid === prev.scope.afterOid) {
      throw new Error(`Source "${sourceId}" contains duplicate keyset cursor OBJECTID > ${cur.scope.afterOid} at capture "${cur.capture.name}"`);
    }
    if (prev.maxOid === null || cur.scope.afterOid !== prev.maxOid) {
      throw new Error(`Source "${sourceId}" has non-contiguous keyset pagination at capture "${cur.capture.name}" (truncated or mismatched selection)`);
    }
    if (verificationSet !== null) {
      if (prev.exceededTransferLimit !== true) {
        throw new Error(`Source "${sourceId}" has inconsistent continuation marker: non-final page "${prev.capture.name}" did not set exceededTransferLimit=true before "${cur.capture.name}"`);
      }
      if (cur.minOid === null || cur.minOid <= cur.scope.afterOid) {
        throw new Error(`Source "${sourceId}" capture "${cur.capture.name}" has out-of-bounds OBJECTID cursor range after OBJECTID > ${cur.scope.afterOid}`);
      }
    }
  }
  if (verificationSet !== null) {
    const last = ordered[ordered.length - 1];
    if (last.rowCount === 0 || last.minOid === null || last.maxOid === null) {
      throw new Error(`Source "${sourceId}" final keyset page "${last.capture.name}" contains 0 features`);
    }
    if (last.exceededTransferLimit === true) {
      throw new Error(`Source "${sourceId}" is truncated: final keyset page "${last.capture.name}" reports exceededTransferLimit=true (missing subsequent page)`);
    }
  }
}

function collectArcgisCaptures(sources, sourceId, verificationSet) {
  const inputs = sources[sourceId];
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error(`Source "${sourceId}" requires at least one prepared archive`);
  }
  const caps = [];
  const usedSlugs = new Set();
  const seenRequests = new Set();
  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i];
    if (!Array.isArray(inp.captures) || inp.captures.length === 0) {
      throw new Error(`Source "${sourceId}" archive "${inp.key}" contains no captures`);
    }
    for (const cap of inp.captures) {
      if (!cap.request || typeof cap.request.url !== 'string') {
        throw new Error(`Source "${sourceId}" capture "${cap.name}" is missing a valid originating request`);
      }
      const reqSig = canonicalJson(cap.request);
      if (seenRequests.has(reqSig)) {
        throw new Error(`Source "${sourceId}" has duplicate page request across captures (${cap.name})`);
      }
      seenRequests.add(reqSig);

      const { where, resultRecordCount } = extractArcgisRequestMeta(cap.request, sourceId, cap.name, verificationSet);
      const scope = parseArcgisWhereScope(where, sourceId, cap.name);
      if (verificationSet === null) {
        if (scope.mode !== 'full') {
          throw new Error(`Source "${sourceId}" capture "${cap.name}" carries a verification-subset SQL filter, but params.verification_ids was not provided (refusing mixed scope or treating subset as county-wide)`);
        }
      } else {
        if (scope.mode !== 'subset') {
          throw new Error(`Source "${sourceId}" capture "${cap.name}" carries a full-county SQL filter, but params.verification_ids requires an exact verification subset (refusing mixed scope)`);
        }
        if (!setsEqual(scope.ids, verificationSet)) {
          throw new Error(`Source "${sourceId}" capture "${cap.name}" SQL FOLIO filter does not match requested params.verification_ids (refusing mismatched or mixed scope)`);
        }
      }

      const baseSlug = slugCapturePart(cap.name);
      let slug = baseSlug;
      if (usedSlugs.has(slug)) {
        slug = `in${i}-${baseSlug}`;
        let suffix = 2;
        while (usedSlugs.has(slug)) {
          slug = `in${i}-${baseSlug}-${suffix++}`;
        }
      }
      usedSlugs.add(slug);
      caps.push({
        input: inp,
        capture: cap,
        slug,
        scope,
        resultRecordCount,
        minOid: null,
        maxOid: null,
        rowCount: 0,
        exceededTransferLimit: undefined,
      });
    }
  }
  if (verificationSet !== null) {
    caps.sort(compareByKeysetCursor);
  }
  return caps;
}

function parseArcgisPage(capInfo, sourceId, tools, verificationSet) {
  const cap = capInfo.capture;
  const isGzip = (typeof cap.path === 'string' && /\.gz$/i.test(cap.path))
    || cap.content_type === 'application/gzip'
    || cap.content_type === 'application/x-gzip';
  let text;
  try {
    text = tools.readText(cap, { encoding: 'utf8', gunzip: isGzip });
  } catch (err) {
    throw new Error(`${sourceId}/${cap.name}: failed reading capture (${err?.message ?? err})`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`${sourceId}/${cap.name}: corrupt JSON page (${err?.message ?? err})`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`${sourceId}/${cap.name}: expected JSON object`);
  }
  if (parsed.error) {
    throw new Error(`${sourceId}/${cap.name}: ArcGIS error response ${JSON.stringify(parsed.error)}`);
  }
  if (!Array.isArray(parsed.features)) {
    throw new Error(`${sourceId}/${cap.name}: missing features array`);
  }
  const hasTransferFlag = Object.prototype.hasOwnProperty.call(parsed, 'exceededTransferLimit')
    && parsed.exceededTransferLimit !== undefined;
  if (verificationSet !== null) {
    if (hasTransferFlag && typeof parsed.exceededTransferLimit !== 'boolean') {
      throw new Error(`${sourceId}/${cap.name}: invalid exceededTransferLimit (${JSON.stringify(parsed.exceededTransferLimit)}) in verification subset mode`);
    }
    if (parsed.objectIdFieldName !== undefined && parsed.objectIdFieldName !== 'OBJECTID') {
      throw new Error(`${sourceId}/${cap.name}: expected objectIdFieldName "OBJECTID" in verification subset mode (found ${JSON.stringify(parsed.objectIdFieldName)})`);
    }
    if (parsed.features.length === 0) {
      throw new Error(`${sourceId}/${cap.name}: empty page (0 features) is not allowed in verification subset mode`);
    }
    if (capInfo.resultRecordCount !== null && parsed.features.length > capInfo.resultRecordCount) {
      throw new Error(`${sourceId}/${cap.name}: received ${parsed.features.length} features exceeding requested resultRecordCount ${capInfo.resultRecordCount}`);
    }
  }
  const oidField = typeof parsed.objectIdFieldName === 'string' && parsed.objectIdFieldName ? parsed.objectIdFieldName : 'OBJECTID';
  capInfo.exceededTransferLimit = hasTransferFlag ? parsed.exceededTransferLimit : undefined;
  capInfo.rowCount = parsed.features.length;
  return { features: parsed.features, oidField };
}

function validateAndTrackRowOid(capInfo, oid, oidField, ri, sourceId, seenOids, duplicateLabel, prevPageOid, verificationSet) {
  const { capture } = capInfo;
  if (!Number.isSafeInteger(oid) || (verificationSet !== null && oid < 0)) {
    throw new Error(`${sourceId}/${capture.name} feature[${ri}]: invalid ${oidField}`);
  }
  if (seenOids.has(oid)) {
    throw new Error(`${sourceId}: duplicate ${oidField} ${oid} across ${duplicateLabel} pages`);
  }
  seenOids.add(oid);
  if (capInfo.scope.afterOid !== null && oid <= capInfo.scope.afterOid) {
    throw new Error(`${sourceId}/${capture.name} feature[${ri}]: ${oidField} ${oid} does not satisfy keyset predicate OBJECTID > ${capInfo.scope.afterOid}`);
  }
  if (verificationSet !== null && prevPageOid !== null && oid <= prevPageOid) {
    throw new Error(`${sourceId}/${capture.name} feature[${ri}]: out-of-order ${oidField} ${oid} after ${prevPageOid} in verification subset mode`);
  }
  if (capInfo.minOid === null || oid < capInfo.minOid) {
    capInfo.minOid = oid;
  }
  if (capInfo.maxOid === null || oid > capInfo.maxOid) {
    capInfo.maxOid = oid;
  }
  return oid;
}

function getSalesCaptureAndMember(sources, tools) {
  const inputs = sources[SOURCE_SALES];
  if (!Array.isArray(inputs) || inputs.length !== 1) {
    throw new Error(`Source "${SOURCE_SALES}" requires exactly one prepared bulk archive (received ${Array.isArray(inputs) ? inputs.length : 0})`);
  }
  const inp = inputs[0];
  if (!Array.isArray(inp.captures) || inp.captures.length !== 1) {
    throw new Error(`Source "${SOURCE_SALES}" archive "${inp.key}" requires exactly one bulk capture (received ${Array.isArray(inp.captures) ? inp.captures.length : 0})`);
  }
  const cap = inp.captures[0];
  if (!cap.request || typeof cap.request.url !== 'string') {
    throw new Error(`Source "${SOURCE_SALES}" capture "${cap.name}" is missing a valid originating request`);
  }
  const members = tools.listZipMembers(cap).filter((m) => !m.is_dir);
  const dbfMembers = members.filter((m) => /(^|\/)allsales\.dbf$/i.test(m.name));
  if (dbfMembers.length !== 1) {
    throw new Error(`Source "${SOURCE_SALES}" capture "${cap.name}" must contain exactly one allsales.dbf member (found ${dbfMembers.length})`);
  }
  return { input: inp, capture: cap, member: dbfMembers[0].name };
}

export async function assemble({ sources, params, emit, tools }) {
  if (params !== undefined && params !== null && !isPlainObject(params)) {
    throw new Error('params must be a JSON object');
  }
  const safeParams = params || {};
  for (const key of Object.keys(safeParams)) {
    if (!ALLOWED_PARAMS.has(key)) {
      throw new Error(`Unknown assemble parameter "${key}"`);
    }
  }
  let explicitTaxYear = null;
  if (safeParams.tax_year !== undefined && safeParams.tax_year !== null) {
    if (!Number.isInteger(safeParams.tax_year) || safeParams.tax_year < 1900 || safeParams.tax_year > 2100) {
      throw new Error('Invalid params.tax_year: expected 4-digit integer year (1900..2100)');
    }
    explicitTaxYear = safeParams.tax_year;
  }
  let buckets = DEFAULT_BUCKETS;
  if (safeParams.buckets !== undefined && safeParams.buckets !== null) {
    if (!Number.isInteger(safeParams.buckets) || safeParams.buckets < 1 || safeParams.buckets > 1024) {
      throw new Error('Invalid params.buckets: expected integer in 1..1024');
    }
    buckets = safeParams.buckets;
  }
  let chunkBytes = DEFAULT_CHUNK_BYTES;
  if (safeParams.chunk_bytes !== undefined && safeParams.chunk_bytes !== null) {
    if (!Number.isInteger(safeParams.chunk_bytes) || safeParams.chunk_bytes < 1 || safeParams.chunk_bytes > 4 * 1024 * 1024) {
      throw new Error('Invalid params.chunk_bytes: expected integer in 1..4194304');
    }
    chunkBytes = safeParams.chunk_bytes;
  }
  const verificationSet = validateVerificationIds(safeParams.verification_ids);

  const parcelCaps = collectArcgisCaptures(sources, SOURCE_PARCELS, verificationSet);
  const ownerCaps = collectArcgisCaptures(sources, SOURCE_OWNERS, verificationSet);
  const exemptionCaps = collectArcgisCaptures(sources, SOURCE_EXEMPTIONS, verificationSet);
  const salesSrc = getSalesCaptureAndMember(sources, tools);

  // Reject identical archive SHA-256 accidentally supplied for two different sources.
  const archiveShaSource = new Map();
  for (const sid of [SOURCE_PARCELS, SOURCE_OWNERS, SOURCE_EXEMPTIONS, SOURCE_SALES]) {
    for (const inp of sources[sid]) {
      const prev = archiveShaSource.get(inp.sha256);
      if (prev && prev !== sid) {
        throw new Error(`Sources "${prev}" and "${sid}" reference the same input archive (${inp.sha256})`);
      }
      archiveShaSource.set(inp.sha256, sid);
    }
  }

  const salesFileDate = resolveSalesFileDate(
    safeParams.sales_file_date,
    salesSrc.capture.request.url,
    salesSrc.capture.name,
  );

  const stats = {
    tax_year: null,
    sales_file_date: salesFileDate,
    layer0_rows: 0,
    layer0_public_parcels: 0,
    confidential_parcels_omitted: 0,
    confidential_blank_strap_omitted: 0,
    confidential_masked_omitted: 0,
    confidential_owner_omitted: 0,
    owners_rows: 0,
    owners_confidential_omitted: 0,
    owners_rows_without_parcel: 0,
    exemptions_rows: 0,
    exemptions_confidential_omitted: 0,
    exemptions_rows_without_parcel: 0,
    sales_records: 0,
    sales_dbf_deleted_skipped: 0,
    sales_confidential_omitted: 0,
    sales_records_without_parcel: 0,
    multi_home_street_addresses: 0,
    emitted: 0,
  };

  const store = tools.createSpillStore({ buckets });
  try {
    // Pass 1: stream hcpa_parcels (layer 0 anchor) page-by-page.
    // Build FOLIO -> STRAP bridge, STRAP -> FOLIO lookup, confidentiality sets, and
    // home counts per normalized street address; spill public parcel rows to disk.
    // Note: in verification_ids subset mode, homesByStreet observes only parcels within the
    // requested subset (not county-wide siblings sharing the same street address).
    const folioToStrap = new Map();
    const strapToFolio = new Map();
    const confidentialFolios = new Set();
    const confidentialStraps = new Set();
    const homesByStreet = new Map();
    const seenParcelOids = new Set();
    const seenRequestedParcelFolios = verificationSet ? new Set() : null;

    for (let ci = 0; ci < parcelCaps.length; ci++) {
      const capInfo = parcelCaps[ci];
      const { capture } = capInfo;
      const { features, oidField } = parseArcgisPage(capInfo, SOURCE_PARCELS, tools, verificationSet);
      let prevPageOid = null;
      for (let ri = 0; ri < features.length; ri++) {
        const attrs = features[ri]?.attributes;
        if (!isPlainObject(attrs)) {
          throw new Error(`${SOURCE_PARCELS}/${capture.name} feature[${ri}]: missing attributes object`);
        }
        prevPageOid = validateAndTrackRowOid(
          capInfo, attrs[oidField], oidField, ri, SOURCE_PARCELS, seenParcelOids, 'parcel', prevPageOid, verificationSet,
        );
        stats.layer0_rows += 1;

        const ctx = `${SOURCE_PARCELS}/${capture.name} feature[${ri}]`;
        if (!Object.prototype.hasOwnProperty.call(attrs, 'STRAP') || !Object.prototype.hasOwnProperty.call(attrs, 'FOLIO')) {
          throw new Error(`${ctx}: missing expected layer 0 parcel columns (STRAP/FOLIO); wrong source feed?`);
        }
        const strap = strictStringField(attrs, 'STRAP', ctx);
        const folio = strictStringField(attrs, 'FOLIO', ctx);
        if (verificationSet !== null) {
          if (attrs.FOLIO !== folio || !verificationSet.has(attrs.FOLIO)) {
            throw new Error(`${ctx}: FOLIO is outside requested params.verification_ids`);
          }
          seenRequestedParcelFolios.add(attrs.FOLIO);
        }

        if (!strap) {
          if (folio && folioToStrap.has(folio)) {
            throw new Error(`Conflicting FOLIO "${folio}": appears on both public STRAP "${folioToStrap.get(folio)}" and confidential blank-STRAP row`);
          }
          if (folio) confidentialFolios.add(folio);
          stats.confidential_blank_strap_omitted += 1;
          stats.confidential_parcels_omitted += 1;
          continue;
        }

        if (strapToFolio.has(strap) || confidentialStraps.has(strap)) {
          throw new Error(`Duplicate or conflicting STRAP "${strap}" in ${SOURCE_PARCELS} (${ctx})`);
        }

        if (isConfidentialParcelRow(attrs)) {
          if (folio && folioToStrap.has(folio)) {
            throw new Error(`Conflicting FOLIO "${folio}": appears on both public STRAP "${folioToStrap.get(folio)}" and confidential STRAP "${strap}"`);
          }
          confidentialStraps.add(strap);
          if (folio) confidentialFolios.add(folio);
          stats.confidential_masked_omitted += 1;
          stats.confidential_parcels_omitted += 1;
          continue;
        }

        if (folio) {
          if (confidentialFolios.has(folio)) {
            throw new Error(`Conflicting FOLIO "${folio}": appears on both confidential and public STRAP "${strap}"`);
          }
          const existingStrap = folioToStrap.get(folio);
          if (existingStrap !== undefined && existingStrap !== strap) {
            throw new Error(`Ambiguous FOLIO -> STRAP bridge: FOLIO "${folio}" maps to multiple STRAPs ("${existingStrap}" and "${strap}")`);
          }
          folioToStrap.set(folio, strap);
        }
        strapToFolio.set(strap, folio);
        stats.layer0_public_parcels += 1;

        const hk = homeKey(attrs);
        if (hk) homesByStreet.set(hk, (homesByStreet.get(hk) ?? 0) + 1);

        store.put(strap, { k: 'p', c: ci, r: ri, a: attrs });
      }
    }
    seenParcelOids.clear();

    if (stats.layer0_rows === 0) {
      throw new Error(`${SOURCE_PARCELS}: required bulk feed contains 0 features`);
    }
    verifyKeysetChain(parcelCaps, SOURCE_PARCELS, verificationSet);
    if (verificationSet !== null && seenRequestedParcelFolios.size !== verificationSet.size) {
      throw new Error(`${SOURCE_PARCELS}: incomplete verification subset — observed ${seenRequestedParcelFolios.size} of ${verificationSet.size} requested FOLIO anchors`);
    }
    if (stats.layer0_public_parcels === 0) {
      throw new Error(`${SOURCE_PARCELS}: required bulk feed contains 0 public non-confidential parcels`);
    }

    // Prune street home counts to multi-home streets only to bound memory for county-sized runs.
    const multiHomeStreets = new Map();
    for (const [hk, count] of homesByStreet) {
      if (count > 1) multiHomeStreets.set(hk, count);
    }
    homesByStreet.clear();
    stats.multi_home_street_addresses = multiHomeStreets.size;

    // Pass 2a: stream hcpa_owners (layer 5) page-by-page; measure owner-name style
    // and bridge FOLIO -> STRAP into the spill store.
    // Note: in verification_ids subset mode, owner_name_style is inferred only from layer 5 owner
    // rows within the requested subset rather than county-wide owner rows.
    const styleEv = { comma: 0, plain: 0, given_first: 0, given_second: 0 };
    const seenOwnerOids = new Set();
    for (let ci = 0; ci < ownerCaps.length; ci++) {
      const capInfo = ownerCaps[ci];
      const { capture } = capInfo;
      const { features, oidField } = parseArcgisPage(capInfo, SOURCE_OWNERS, tools, verificationSet);
      let prevPageOid = null;
      for (let ri = 0; ri < features.length; ri++) {
        const attrs = features[ri]?.attributes;
        if (!isPlainObject(attrs)) {
          throw new Error(`${SOURCE_OWNERS}/${capture.name} feature[${ri}]: missing attributes object`);
        }
        prevPageOid = validateAndTrackRowOid(
          capInfo, attrs[oidField], oidField, ri, SOURCE_OWNERS, seenOwnerOids, 'owner', prevPageOid, verificationSet,
        );
        stats.owners_rows += 1;

        const ctx = `${SOURCE_OWNERS}/${capture.name} feature[${ri}]`;
        if (!Object.prototype.hasOwnProperty.call(attrs, 'OWNER_NAME') || !Object.prototype.hasOwnProperty.call(attrs, 'FOLIO')) {
          throw new Error(`${ctx}: missing expected layer 5 owner columns (FOLIO/OWNER_NAME); wrong source feed?`);
        }
        const folio = strictStringField(attrs, 'FOLIO', ctx);
        if (!folio) {
          throw new Error(`${ctx}: missing FOLIO`);
        }
        if (verificationSet !== null && (attrs.FOLIO !== folio || !verificationSet.has(attrs.FOLIO))) {
          throw new Error(`${ctx}: FOLIO is outside requested params.verification_ids`);
        }
        if (confidentialFolios.has(folio)) {
          stats.owners_confidential_omitted += 1;
          continue;
        }
        recordStyleEvidence(attrs.OWNER_NAME, styleEv);
        const strap = folioToStrap.get(folio);
        if (!strap) {
          stats.owners_rows_without_parcel += 1;
          continue;
        }
        store.put(strap, { k: 'o', c: ci, r: ri, a: attrs });
      }
    }
    seenOwnerOids.clear();
    if (stats.owners_rows === 0) {
      throw new Error(`${SOURCE_OWNERS}: required bulk feed contains 0 features`);
    }
    verifyKeysetChain(ownerCaps, SOURCE_OWNERS, verificationSet);
    const ownerStyle = computeNameStyle(styleEv);

    // Pass 2b: stream hcpa_exemptions (layer 3) page-by-page; keyed by STRAP, cross-checked
    // against layer 0 FOLIO when both are present.
    const exemptionYears = new Set();
    const seenExemptionOids = new Set();
    for (let ci = 0; ci < exemptionCaps.length; ci++) {
      const capInfo = exemptionCaps[ci];
      const { capture } = capInfo;
      const { features, oidField } = parseArcgisPage(capInfo, SOURCE_EXEMPTIONS, tools, verificationSet);
      let prevPageOid = null;
      for (let ri = 0; ri < features.length; ri++) {
        const attrs = features[ri]?.attributes;
        if (!isPlainObject(attrs)) {
          throw new Error(`${SOURCE_EXEMPTIONS}/${capture.name} feature[${ri}]: missing attributes object`);
        }
        prevPageOid = validateAndTrackRowOid(
          capInfo, attrs[oidField], oidField, ri, SOURCE_EXEMPTIONS, seenExemptionOids, 'exemption', prevPageOid, verificationSet,
        );
        stats.exemptions_rows += 1;

        const ctx = `${SOURCE_EXEMPTIONS}/${capture.name} feature[${ri}]`;
        if (!Object.prototype.hasOwnProperty.call(attrs, 'EX_CODE') || !Object.prototype.hasOwnProperty.call(attrs, 'STRAP')) {
          throw new Error(`${ctx}: missing expected layer 3 exemption columns (STRAP/EX_CODE); wrong source feed?`);
        }
        const strap = strictStringField(attrs, 'STRAP', ctx);
        const folio = strictStringField(attrs, 'FOLIO', ctx);
        if (verificationSet !== null && (attrs.FOLIO !== folio || !verificationSet.has(attrs.FOLIO))) {
          throw new Error(`${ctx}: FOLIO is outside requested params.verification_ids`);
        }
        const rawYear = attrs.EX_YEAR;
        if (rawYear !== undefined && rawYear !== null && String(rawYear).trim() !== '') {
          const y = Number(rawYear);
          if (Number.isInteger(y) && y >= 1900 && y <= 2100) {
            exemptionYears.add(y);
          }
        }

        if (!strap) {
          if (!folio) {
            throw new Error(`${ctx}: missing both STRAP and FOLIO`);
          }
          if (confidentialFolios.has(folio)) {
            stats.exemptions_confidential_omitted += 1;
          } else {
            stats.exemptions_rows_without_parcel += 1;
          }
          continue;
        }
        if (confidentialStraps.has(strap) || (folio && confidentialFolios.has(folio))) {
          stats.exemptions_confidential_omitted += 1;
          continue;
        }
        if (!strapToFolio.has(strap)) {
          stats.exemptions_rows_without_parcel += 1;
          continue;
        }
        const expectedFolio = strapToFolio.get(strap);
        if (folio && expectedFolio && folio !== expectedFolio) {
          throw new Error(`Contradictory exemption link at ${ctx}: STRAP "${strap}" carries FOLIO "${folio}" but layer 0 maps it to FOLIO "${expectedFolio}"`);
        }
        store.put(strap, { k: 'e', c: ci, r: ri, a: attrs });
      }
    }
    seenExemptionOids.clear();
    if (stats.exemptions_rows === 0) {
      throw new Error(`${SOURCE_EXEMPTIONS}: required bulk feed contains 0 features`);
    }
    verifyKeysetChain(exemptionCaps, SOURCE_EXEMPTIONS, verificationSet);

    let taxYear = explicitTaxYear;
    if (taxYear === null) {
      if (exemptionYears.size === 1) {
        taxYear = [...exemptionYears][0];
      } else {
        throw new Error(`Unable to determine tax_year from params.tax_year or unambiguous ${SOURCE_EXEMPTIONS} EX_YEAR (observed ${exemptionYears.size} distinct values); refusing to guess`);
      }
    }
    stats.tax_year = taxYear;

    // Pass 2c: stream hcpa_sales (allsales.dbf inside zip) via tools.openChunks;
    // join active DBF rows via FOLIO -> STRAP into the spill store.
    const salesChunks = tools.openChunks(
      { capture: salesSrc.capture, member: salesSrc.member },
      { chunkBytes },
    );
    try {
      for (const rec of streamDbfRecords(salesChunks, `${SOURCE_SALES}/${salesSrc.member}`, stats)) {
        stats.sales_records += 1;
        const folio = rec.row.FOLIO;
        if (!folio) {
          stats.sales_records_without_parcel += 1;
          continue;
        }
        if (confidentialFolios.has(folio)) {
          stats.sales_confidential_omitted += 1;
          continue;
        }
        const strap = folioToStrap.get(folio);
        if (!strap) {
          stats.sales_records_without_parcel += 1;
          continue;
        }
        store.put(strap, {
          k: 's',
          i: rec.recordIndex,
          o: rec.byteOffset,
          l: rec.byteLength,
          a: rec.row,
        });
      }
    } finally {
      salesChunks.close();
    }
    if (stats.sales_records === 0) {
      throw new Error(`${SOURCE_SALES}/${salesSrc.member}: required sales feed contains 0 active records`);
    }

    // Release join maps before Pass 3 bucket emission.
    folioToStrap.clear();
    strapToFolio.clear();
    confidentialFolios.clear();
    confidentialStraps.clear();

    // Pass 3: emit one self-contained prepared archive per public parcel, bucket-by-bucket.
    for (let b = 0; b < store.bucketCount; b++) {
      const byStrap = new Map();
      for (const { key, value } of store.readBucket(b)) {
        let list = byStrap.get(key);
        if (!list) {
          list = [];
          byStrap.set(key, list);
        }
        list.push(value);
      }

      const sortedStraps = [...byStrap.keys()].sort();
      for (const strap of sortedStraps) {
        const items = byStrap.get(strap);
        const parcelItems = items.filter((x) => x.k === 'p');
        if (parcelItems.length !== 1) {
          throw new Error(`Expected exactly 1 layer 0 parcel row for STRAP "${strap}", found ${parcelItems.length}`);
        }
        const pItem = parcelItems[0];
        const parcelAttrs = pItem.a;
        const parcelFolio = strictStringField(parcelAttrs, 'FOLIO', `parcel ${strap}`);
        if (verificationSet !== null && (parcelAttrs.FOLIO !== parcelFolio || !verificationSet.has(parcelFolio))) {
          throw new Error(`Refusing to emit parcel outside requested params.verification_ids`);
        }

        const ownerItems = items.filter((x) => x.k === 'o');
        // Exclude parcel safely if any layer 5 owner name is confidential/masked.
        if (ownerItems.some((x) => isMask(x.a.OWNER_NAME))) {
          stats.confidential_owner_omitted += 1;
          stats.confidential_parcels_omitted += 1;
          continue;
        }
        // Reject contradictory duplicate OWNER_NUM with differing OWNER_NAME on the same parcel.
        const ownerByNum = new Map();
        for (const oItem of ownerItems) {
          const numVal = oItem.a.OWNER_NUM;
          if (numVal !== undefined && numVal !== null && String(numVal).trim() !== '') {
            const numKey = String(numVal).trim();
            const ownerName = str(oItem.a.OWNER_NAME) ?? '';
            const prev = ownerByNum.get(numKey);
            if (prev !== undefined && prev !== ownerName) {
              throw new Error(`Contradictory duplicate OWNER_NUM "${numKey}" for STRAP "${strap}" (FOLIO "${parcelFolio}"): "${prev}" vs "${ownerName}"`);
            }
            ownerByNum.set(numKey, ownerName);
          }
        }

        const exemptionItems = items.filter((x) => x.k === 'e');
        const salesItems = items.filter((x) => x.k === 's');

        const hk = homeKey(parcelAttrs);
        const homesAtStreet = hk ? (multiHomeStreets.get(hk) ?? 1) : 1;
        const parcelCapInfo = parcelCaps[pItem.c];

        const captures = [
          {
            name: `hcpa-parcels--${parcelCapInfo.slug}`,
            type: 'json',
            json: {
              parcel_identifier: strap,
              source: SOURCE_PARCELS,
              tax_year: taxYear,
              homes_at_street_address: homesAtStreet,
              owner_name_style: ownerStyle,
              rows: [parcelAttrs],
            },
            provenance: {
              from: parcelCapInfo.capture,
              row: pItem.r,
            },
          },
        ];

        // Group owner rows by originating layer 5 page capture.
        if (ownerItems.length) {
          const byCap = new Map();
          for (const item of ownerItems) {
            let group = byCap.get(item.c);
            if (!group) {
              group = [];
              byCap.set(item.c, group);
            }
            group.push(item);
          }
          for (const ci of [...byCap.keys()].sort((a, z) => a - z)) {
            const capInfo = ownerCaps[ci];
            const group = byCap.get(ci).sort((a, z) => a.r - z.r);
            const rowIndices = group.map((x) => x.r);
            captures.push({
              name: `hcpa-owners--${capInfo.slug}`,
              type: 'json',
              json: {
                parcel_identifier: strap,
                ...(parcelFolio ? { folio: parcelFolio } : {}),
                source: SOURCE_OWNERS,
                rows: group.map((x) => x.a),
              },
              provenance: rowIndices.length === 1
                ? { from: capInfo.capture, row: rowIndices[0] }
                : { from: capInfo.capture, rows: rowIndices },
            });
          }
        }

        // Group exemption rows by originating layer 3 page capture.
        if (exemptionItems.length) {
          const byCap = new Map();
          for (const item of exemptionItems) {
            let group = byCap.get(item.c);
            if (!group) {
              group = [];
              byCap.set(item.c, group);
            }
            group.push(item);
          }
          for (const ci of [...byCap.keys()].sort((a, z) => a - z)) {
            const capInfo = exemptionCaps[ci];
            const group = byCap.get(ci).sort((a, z) => a.r - z.r);
            const rowIndices = group.map((x) => x.r);
            captures.push({
              name: `hcpa-exemptions--${capInfo.slug}`,
              type: 'json',
              json: {
                parcel_identifier: strap,
                source: SOURCE_EXEMPTIONS,
                rows: group.map((x) => x.a),
              },
              provenance: rowIndices.length === 1
                ? { from: capInfo.capture, row: rowIndices[0] }
                : { from: capInfo.capture, rows: rowIndices },
            });
          }
        }

        // Extracted sales rows from allsales.dbf with exact DBF record index & byte locators.
        if (salesItems.length) {
          const sortedSales = salesItems.slice().sort((a, z) => a.i - z.i);
          const provenance = sortedSales.length === 1
            ? {
                from: salesSrc.capture,
                member: salesSrc.member,
                record_index: sortedSales[0].i,
                byte_offset: sortedSales[0].o,
                byte_length: sortedSales[0].l,
              }
            : {
                from: salesSrc.capture,
                member: salesSrc.member,
                rows: sortedSales.map((x) => x.i),
                byte_offset: sortedSales[0].o,
              };
          captures.push({
            name: 'hcpa-sales',
            type: 'json',
            json: {
              parcel_identifier: strap,
              ...(parcelFolio ? { folio: parcelFolio } : {}),
              source: SOURCE_SALES,
              file_date: salesFileDate,
              rows: sortedSales.map((x) => x.a),
            },
            provenance,
          });
        }

        const street = siteStreet(parcelAttrs);
        const cityText = str(parcelAttrs.SITE_CITY);
        const city = cityText ? cityText.toUpperCase() : null;
        const zip = zip5(parcelAttrs.SITE_ZIP);
        const fullAddr = street
          ? [street, city, ['FL', zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')
          : null;

        const record = {
          record_key: strap,
          parcel: { parcel_identifier: strap },
          captures,
        };
        if (fullAddr) {
          record.address = {
            full_address: fullAddr,
            county_jurisdiction: 'Hillsborough',
          };
        }

        await emit(record);
        stats.emitted += 1;
      }
    }
  } finally {
    store.close();
  }

  const diagnostics = {
    county: 'FL/Hillsborough',
    assembler: 'by_parcel',
    ...(verificationSet !== null ? {
      scope: 'verification_subset',
      verification_subset: {
        requested_count: verificationSet.size,
        limitations: [
          'homes_at_street_address reflects only parcels within the verification subset, not county-wide street multiplicity',
          'owner_name_style is inferred only from layer 5 owner rows within the verification subset, not county-wide owners',
        ],
      },
    } : {}),
    stats,
  };
  console.log(JSON.stringify(diagnostics));
}
