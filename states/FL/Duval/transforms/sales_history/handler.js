// Duval County, FL — Offline Sales History transform from assembled per-parcel DCPAO captures.
// Reads property/situs/location context from roll-current and fixed-width 00003 instrument
// sales from sales (re-joining wrapped grantor continuation lines verbatim).
// Note: Lexicon Sales_History schema declares single-valued property_has_sales_history and
// sales_history_has_file edges, so this group emits the primary (most recent dated) qualifying
// transfer; full multi-transfer and deed history is emitted by transforms/county/handler.js.
// Independently enforces strict single-00001 header, non-truncation, and confidentiality
// checks on roll-current and (when present) roll-prior so independently supplied archives
// cannot leak duplicate/conflicting or prior-only confidential records. Emits explicit
// host skip(...) outcomes for valid parcels with genuinely absent optional sales or no
// qualifying transfer, and reject(...) for deterministic record/evidence rejections before
// any writes.
export const config = { timeoutMs: 60000 };

const { parseAddress, schemaProblem, unitRequired } = (() => {
  const enums = {
    street_suffix_type: [
      'Rds', 'Blvd', 'Lk', 'Pike', 'Ky', 'Vw', 'Curv', 'Psge', 'Ldg', 'Mt', 'Un', 'Mdw', 'Via', 'Cor', 'Kys', 'Vl',
      'Pr', 'Cv', 'Isle', 'Lgt', 'Hbr', 'Btm', 'Hl', 'Mews', 'Hls', 'Pnes', 'Lgts', 'Strm', 'Hwy', 'Trwy', 'Skwy',
      'Is', 'Est', 'Vws', 'Ave', 'Exts', 'Cvs', 'Row', 'Rte', 'Fall', 'Gtwy', 'Wls', 'Clb', 'Frk', 'Cpe', 'Fwy',
      'Knls', 'Rdg', 'Jct', 'Rst', 'Spgs', 'Cir', 'Crst', 'Expy', 'Smt', 'Trfy', 'Cors', 'Land', 'Uns', 'Jcts',
      'Ways', 'Trl', 'Way', 'Trlr', 'Aly', 'Spg', 'Pkwy', 'Cmn', 'Dr', 'Grns', 'Oval', 'Cirs', 'Pt', 'Shls', 'Vly',
      'Hts', 'Clf', 'Flt', 'Mall', 'Frds', 'Cyn', 'Lndg', 'Mdws', 'Rd', 'Xrds', 'Ter', 'Prt', 'Radl', 'Grvs', 'Rdgs',
      'Inlt', 'Trak', 'Byu', 'Vlgs', 'Ctr', 'Ml', 'Cts', 'Arc', 'Bnd', 'Riv', 'Flds', 'Mtwy', 'Msn', 'Shrs', 'Rue',
      'Crse', 'Cres', 'Anx', 'Drs', 'Sts', 'Holw', 'Vlg', 'Prts', 'Sta', 'Fld', 'Xrd', 'Wall', 'Tpke', 'Ft', 'Bg',
      'Knl', 'Plz', 'St', 'Cswy', 'Bgs', 'Rnch', 'Frks', 'Ln', 'Mtn', 'Ctrs', 'Orch', 'Iss', 'Brks', 'Br', 'Fls',
      'Trce', 'Park', 'Gdns', 'Rpds', 'Shl', 'Lf', 'Rpd', 'Lcks', 'Gln', 'Pl', 'Path', 'Vis', 'Lks', 'Run', 'Frg',
      'Brg', 'Sqs', 'Xing', 'Pln', 'Glns', 'Blfs', 'Plns', 'Dl', 'Clfs', 'Ext', 'Pass', 'Gdn', 'Brk', 'Grn', 'Mnr',
      'Cp', 'Pne', 'Spur', 'Opas', 'Upas', 'Tunl', 'Sq', 'Lck', 'Ests', 'Shr', 'Dm', 'Mls', 'Wl', 'Mnrs', 'Stra',
      'Frgs', 'Frst', 'Flts', 'Ct', 'Mtns', 'Frd', 'Nck', 'Ramp', 'Vlys', 'Pts', 'Bch', 'Loop', 'Byp', 'Cmns', 'Fry',
      'Walk', 'Hbrs', 'Dv', 'Hvn', 'Blf', 'Grv', 'Crk',
    ],
    directional: ['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW'],
  };
  const ALLOWED_SUFFIX = new Set(enums.street_suffix_type);
  const DIRS = new Set(enums.directional);
  const STATE_CODES = 'AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC';
  const DIR_WORDS = {
    NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W',
    NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW',
  };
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
    if (!ALLOWED_SUFFIX.has(abbr)) continue;
    for (const f of forms) SUFFIX.set(f, abbr);
  }
  const TWO_LETTER_SUFFIX = new Map([['CR', 'Cir'], ['BV', 'Blvd'], ['PY', 'Pkwy'], ['TL', 'Trl']].filter(([, a]) => ALLOWED_SUFFIX.has(a)));
  const suffixAt = (toks, i, twoLetter) => SUFFIX.has(toks[i])
    || (twoLetter && TWO_LETTER_SUFFIX.has(toks[i]) && i === toks.length - 1 && !/^\d+$/.test(toks[i - 1])
      && SUFFIX.get(toks[i - 1]) !== TWO_LETTER_SUFFIX.get(toks[i]));
  const suffixOf = (t) => SUFFIX.get(t) ?? TWO_LETTER_SUFFIX.get(t);

  const UNIT_DESIGNATOR = /^(APT|APARTMENT|UNIT|STE|SUITE|#|LOT|LT|TRLR|BLDG|RM|ROOM|SPC|SPACE|FL|FLOOR|PH|DEPT)$/;
  const UNIT_VALUE = /^[A-Z0-9]+(?:[- ][A-Z0-9]+)*$/;
  const TRAILING_UNIT = /^(?=[A-Z0-9-]*\d)[A-Z0-9]+(?:-[A-Z0-9]+)*$|^[A-Z]$/;
  const STATE_ZIP = /^([A-Z]{2})(?:\s+(\d{5})(?:-?(\d{4}))?)?$/;
  const HOUSE = /^(\d+[A-Z]?|\d+-\d+[A-Z]?|[A-Z]?\d+)$/;
  const ROUTE = new RegExp(`^((US|STATE|COUNTY|SR|CR|FM|RM|RR|I|INTERSTATE|OLD|${STATE_CODES}) )*(HIGHWAY|HWY|ROAD|RD|ROUTE|RTE|FM|SR|CR)\\s+\\d+[A-Z]?$`);

  const clean = (s) => s.toUpperCase().replace(/[.]/g, '').replace(/\s+/g, ' ').trim();

  function splitLine(text, hint) {
    const parts = clean(text).split(',').map((p) => p.trim()).filter(Boolean);
    const out = { street: parts[0] ?? '', city: null, state: null, zip: null, zip4: null, unit: null };
    if (parts.length >= 3 && /^#?[0-9][0-9A-Z-]{0,5}$/.test(parts[1])) {
      out.unit = parts[1].replace(/^#/, '');
      parts.splice(1, 1);
    }
    if (parts.length < 2) {
      if (hint?.city && hint?.state && out.street) {
        const hc = clean(String(hint.city));
        const hs = clean(String(hint.state));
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

  function schemaProblem(f) {
    if (/\b(E|N|NE|NW|S|SE|SW|W)\b/.test(f.street_name)) return 'street_name';
    if (f.city_name && !/^[A-Z\s\-']+$/.test(f.city_name)) return 'city_name';
    if (f.state_code && !/^[A-Z]{2}$/.test(f.state_code)) return 'state_code';
    if (f.postal_code && !/^\d{5}$/.test(f.postal_code)) return 'postal_code';
    if (f.plus_four_postal_code && !/^\d{4}$/.test(f.plus_four_postal_code)) return 'plus_four_postal_code';
    return null;
  }

  function parseOne(text, hint, twoLetter) {
    if (!text || !String(text).trim()) return { status: 'reason', reason: 'NO_ADDRESS_TEXT' };
    if (/[()]/.test(String(text))) return { status: 'reason', reason: 'UNPARSEABLE' };
    const line = splitLine(String(text), hint);
    let toks = line.street.replace(/'/g, '').replace(/\bU S\b/g, 'US').split(' ').filter(Boolean);
    if (!toks.length) return { status: 'reason', reason: 'NO_ADDRESS_TEXT' };
    if (!HOUSE.test(toks[0]) || /^0+$/.test(toks[0])) return { status: 'reason', reason: 'NO_HOUSE_NUMBER' };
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
    const isRoute = ROUTE.test(routeToks.join(' '));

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
        if (rest.length !== 1 || !TRAILING_UNIT.test(rest[0])) return { status: 'reason', reason: 'UNPARSEABLE' };
        unit = rest[0];
      } else if (rest.length && rest.join(' ') !== unit) return { status: 'reason', reason: 'UNPARSEABLE' };
    } else {
      const last = DIR_WORDS[toks[toks.length - 1]] ?? toks[toks.length - 1];
      if (toks.length >= 2 && DIRS.has(last)) { post = last; nameToks = toks.slice(0, -1); }
    }
    if (!nameToks.length) return { status: 'reason', reason: 'UNPARSEABLE' };
    if (unit != null && !UNIT_VALUE.test(unit)) return { status: 'reason', reason: 'UNPARSEABLE' };
    const name = nameToks.join(' ');
    const fields = {
      street_number: number,
      street_pre_directional_text: pre,
      street_name: name,
      street_suffix_type: suffix,
      street_post_directional_text: post,
      unit_identifier: unit,
      city_name: line.city,
      state_code: line.state,
      postal_code: line.zip,
      plus_four_postal_code: line.zip4,
    };
    const bad = schemaProblem(fields);
    if (bad) return { status: 'reason', reason: 'SCHEMA_PATTERN_FAIL', detail: bad };
    return { status: 'parsed', fields };
  }

  function parseAddress(text, hint) {
    const r = parseOne(text, hint, false);
    if (r.status !== 'reason' || r.reason !== 'UNPARSEABLE') return r;
    const again = parseOne(text, hint, true);
    return again.status === 'parsed' ? again : r;
  }

  const CONDO_TYPES = new Set(['Condominium', 'DetachedCondominium', 'NonWarrantableCondo', 'Cooperative', 'Unit', 'Apartment', 'Timeshare']);
  function unitRequired({ propertyType, ownershipEstateType, homesAtStreetAddress }) {
    return CONDO_TYPES.has(propertyType) || CONDO_TYPES.has(ownershipEstateType) || (homesAtStreetAddress ?? 1) > 1;
  }

  return { parseAddress, schemaProblem, unitRequired };
})();

const CAP_CURRENT = 'roll-current';
const CAP_PRIOR = 'roll-prior';
const CAP_SALES = 'sales';

const MIN_ROLL_FIELDS = {
  '00001': 30,
  '00002': 4,
  '00003': 4,
  '00004': 9,
  '00005': 13,
  '00006': 6,
  '00007': 6,
  '00008': 8,
  '00009': 10,
  '00011': 13,
  '00012': 11,
};
const MIN_SALES_LINE_LEN = 17;
const MIN_SALES_00001_LEN = 30;
const MIN_SALES_00003_LEN = 145;

const R1 = { section: 2, township: 3, range: 4, confidential: 6, use: 12, subdivision: 14 };
const R4 = { number: 2, dir: 3, name: 4, type: 5, unit: 6, city: 7, zip: 8 };
const R5 = { bldg: 2, yearBuilt: 8, effYear: 9, heated: 12 };
const R12 = { zoning: 4 };
const SALE = {
  parcel: [5, 17], seq: [17, 22], grantor: [22, 72], book: [72, 80], page: [80, 88],
  qualCode: [88, 90], vacant: [90, 91], instrument: [91, 93], reason: [93, 95],
  date: [95, 120], recorded: [120, 145], price: [145, null],
};

const TYPE = {
  '00': 'VacantLand', '01': 'SingleFamily', '02': 'ManufacturedHousing', '03': 'MultiFamilyMoreThan10',
  '04': 'Condominium', '05': 'Cooperative', '06': 'Retirement', '07': 'MiscellaneousResidential',
  '08': 'MultiFamilyLessThan10', '09': 'ResidentialCommonElementsAreas',
  '10': 'VacantLand', '40': 'VacantLand', '70': 'VacantLand',
};
const VACANT = new Set(['00', '10', '40', '70']);
const USAGE = {
  '00': 'Residential', '01': 'Residential', '02': 'Residential', '03': 'Residential', '04': 'Residential',
  '05': 'Residential', '06': 'Retirement', '07': 'Residential', '08': 'Residential', '09': 'ResidentialCommonElementsAreas',
  '10': 'Commercial', '11': 'RetailStore', '12': 'Commercial', '13': 'DepartmentStore', '14': 'Supermarket',
  '15': 'ShoppingCenterRegional', '16': 'ShoppingCenterCommunity', '17': 'OfficeBuilding', '18': 'OfficeBuilding',
  '19': 'OfficeBuilding', '20': 'TransportationTerminal', '21': 'Restaurant', '22': 'Restaurant',
  '23': 'FinancialInstitution', '24': 'OfficeBuilding', '25': 'Commercial', '26': 'ServiceStation', '27': 'AutoSalesRepair',
  '28': 'MobileHomePark', '29': 'WholesaleOutlet', '30': 'Commercial', '31': 'Theater', '32': 'Theater',
  '33': 'Entertainment', '34': 'Entertainment', '35': 'Entertainment', '36': 'Recreational', '37': 'RaceTrack', '38': 'GolfCourse',
  '39': 'Hotel', '40': 'Industrial', '41': 'LightManufacturing', '42': 'HeavyManufacturing', '43': 'LumberYard', '44': 'PackingPlant',
  '45': 'Cannery', '47': 'MineralProcessing', '48': 'Warehouse', '49': 'OpenStorage',
  '50': 'Agricultural', '51': 'DrylandCropland', '52': 'CroplandClass2', '53': 'CroplandClass3', '54': 'TimberLand', '55': 'TimberLand',
  '56': 'TimberLand', '57': 'TimberLand', '58': 'TimberLand', '59': 'TimberLand',
  '60': 'GrazingLand', '61': 'GrazingLand', '62': 'GrazingLand', '63': 'GrazingLand', '64': 'GrazingLand',
  '65': 'GrazingLand', '66': 'OrchardGroves', '67': 'Poultry', '68': 'LivestockFacility', '69': 'Ornamentals',
  '71': 'Church', '72': 'PrivateSchool', '73': 'PrivateHospital', '74': 'HomesForAged', '75': 'NonProfitCharity',
  '76': 'MortuaryCemetery', '77': 'ClubsLodges', '78': 'SanitariumConvalescentHome', '79': 'CulturalOrganization',
  '80': 'GovernmentProperty', '81': 'Military', '82': 'ForestParkRecreation', '83': 'PublicSchool',
  '84': 'PublicSchool', '85': 'PublicHospital', '86': 'GovernmentProperty', '87': 'GovernmentProperty',
  '88': 'GovernmentProperty', '89': 'GovernmentProperty', '91': 'Utility', '92': 'MineralProcessing',
  '95': 'RiversLakes', '96': 'SewageDisposal', '97': 'Recreational',
};
const ESTATE = { '04': 'Condominium', '05': 'Cooperative', '93': 'SubsurfaceRights', '94': 'RightOfWay' };
const NOT_A_TRANSFER = new Set(['PB']);
const UNIT_WORD = /^(?:(?:APT|APARTMENT|UNIT|STE|SUITE|LOT|LT|TRLR|BLDG|RM|ROOM|SPC|SPACE|FL|FLOOR|PH|DEPT)(?:\s+#?|\s*#)\s*|#\s*)/i;

const str = (v) => (v == null ? null : String(v).replace(/\s+/g, ' ').trim() || null);
const num = (v) => {
  const s = str(v);
  if (s == null || !/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const up = (v) => (v == null ? '' : String(v).toUpperCase().replace(/[.']/g, '').replace(/\s+/g, ' ').trim());
const recsAtRoll = (lines, type) => (lines || []).flatMap((l, line) => (l.startsWith(`${type}|`) ? [{ f: l.split('|'), line }] : []));
const saleField = (line, k) => line.slice(SALE[k][0], SALE[k][1] ?? undefined);

function saleRecords(lines) {
  const out = [];
  for (const l of lines ?? []) {
    if (/^\d{5}/.test(l) || !out.length) out.push(l);
    else out[out.length - 1] += l;
  }
  return out;
}

function saleLineIndexes(lines) {
  const out = [];
  (lines ?? []).forEach((l, i) => {
    if (/^\d{5}/.test(l) || !out.length) out.push([i]);
    else out[out.length - 1].push(i);
  });
  return out;
}

const SITE_ADDRESS_REASONS = new Set([
  'NO_ADDRESS_TEXT',
  'NO_HOUSE_NUMBER',
  'UNPARSEABLE',
  'UNIT_REQUIRED_NOT_FOUND',
  'DISAGREES_WITH_SOURCE_PARTS',
  'SCHEMA_PATTERN_FAIL',
]);

function isValidIsoDate(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

function isValidUsCalendarDate(v) {
  const m = str(v)?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return false;
  const iso = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

function usDate(v, max) {
  const m = str(v)?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return null;
  return iso >= '1900-01-01' && (!max || iso <= max) ? iso : null;
}

function requestUrlOf(req) {
  const parts = [];
  const mv = req.multiValueQueryString;
  if (mv && typeof mv === 'object') {
    for (const [k, vals] of Object.entries(mv)) {
      if (Array.isArray(vals)) {
        for (const v of vals) parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
      }
    }
  }
  return parts.length ? `${req.url}?${parts.join('&')}` : req.url;
}

function validateAndExtractRollHeader(lines, expectedRe, isPrior = false) {
  let header = null;
  let headerCount = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (typeof line !== 'string' || !/^\d{5}\|/.test(line)) {
      return { ok: false, reason: 'MALFORMED_ROLL_RECORD' };
    }
    const fields = line.split('|');
    const recType = fields[0];
    const re = fields.length >= 3 ? fields[1].trim() : '';
    if (!re) {
      return { ok: false, reason: 'MALFORMED_ROLL_RECORD' };
    }
    if (re !== expectedRe) {
      return { ok: false, reason: isPrior ? 'PRIOR_PARCEL_MISMATCH' : 'ROLL_PARCEL_MISMATCH' };
    }
    const minFields = MIN_ROLL_FIELDS[recType];
    if (minFields !== undefined && fields.length < minFields) {
      return { ok: false, reason: 'TRUNCATED_ROLL_RECORD' };
    }
    if (recType === '00001') {
      const conf = str(fields[R1.confidential])?.toUpperCase() ?? null;
      if (conf !== 'Y' && conf !== 'N') {
        return { ok: false, reason: 'INVALID_CONFIDENTIAL_FLAG' };
      }
      headerCount++;
      if (headerCount > 1) {
        return { ok: false, reason: 'DUPLICATE_PARCEL_HEADER' };
      }
      header = { f: fields, line: idx, confidential: conf === 'Y' };
    }
  }
  if (!header) {
    return { ok: false, reason: 'MISSING_PARCEL_HEADER' };
  }
  if (header.confidential) {
    return { ok: false, reason: isPrior ? 'CONFIDENTIAL_PRIOR_PARCEL' : 'CONFIDENTIAL_PARCEL' };
  }
  return { ok: true, f: header.f, line: header.line };
}

function verifySalesLinesParcel(lines, expectedRe) {
  let prevType = null;
  let prevLogical = '';
  const checkPrev = () => {
    if (prevType === '00003' && prevLogical.length < MIN_SALES_00003_LEN) {
      return { ok: false, reason: 'TRUNCATED_SALES_RECORD' };
    }
    if (prevType === '00001' && prevLogical.length < MIN_SALES_00001_LEN) {
      return { ok: false, reason: 'TRUNCATED_SALES_RECORD' };
    }
    return null;
  };
  for (const line of lines) {
    if (typeof line !== 'string' || !line.trim()) {
      return { ok: false, reason: 'MALFORMED_SALES_RECORD' };
    }
    if (/^\d{5}\|/.test(line)) {
      return { ok: false, reason: 'MALFORMED_SALES_RECORD' };
    }
    if (!/^\d{5}/.test(line)) {
      if (prevType === null) {
        return { ok: false, reason: 'MALFORMED_SALES_RECORD' };
      }
      prevLogical += line;
      continue;
    }
    const prevErr = checkPrev();
    if (prevErr) return prevErr;
    if (line.length < MIN_SALES_LINE_LEN) {
      return { ok: false, reason: 'TRUNCATED_SALES_RECORD' };
    }
    const re = line.slice(5, 17).trim();
    if (!re) return { ok: false, reason: 'MALFORMED_SALES_RECORD' };
    if (re !== expectedRe) return { ok: false, reason: 'SALES_PARCEL_MISMATCH' };
    prevType = line.slice(0, 5);
    prevLogical = line;
  }
  const lastErr = checkPrev();
  if (lastErr) return lastErr;
  return { ok: true };
}

function siteParts(lines) {
  const f = recsAtRoll(lines, '00004')[0]?.f;
  if (!f) return null;
  const s = (k) => str(f[R4[k]]);
  const zip = str(f[R4.zip])?.replace(/\s+/g, '') ?? null;
  const m = zip?.match(/^(\d{5})-?(\d{4})?$/);
  return {
    number: s('number'),
    dir: s('dir'),
    name: s('name'),
    type: s('type'),
    unit: s('unit'),
    city: s('city'),
    zip: m && m[1] !== '00000' ? m[1] : null,
    plus4: m?.[2] && m[2] !== '0000' ? m[2] : null,
  };
}

function siteLine(p) {
  if (!p || !p.name) return null;
  const street = [p.number, p.dir, p.name, p.type, p.unit].filter(Boolean).join(' ');
  return [street, p.city, ['FL', p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

function buildNormalizedSiteAddress(parts, prop, homesAtStreetAddress = 1) {
  const srcUnit = parts?.unit ? parts.unit.replace(UNIT_WORD, '').trim() || null : null;
  const line = siteLine(parts && parts.unit ? { ...parts, unit: UNIT_WORD.test(parts.unit) ? parts.unit : `UNIT ${parts.unit}` } : parts);
  if (!line) return { ok: false, reason: 'NO_ADDRESS_TEXT' };
  const parsed = parseAddress(line, { city: parts.city, state: 'FL' });
  let reason = parsed.status === 'parsed' ? null : parsed.reason;
  const needsUnit = unitRequired({
    propertyType: prop.property_type,
    ownershipEstateType: prop.ownership_estate_type,
    homesAtStreetAddress,
  });
  if (!reason && needsUnit && !parsed.fields.unit_identifier) reason = 'UNIT_REQUIRED_NOT_FOUND';
  if (reason) return { ok: false, reason };
  const f = parsed.fields;
  const nameParts = [parts.dir, parts.name, parts.type].filter(Boolean).map(up).join(' ');
  const gotStreet = [f.street_pre_directional_text, f.street_name, f.street_suffix_type, f.street_post_directional_text].filter(Boolean).map(up).join(' ');
  if (
    up(f.street_number) !== up(parts.number) ||
    (srcUnit && up(f.unit_identifier) !== up(srcUnit)) ||
    !up(gotStreet).includes(up(parts.name)) ||
    gotStreet.replace(/\s+/g, '').length > nameParts.replace(/\s+/g, '').length + 2
  ) {
    return { ok: false, reason: 'DISAGREES_WITH_SOURCE_PARTS' };
  }
  const out = { ...f };
  if (!out.postal_code && parts.zip) out.postal_code = parts.zip;
  if (!out.plus_four_postal_code && parts.plus4 && !schemaProblem({ ...out, plus_four_postal_code: parts.plus4 })) {
    out.plus_four_postal_code = parts.plus4;
  }
  if (!out.city_name && parts.city && !schemaProblem({ ...out, city_name: parts.city })) out.city_name = parts.city;
  if (!out.state_code) out.state_code = 'FL';
  if (schemaProblem(out)) return { ok: false, reason: 'SCHEMA_PATTERN_FAIL' };
  return {
    ok: true,
    address: {
      county_name: 'Duval',
      country_code: 'US',
      state_code: out.state_code,
      city_name: out.city_name,
      postal_code: out.postal_code,
      plus_four_postal_code: out.plus_four_postal_code,
      street_number: out.street_number,
      street_pre_directional_text: out.street_pre_directional_text,
      street_name: out.street_name,
      street_suffix_type: out.street_suffix_type,
      street_post_directional_text: out.street_post_directional_text,
      unit_identifier: out.unit_identifier,
      route_number: null,
    },
  };
}

export async function handler({ input, readCapture, writeJson, writeRelationship, map, skip, reject }) {
  const listed = input.captures?.captures || [];
  const capByName = new Map(listed.map((c) => [c.name, c]));
  const currEntry = capByName.get(CAP_CURRENT);
  if (!currEntry || !currEntry.request) {
    throw new Error('Expected assembled Duval roll-current capture with originating request');
  }
  const currDoc = input.capture_documents?.[CAP_CURRENT];
  if (!currDoc) {
    throw new Error('Expected embedded source_document for roll-current (--embed-captures)');
  }

  const currData = JSON.parse(await readCapture(CAP_CURRENT));
  if (!currData || typeof currData !== 'object' || Array.isArray(currData)) {
    throw new Error('roll-current capture must be a JSON object');
  }
  const re = currData.parcel_identifier;
  if (typeof re !== 'string' || !re) throw new Error('roll-current capture is missing string parcel_identifier');
  if (input.parcel?.parcel_identifier != null && typeof input.parcel.parcel_identifier !== 'string') {
    throw new Error('input.parcel.parcel_identifier must be a string');
  }
  const currLines = currData.lines;
  if (!Array.isArray(currLines)) throw new Error(`${re}: roll-current capture is missing lines array`);

  const currTaxYear = currData.tax_year;
  if (!Number.isInteger(currTaxYear) || currTaxYear < 1900 || currTaxYear > 2100) {
    throw new Error(`${re}: roll-current capture is missing valid integer tax_year`);
  }
  if (input.parcel?.parcel_identifier && input.parcel.parcel_identifier !== re) {
    return reject('PARCEL_IDENTIFIER_MISMATCH');
  }
  if (!currLines.length) {
    return reject('EMPTY_ROLL_CAPTURE');
  }
  const homesAtStreet = Number.isInteger(currData.homes_at_street_address) && currData.homes_at_street_address >= 1
    ? currData.homes_at_street_address : 1;

  const currHeader = validateAndExtractRollHeader(currLines, re, false);
  if (!currHeader.ok) return reject(currHeader.reason);
  const { f: p1, line: p1Line } = currHeader;

  // If roll-prior is bundled in the archive, validate it too so --embed-captures cannot
  // embed confidential or malformed prior-roll records through Sales History.
  const priorEntry = capByName.get(CAP_PRIOR) || null;
  if (priorEntry) {
    if (!priorEntry.request) throw new Error('roll-prior capture is missing originating request');
    const priorData = JSON.parse(await readCapture(CAP_PRIOR));
    if (!priorData || typeof priorData !== 'object' || Array.isArray(priorData)) {
      throw new Error('roll-prior capture must be a JSON object');
    }
    if (typeof priorData.parcel_identifier !== 'string' || !priorData.parcel_identifier) {
      throw new Error('roll-prior capture is missing string parcel_identifier');
    }
    if (!Array.isArray(priorData.lines)) {
      throw new Error(`${re}: roll-prior capture is missing lines array`);
    }
    if (!Number.isInteger(priorData.tax_year) || priorData.tax_year < 1900 || priorData.tax_year > 2100) {
      throw new Error(`${re}: roll-prior capture is missing valid integer tax_year`);
    }
    if (priorData.parcel_identifier !== re) {
      return reject('PRIOR_PARCEL_MISMATCH');
    }
    if (priorData.tax_year >= currTaxYear) {
      return reject('CONFLICTING_TAX_YEAR');
    }
    if (!priorData.lines.length) {
      return reject('EMPTY_PRIOR_ROLL_CAPTURE');
    }
    const priorHeader = validateAndExtractRollHeader(priorData.lines, re, true);
    if (!priorHeader.ok) return reject(priorHeader.reason);
  }

  // If optional sales capture is present, validate its contract and evidence before any skip decision.
  const salesEntry = capByName.get(CAP_SALES) || null;
  let salesDoc = null;
  let salesData = null;
  if (salesEntry) {
    if (!salesEntry.request) {
      throw new Error('sales capture is missing originating request');
    }
    salesDoc = input.capture_documents?.[CAP_SALES];
    if (!salesDoc) {
      throw new Error('Expected embedded source_document for sales (--embed-captures)');
    }
    salesData = JSON.parse(await readCapture(CAP_SALES));
    if (!salesData || typeof salesData !== 'object' || Array.isArray(salesData)) {
      throw new Error('sales capture must be a JSON object');
    }
    if (typeof salesData.parcel_identifier !== 'string' || !salesData.parcel_identifier) {
      throw new Error('sales capture is missing string parcel_identifier');
    }
    if (!Array.isArray(salesData.lines)) {
      throw new Error(`${re}: sales capture is missing lines array`);
    }
    if (salesData.parcel_identifier !== re) {
      return reject('SALES_PARCEL_MISMATCH');
    }
    if (salesData.file_date != null && !isValidIsoDate(salesData.file_date)) {
      return reject('INVALID_SALES_FILE_DATE');
    }
    if (!salesData.lines.length) {
      return reject('EMPTY_SALES_CAPTURE');
    }
    const salesCheck = verifySalesLinesParcel(salesData.lines, re);
    if (!salesCheck.ok) return reject(salesCheck.reason);
  }

  // Property, site address, and location consistent with County and Tax (must be valid before any skip)
  const f1 = (k) => str(p1[R1[k]]);
  const use = f1('use');
  const code = use && /^\d{4}$/.test(use) ? use.slice(0, 2) : null;
  const b5At = recsAtRoll(currLines, '00005').sort((a, b) => Number(a.f[R5.bldg]) - Number(b.f[R5.bldg]));
  const b1 = b5At[0]?.f;
  const yr = (v) => {
    const n = num(v);
    return n != null && Number.isInteger(n) && n >= 1700 && n <= currTaxYear + 1 ? n : null;
  };
  const yb = b1 ? yr(b1[R5.yearBuilt]) : null;
  const ye = b1 ? yr(b1[R5.effYear]) : null;
  const heated = b5At.reduce((s, r) => s + (num(r.f[R5.heated]) ?? 0), 0);
  const rmAt = recsAtRoll(currLines, '00007').filter((r) => str(r.f[3]) === 'RM');
  const units = rmAt.reduce((s, r) => s + (num(r.f[5]) ?? 0), 0);
  const legalAt = recsAtRoll(currLines, '00002').sort((a, b) => Number(a.f[2]) - Number(b.f[2]));
  const legal = str(legalAt.map((r) => r.f.slice(3).join('|')).join(' '));
  const zoningAt = recsAtRoll(currLines, '00012').filter((r) => str(r.f[R12.zoning]));
  const zoning = zoningAt.length ? str(zoningAt[0].f[R12.zoning]) : null;

  const property = {
    parcel_identifier: re,
    property_type: (code && TYPE[code]) || 'LandParcel',
    property_usage_type: (code && USAGE[code]) ?? null,
    property_legal_description_text: legal,
    ...(code && VACANT.has(code) ? { build_status: 'VacantLand' } : b5At.length || yb ? { build_status: 'Improved' } : {}),
    ...(code && ESTATE[code] ? { ownership_estate_type: ESTATE[code] } : {}),
    ...(yb ? { property_structure_built_year: yb } : {}),
    ...(ye ? { property_effective_built_year: ye } : {}),
    ...(heated >= 10 ? { livable_floor_area: String(Math.round(heated)) } : {}),
    ...(units > 0 && Number.isInteger(units) ? { number_of_units: units } : {}),
    ...(f1('subdivision') ? { subdivision: f1('subdivision') } : {}),
    ...(zoning ? { zoning } : {}),
  };

  const r4At = recsAtRoll(currLines, '00004');
  const siteRes = buildNormalizedSiteAddress(siteParts(currLines), property, homesAtStreet);
  if (!siteRes.ok) {
    if (!SITE_ADDRESS_REASONS.has(siteRes.reason)) {
      throw new Error(`Unexpected Duval site address reason: ${siteRes.reason}`);
    }
    return reject(siteRes.reason);
  }

  const rawSec = str(p1[R1.section]);
  const rawTwp = str(p1[R1.township]);
  const rawRng = str(p1[R1.range]);
  const twpM = rawTwp?.match(/^(\d{1,2})([NS])$/);
  const rngM = rawRng?.match(/^(\d{1,2}[EW])$/);
  const location = {
    section: rawSec && /^\d+$/.test(rawSec) && Number(rawSec) > 0 ? String(Number(rawSec)) : null,
    township: twpM ? `${twpM[1].padStart(2, '0')}${twpM[2]}` : null,
    range: rngM ? rngM[1] : null,
    block: null,
    lot: null,
  };
  if (!location.section && !location.township && !location.range) {
    return reject('MISSING_PARCEL_LOCATION');
  }

  if (!salesEntry) {
    return skip('NO_SALES_CAPTURE');
  }

  // Parse qualifying 00003 transfers (skip PB plat recordings, duplicates, and empty rows)
  const seen = new Set();
  const sLines = saleLineIndexes(salesData.lines);
  const transfers = [];
  let malformedSaleField = false;
  for (const [ri, line] of saleRecords(salesData.lines).entries()) {
    if (!line.startsWith('00003')) continue;
    const sf = (k) => str(saleField(line, k));
    const ins = sf('instrument');
    if (ins && NOT_A_TRANSFER.has(ins)) continue;
    const dk = [sf('book'), sf('page'), ins, sf('date'), sf('price')].map((x) => x ?? '').join('|');
    if (seen.has(dk)) continue;
    seen.add(dk);
    const rawDate = sf('date');
    const date = usDate(rawDate, salesData.file_date ?? null);
    const pr = sf('price');
    const price = pr && /^[0-9]+$/.test(pr) && Number(pr) > 0 ? Number(pr) : null;
    if ((rawDate != null && !isValidUsCalendarDate(rawDate)) || (pr != null && !/^[0-9]+$/.test(pr))) {
      malformedSaleField = true;
    }
    if (!date && price == null) continue;
    transfers.push({ date, price, lines: sLines[ri] });
  }
  if (!transfers.length) {
    if (malformedSaleField) return reject('MALFORMED_SALES_RECORD');
    return skip('NO_QUALIFYING_SALE');
  }

  // Select the most recent dated transfer (ties broken by later file position), or first priced undated transfer
  let primary = transfers[0];
  for (const t of transfers) {
    if (t.date && (!primary.date || t.date >= primary.date)) primary = t;
  }

  const entities = [];
  const relationships = [];
  const rc = {};
  const mappedNotes = [];
  const ent = (name, obj, reqName) => { entities.push({ name, obj, reqName }); return name; };
  const rel = (type, from, to) => { rc[type] = (rc[type] || 0) + 1; relationships.push({ type, name: `relationship_${type}_${rc[type]}`, from, to }); };
  const note = (entity, fields, capture, lineIndexes) => {
    for (const r of lineIndexes) {
      const i = typeof r === 'number' ? r : r?.line;
      if (i != null) mappedNotes.push({ entity, capture, path: ['lines', i], fields });
    }
  };

  const REQ_CURR = 'source_http_request_roll_current';
  const REQ_SALES = 'source_http_request_sales';
  await writeJson(REQ_CURR, currEntry.request);
  rel('source_http_request_has_source_document', REQ_CURR, currDoc);
  await writeJson(REQ_SALES, salesEntry.request);
  rel('source_http_request_has_source_document', REQ_SALES, salesDoc);

  ent('property', property, REQ_CURR);
  ent('normalized_address', siteRes.address, REQ_CURR);
  rel('property_has_address', 'property', 'normalized_address');
  ent('location', location, REQ_CURR);
  rel('property_has_location', 'property', 'location');

  ent('file', {
    name: `Duval County Property Appraiser real estate sales file (${re})`,
    original_url: requestUrlOf(salesEntry.request),
  }, REQ_SALES);
  rel('property_has_file', 'property', 'file');

  ent('sales_history', {
    ownership_transfer_date: primary.date,
    ...(primary.price != null ? { purchase_price_amount: primary.price } : {}),
  }, REQ_SALES);
  rel('property_has_sales_history', 'property', 'sales_history');
  rel('sales_history_has_file', 'sales_history', 'file');

  note('property', ['parcel_identifier', 'property_type', 'property_usage_type', 'ownership_estate_type', 'build_status', 'subdivision'], CAP_CURRENT, [p1Line]);
  if (!(code && VACANT.has(code))) note('property', ['build_status'], CAP_CURRENT, b5At);
  note('property', ['property_structure_built_year', 'property_effective_built_year'], CAP_CURRENT, b5At.slice(0, 1));
  note('property', ['livable_floor_area'], CAP_CURRENT, b5At);
  note('property', ['number_of_units'], CAP_CURRENT, rmAt);
  note('property', ['property_legal_description_text'], CAP_CURRENT, legalAt);
  note('property', ['zoning'], CAP_CURRENT, zoningAt.slice(0, 1));
  note('normalized_address', ['street_number', 'street_pre_directional_text', 'street_name', 'street_suffix_type', 'street_post_directional_text', 'unit_identifier', 'city_name', 'postal_code', 'plus_four_postal_code'], CAP_CURRENT, r4At.slice(0, 1));
  note('location', ['section', 'township', 'range'], CAP_CURRENT, [p1Line]);
  note('sales_history', ['ownership_transfer_date', 'purchase_price_amount'], CAP_SALES, primary.lines);

  const entityMap = new Map();
  for (const { name, obj, reqName } of entities) {
    await writeJson(name, obj);
    entityMap.set(name, obj);
    const cls = name.replace(/(_\d+)+$/, '');
    rel(`${cls}_has_source_http_request`, name, reqName);
  }
  for (const r of relationships) await writeRelationship(r);

  if (typeof map === 'function') {
    const done = new Set();
    for (const { entity, capture, path, fields } of mappedNotes) {
      const obj = entityMap.get(entity);
      if (!obj) continue;
      for (const field of fields) {
        const val = obj[field];
        if (val == null || val === '' || (Array.isArray(val) && !val.length)) continue;
        const dedup = JSON.stringify([capture, path, entity, field]);
        if (done.has(dedup)) continue;
        done.add(dedup);
        map(capture, path, { entity, field });
      }
    }
  }
}
