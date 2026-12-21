// Hillsborough County, FL — Offline County transform from assembled per-parcel HCPA captures.
// Consumes one self-contained per-parcel archive produced by assemblers/by_parcel/handler.js:
//   hcpa_parcels     HCPA_Parcels_Daily layer 0 (required; exactly one parcel row)
//   hcpa_owners      HCPA_Parcels_Daily layer 5 (optional; owner rows in OWNER_NUM order)
//   hcpa_exemptions  HCPA_Parcels_Daily layer 3 (optional; per-parcel exemption rows)
//   hcpa_sales       allsales.dbf extracted rows (optional; recorded sales history)
//
// First-acquisition scope only: no historical Seed reconstruction or registered geometry.
// Independently enforces strict single-parcel, identifier-consistency, and confidentiality checks
// so independently supplied archives cannot leak blank-STRAP, masked, or conflicting records.
// Emits explicit host reject(...) outcomes for deterministic record/evidence rejections before any writes.
export const config = { timeoutMs: 60000 };

// === Shared deterministic US site-address repair (Decision D3) ===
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

const SOURCE_PARCELS = 'hcpa_parcels';
const SOURCE_OWNERS = 'hcpa_owners';
const SOURCE_EXEMPTIONS = 'hcpa_exemptions';
const SOURCE_SALES = 'hcpa_sales';
const ALLOWED_SOURCES = new Set([SOURCE_PARCELS, SOURCE_OWNERS, SOURCE_EXEMPTIONS, SOURCE_SALES]);

const SITE_ADDRESS_REASONS = new Set([
  'NO_ADDRESS_TEXT',
  'NO_HOUSE_NUMBER',
  'UNPARSEABLE',
  'UNIT_REQUIRED_NOT_FOUND',
  'DISAGREES_WITH_SOURCE',
  'SCHEMA_PATTERN_FAIL',
  'INCOMPLETE_SITE_ADDRESS',
]);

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

const STRUCTURE_NULLS = [
  'architectural_style_type', 'attachment_type', 'exterior_wall_material_primary',
  'exterior_wall_material_secondary', 'exterior_wall_condition', 'exterior_wall_insulation_type',
  'flooring_material_primary', 'flooring_material_secondary', 'subfloor_material', 'flooring_condition',
  'interior_wall_structure_material', 'interior_wall_surface_material_primary', 'interior_wall_surface_material_secondary',
  'interior_wall_finish_primary', 'interior_wall_finish_secondary', 'interior_wall_condition', 'roof_covering_material',
  'roof_underlayment_type', 'roof_structure_material', 'roof_design_type', 'roof_condition', 'roof_age_years',
  'gutters_material', 'gutters_condition', 'roof_material_type', 'foundation_type', 'foundation_material',
  'foundation_waterproofing', 'foundation_condition', 'ceiling_structure_material', 'ceiling_surface_material',
  'ceiling_insulation_type', 'ceiling_height_average', 'ceiling_condition', 'exterior_door_material',
  'interior_door_material', 'window_frame_material', 'window_glazing_type', 'window_operation_type',
  'window_screen_material', 'primary_framing_material', 'secondary_framing_material', 'structural_damage_indicators',
];
const LOT_NULLS = [
  'lot_length_feet', 'lot_width_feet', 'landscaping_features', 'view', 'fencing_type', 'fence_height',
  'fence_length', 'driveway_material', 'driveway_condition', 'lot_condition_issues',
];

const DEED_TYPE = {
  WD: 'Warranty Deed', QC: 'Quitclaim Deed', SD: "Sheriff's Deed", TD: 'Tax Deed', TR: "Trustee's Deed",
  PR: 'Personal Representative Deed', ED: 'Personal Representative Deed', AD: "Administrator's Deed",
  GD: "Guardian's Deed", AG: 'Contract for Deed', AS: 'Assignment of Contract', AA: 'Assignment of Contract',
  MD: 'Special Master\u2019s Deed', CT: 'Miscellaneous', DD: 'Miscellaneous', CD: 'Miscellaneous', FD: 'Miscellaneous',
  FS: 'Miscellaneous', QD: 'Miscellaneous',
};
const EXEMPTION_TYPE = {
  HX: 'Homestead', HB: 'Homestead', PI: 'Homestead', H2: 'Homestead', NI: 'Homestead',
  WF: 'Wid/Vet/Dis', WM: 'Wid/Vet/Dis', PD: 'Wid/Vet/Dis', BL: 'Wid/Vet/Dis',
  VW: 'Wid/Vet/Dis', VWS: 'Wid/Vet/Dis', VT: 'Wid/Vet/Dis', VTS: 'Wid/Vet/Dis',
  CV: 'Wid/Vet/Dis', CVS: 'Wid/Vet/Dis', SSV: 'Wid/Vet/Dis', TP: 'Wid/Vet/Dis', QP: 'Wid/Vet/Dis',
  SX: 'Senior', S5: 'Senior', LH: 'Affordable Housing', MLH: 'Affordable Housing', LHT: 'Affordable Housing',
};

const MASK_WORD = /\b(CONFIDENTIAL|PROTECTED|REDACTED|WITHHELD)\b/i;
const MASK_ALLOW = /\b(L ?L ?C|INC|CORP|CORPORATION|CO|COMPANY|LTD|L ?P|LLP|TRUST|HOLDINGS?|PROPERT(Y|IES|IE)|STORAGE|HARBOR|ACCOUNTING|ASSOC|ASSOCIATES?|ASSOCIATION|ASSN|SERVICES?|GROUP|PARTNERS|SERIES|BANK|CHURCH|FUND|FOUNDATION)\b|\bA PROTECTED$/i;

const ORG = /(^\d)|(^THE\b)|\b(L ?L ?C|L ?L ?L ?P|INC|INCORPORATED|CORP|CORPORATION|CO|COMPANY|L ?P|LLP|LTD|LIMITED|TRUST|TRUSTEES?|TR|TRS|TRE|TTEE|TTEES|BANK|BANCORP|ASSN|ASSOC|ASSOCIATES?|ASSOCIATION|REALTY|HOLDINGS?|PROPERTIES|PROPERTY|PROP|PROPS|DEVELOPMENT|DEV|DEVELOPERS?|MANAGEMENT|MGMT|GROUP|ENTERPRISES?|PARTNERS|PARTNERSHIP|PTNRSHP|CHURCH|TEMPLE|SYNAGOGUE|CONGREGATION|SOCIETY|FOUNDATION|AUTHORITY|DISTRICT|DIST|TOWN|VILLAGE|CITY|COUNTY|CNTY|STATE|SCHOOL|UNIVERSITY|COLLEGE|HOSPITAL|CLUB|FUND|INSTITUTE|CENTER|CENTRE|RAILROAD|RAILWAY|DEPT|DEPARTMENT|ELECTRIC|GAS|WATER|TELEPHONE|CONDO|CONDOMINIUM|HOMEOWNERS|HOA|POA|ESTATE|ESTATES|EST|SERVICES?|SYSTEMS?|NATIONAL|AMERICA|AMERICAN|UNITED|USA|INTERNATIONAL|INTL|MAINTENANCE|CIVIC|COMMUNITY|HOMES|BUILDERS|CONSTRUCTION|INVESTMENTS?|INVESTORS?|CAPITAL|VENTURES?|FUNDING|MINISTRIES|MINISTRY|HEIRS|RENTALS?|LEASING|DST|UNKNOWN|FLORIDA|FL|TIITF|BOARD|BD|COMMISSION|COMMISSIONERS|PLLC|PC|PA|FAMILY|LIVING|REVOCABLE|REV|IRREVOCABLE|IRREV|BAPTIST|METHODIST|CATHOLIC|LUTHERAN|PRESBYTERIAN|EPISCOPAL|ARCHDIOCESE|DIOCESE|CEMETERY|PARK|OWNERS|REAL|LAND|LANDS|RANCH|FARMS?|GROVES?|NURSERY|AUTO|MOTORS|STORAGE|APARTMENTS?|APTS|HUD|SECRETARY|FEDERAL|MORTGAGE|FINANCIAL|FINANCE|CREDIT|UNION|LOAN|SAVINGS|INSURANCE|N ?A|FSB|PLAZA|MALL|SHOPPES?|CENTERS?|RESORT|HOTEL|MOTEL|INN|MARINA|YACHT|GOLF|COUNTRY|VILLAS?|TOWNHOMES?|ASSO|ASSC|SUBDIVISION|UTILITIES|UTILITY|COOPERATIVE|CO-?OP|TRANSPORTATION|HIGHWAY|AIRPORT|PORT|HOUSING|REDEVELOPMENT|AGENCY|GOVERNMENT|GOVT|US|U S A?|STATES|ARMY|NAVY|VETERANS|LODGE|POST|LEGION|ELKS|MOOSE|VFW|FRATERNAL|ORDER|SOLUTIONS|ENERGY|POWER|LIGHT|COMMUNICATIONS|TELECOM|WIRELESS|TOWERS?|PIPELINE|MINING|MATERIALS|INDUSTRIES|INDUSTRIAL|MANUFACTURING|MFG|PRODUCTS|SUPPLY|DISTRIBUTORS?|WHOLESALE|RETAIL|STORES?|MARKETS?|RESTAURANTS?|FOODS?|MEDICAL|HEALTH|HEALTHCARE|CLINIC|DENTAL|PHARMACY|LABORATORIES|LABS|ACADEMY|LEARNING|DAYCARE|CHILDCARE|STUDIOS?|GALLERY|MUSEUM|LIBRARY|THEATRE|THEATER|CINEMA|BROADCASTING|MEDIA|PUBLISHING|PRESS|AIRLINES|AVIATION|MARINE|SHIPPING|LOGISTICS|TRUCKING|FREIGHT|TOWING|PARKING|GARAGE|CAR WASH|LAUNDRY|CLEANERS|SALON|SPA|FITNESS|GYM|ORTHODOX|CHRISTIAN|ASSEMBLY|CHAPEL|FELLOWSHIP|MISSION|TABERNACLE|PENTECOSTAL|ADVENTIST|MOSQUE|ISLAMIC|JEWISH|HEBREW|GOD|CHRIST|PUBLIC)\b/;
const NAME_TOKEN = /^[A-Z]+(['\-][A-Z]+)*$/;
const SUFFIX = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' };
const PARTICLES = ['DE LA', 'DE LOS', 'DE LAS', 'DEL', 'DE', 'VAN DER', 'VAN DEN', 'VAN', 'VON', 'MC', 'ST', 'MAC', 'LA', 'LE', 'DI', 'DA', 'DOS', 'SAN'];
const NOISE = /\b(ET ?AL|ET ?UX|ET ?VIR|H ?\/ ?W|H ?& ?W|W ?\/ ?H|JT ?RS|JTWROS|JTRS|T ?\/ ?E|TBE|TIC|L ?\/ ?E|H ?\/ ?E|LIFE EST(ATE)?)\b\.?|\(.*?\)/g;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (v == null ? null : String(v).replace(/\s+/g, ' ').trim() || null);
const num = (v) => (v == null || v === '' || (typeof v === 'string' && !v.trim()) || !Number.isFinite(Number(v)) ? null : Number(v));
const pos = (v) => {
  const n = num(v);
  return n != null && n > 0 ? n : null;
};
const titleCase = (s) => s.toLowerCase().replace(/(^|[ \-',.])([a-z])/g, (_, p, c) => p + c.toUpperCase());
const nulls = (keys) => Object.fromEntries(keys.map((k) => [k, null]));
const isMask = (v) => {
  const t = str(v);
  if (!t || !MASK_WORD.test(t)) return false;
  // An explicit HCPA mask takes precedence over business names such as LLC or Trust.
  return !MASK_ALLOW.test(t) || /\*{2,}\s*(CONFIDENTIAL|PROTECTED|REDACTED|WITHHELD)\s*\*{2,}/i.test(t);
};
const dorCode = (v) => {
  const s = str(v);
  return s && /^\d{4}$/.test(s) ? s.slice(0, 2) : null;
};
const siteStreet = (a) => {
  const s = str(a.SITE_ADDR);
  return s ? str(s.replace(/^0+(\s+|$)/, '')) : null;
};

function parseZip(v) {
  const m = /^(\d{5})(?:-?(\d{4}))?$/.exec(String(v ?? '').trim());
  if (!m || m[1] === '00000') return { zip5: null, plus4: null };
  return { zip5: m[1], plus4: m[2] && m[2] !== '0000' ? m[2] : null };
}

function trsFromStrap(strap) {
  const m = /^(\d\d)(\d\d)(\d\d)/.exec(String(strap ?? ''));
  return m
    ? { range: `${m[1]}E`, township: `${m[2]}S`, section: m[3], block: null, lot: null }
    : { range: null, township: null, section: null, block: null, lot: null };
}

function epochDate(ms) {
  const n = num(ms);
  if (n == null) return null;
  const d = new Date(n);
  if (Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1900) return null;
  return d.toISOString().slice(0, 10);
}

function dbfDate(s) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(s ?? '').trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1900 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function saleType(qu, rea) {
  if (rea === '2B') return 'ShortSale';
  if (rea === '2A') return 'ReoPostForeclosureSale';
  if (qu === 'Q') return 'TypicallyMotivated';
  return null;
}

function parseOwner(raw, style = { comma: false, order: 'LAST FIRST' }) {
  const { order } = style;
  const name = str(raw);
  if (!name) return null;
  const up = name.toUpperCase();
  if (/^(UNKNOWN|UNKNOWN OWNER|OWNER UNKNOWN|NONE|N\/A|NA)$/.test(up) || isMask(up)) return null;
  if (ORG.test(up)) return { kind: 'company', name };
  const parts = up.split(/\s*[&;+]\s*|\s+AND\s+/);
  const first = parts[0].replace(NOISE, ' ').replace(/[.]/g, ' ').replace(/\s+/g, ' ').trim();
  const cut = String(raw).length >= 33 && parts.length === 1;
  let last = null;
  let rest;
  if (first.includes(',')) {
    const [l, ...r] = first.split(',');
    if (r.length !== 1) return null;
    last = l.trim();
    rest = r[0].trim().split(' ').filter(Boolean);
    if (cut && rest.length > 1) rest.pop();
    else if (cut) return null;
    if (rest.length > 1 && rest.at(-1) === 'LE') rest.pop();
  } else {
    if (style.comma) return null;
    let toks = first.split(' ').filter(Boolean);
    if (cut) toks.pop();
    if (toks.length > 2 && toks.at(-1) === 'LE') toks.pop();
    if (toks.length < 2) return null;
    if (order === 'FIRST LAST') {
      let suffix = null;
      if (SUFFIX[toks.at(-1)]) suffix = toks.pop();
      if (toks.length < 2) return null;
      let n = 1;
      for (const p of PARTICLES) {
        const pt = p.split(' ');
        if (toks.length > pt.length + 1 && pt.every((x, i) => toks[toks.length - 1 - pt.length + i] === x)) {
          n = pt.length + 1;
          break;
        }
      }
      last = toks.slice(-n).join(' ');
      rest = toks.slice(0, -n);
      if (suffix) rest.push(suffix);
    } else {
      for (const p of PARTICLES) {
        const pt = p.split(' ');
        if (toks.length > pt.length + 1 && pt.every((x, i) => toks[i] === x)) {
          last = toks.slice(0, pt.length + 1).join(' ');
          toks = toks.slice(pt.length + 1);
          break;
        }
      }
      if (!last) {
        last = toks[0];
        toks = toks.slice(1);
      }
      rest = toks;
    }
  }
  let suffix = null;
  rest = rest.filter((t) => (SUFFIX[t] && !suffix ? ((suffix = SUFFIX[t]), false) : true));
  if (!last || !last.split(' ').every((x) => NAME_TOKEN.test(x))) return null;
  if (!rest.length || rest.length > 4 || !rest.every((x) => NAME_TOKEN.test(x)) || rest[0].length < 2) return null;
  return {
    kind: 'person',
    last_name: titleCase(last),
    first_name: titleCase(rest[0]),
    middle_name: rest.length > 1 ? titleCase(rest.slice(1).join(' ')) : null,
    suffix_name: suffix,
  };
}

// Structured normalized site address (aligned with Hillsborough Mortgage normalized_address fields).
function buildNormalizedSiteAddress(a, prop, homesAtStreetAddress = 1) {
  const street = siteStreet(a);
  if (!street) return { ok: false, reason: 'NO_ADDRESS_TEXT' };
  const city = str(a.SITE_CITY);
  const { zip5, plus4 } = parseZip(a.SITE_ZIP);
  const parsed = parseAddress(street, { city, state: 'FL' });
  let reason = parsed.status === 'parsed' ? null : parsed.reason;
  const needsUnit = unitRequired({
    propertyType: prop.property_type,
    ownershipEstateType: prop.ownership_estate_type,
    homesAtStreetAddress,
  });
  if (!reason && needsUnit && !parsed.fields.unit_identifier) reason = 'UNIT_REQUIRED_NOT_FOUND';
  if (reason) return { ok: false, reason };
  const f = { ...parsed.fields };
  const words = (s) => String(s ?? '').toUpperCase().replace(/[.,#]/g, ' ').split(/\s+/).filter(Boolean);
  const src = words(street);
  if (String(f.street_number).toUpperCase() !== src[0] || !words(f.street_name).every((w) => src.includes(w))) {
    return { ok: false, reason: 'DISAGREES_WITH_SOURCE' };
  }
  if (!f.postal_code && zip5) f.postal_code = zip5;
  if (!f.plus_four_postal_code && plus4 && !schemaProblem({ ...f, plus_four_postal_code: plus4 })) {
    f.plus_four_postal_code = plus4;
  }
  const cityUpper = city ? city.toUpperCase() : null;
  if (!f.city_name && cityUpper && !schemaProblem({ ...f, city_name: cityUpper })) f.city_name = cityUpper;
  if (!f.state_code) f.state_code = 'FL';
  if (schemaProblem(f)) return { ok: false, reason: 'SCHEMA_PATTERN_FAIL' };
  if (!f.street_number || !f.street_name || !f.city_name || !f.postal_code || !f.state_code) {
    return { ok: false, reason: 'INCOMPLETE_SITE_ADDRESS' };
  }
  return {
    ok: true,
    address: {
      street_number: f.street_number,
      street_name: f.street_name,
      street_suffix_type: f.street_suffix_type,
      street_pre_directional_text: f.street_pre_directional_text,
      street_post_directional_text: f.street_post_directional_text,
      unit_identifier: f.unit_identifier,
      city_name: f.city_name,
      state_code: f.state_code,
      postal_code: f.postal_code,
      plus_four_postal_code: f.plus_four_postal_code,
      municipality_name: null,
      route_number: null,
      country_code: 'US',
      county_name: 'Hillsborough',
    },
  };
}

// Structured US mailing address (only emitted when cleanly parseable as a normalized_address).
function buildNormalizedMailingAddress(a) {
  const country = str(a.COUNTRY);
  if (country && !/^(US|USA|UNITED STATES|UNITED STATES OF AMERICA)$/i.test(country)) return null;
  const l1 = str(a.ADDR_1);
  const l2 = str(a.ADDR_2);
  const city = str(a.CITY)?.toUpperCase() ?? null;
  const state = str(a.STATE)?.toUpperCase() ?? null;
  const { zip5, plus4 } = parseZip(a.ZIP);
  if (!l1 || !city || !state || !/^[A-Z]{2}$/.test(state) || !zip5) return null;
  if (/^\s*P\.?\s*O\.?\s+BOX\b/i.test(l1)) return null;
  const streetPart = [l1, l2].filter(Boolean).join(' ');
  const full = `${streetPart}, ${city}, ${state} ${zip5}${plus4 ? `-${plus4}` : ''}`;
  const parsed = parseAddress(full, { city, state });
  if (parsed.status !== 'parsed') return null;
  const f = parsed.fields;
  if (!f.street_number || !f.street_name || !f.city_name || !f.state_code || !f.postal_code) return null;
  if (schemaProblem(f)) return null;
  return {
    street_number: f.street_number,
    street_name: f.street_name,
    street_suffix_type: f.street_suffix_type,
    street_pre_directional_text: f.street_pre_directional_text,
    street_post_directional_text: f.street_post_directional_text,
    unit_identifier: f.unit_identifier,
    city_name: f.city_name,
    state_code: f.state_code,
    postal_code: f.postal_code,
    plus_four_postal_code: f.plus_four_postal_code ?? plus4,
    municipality_name: null,
    route_number: null,
    country_code: 'US',
  };
}

function requestKey(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(requestKey).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${requestKey(v[k])}`).join(',')}}`;
}

function readStrictStringField(obj, field) {
  const v = obj[field];
  if (v === undefined || v === null) return { ok: true, value: '' };
  if (typeof v !== 'string') return { ok: false };
  return { ok: true, value: v.trim() };
}

export async function handler({ input, readCapture, writeJson, writeRelationship, map, logger, reject }) {
  const listed = input.captures?.captures;
  if (!Array.isArray(listed) || !listed.length) {
    throw new Error('Expected non-empty captures list in assembled Hillsborough archive');
  }

  const bySource = {
    [SOURCE_PARCELS]: [],
    [SOURCE_OWNERS]: [],
    [SOURCE_EXEMPTIONS]: [],
    [SOURCE_SALES]: [],
  };
  let inputPid = input.parcel?.parcel_identifier ?? null;
  if (inputPid !== null && (typeof inputPid !== 'string' || !inputPid.trim())) {
    throw new Error('Invalid input.parcel.parcel_identifier');
  }
  if (inputPid !== null) inputPid = inputPid.trim();

  const requestByKey = new Map();
  const reqNameFor = (req) => {
    const key = requestKey(req);
    let rec = requestByKey.get(key);
    if (!rec) {
      rec = { name: `source_http_request_${requestByKey.size + 1}`, obj: req, docs: [] };
      requestByKey.set(key, rec);
    }
    return rec;
  };

  // Validate CLI/archive envelope contract across all captures before any record-level rejection.
  for (const entry of listed) {
    if (!isPlainObject(entry?.request)) {
      throw new Error(`Capture "${entry?.name ?? 'unknown'}" is missing originating request`);
    }
    const docStem = typeof entry.name === 'string' && entry.name ? input.capture_documents?.[entry.name] : null;
    if (typeof docStem !== 'string' || !docStem) {
      throw new Error(`Expected embedded source_document for capture "${entry.name}" (--embed-captures)`);
    }
    let cap;
    try {
      cap = JSON.parse(await readCapture(entry.name));
    } catch (err) {
      throw new Error(`Capture "${entry.name}" is not valid JSON (${err?.message ?? err})`);
    }
    if (!isPlainObject(cap)) {
      throw new Error(`Capture "${entry.name}" must be a JSON object`);
    }
    if (!ALLOWED_SOURCES.has(cap.source)) {
      throw new Error(`Capture "${entry.name}": unknown source "${cap.source}"`);
    }
    if (typeof cap.parcel_identifier !== 'string' || !cap.parcel_identifier.trim()) {
      throw new Error(`Capture "${entry.name}" is missing string parcel_identifier`);
    }
    const capPid = cap.parcel_identifier.trim();
    if (!Array.isArray(cap.rows) || !cap.rows.every(isPlainObject)) {
      throw new Error(`Capture "${entry.name}" must contain a rows array of objects`);
    }
    if (cap.source === SOURCE_PARCELS && (!Number.isInteger(cap.tax_year) || cap.tax_year < 1900 || cap.tax_year > 2100)) {
      throw new Error(`${capPid}: ${SOURCE_PARCELS} capture is missing valid integer tax_year`);
    }
    const reqRec = reqNameFor(entry.request);
    if (!reqRec.docs.includes(docStem)) reqRec.docs.push(docStem);
    bySource[cap.source].push({ name: entry.name, cap, capPid, reqName: reqRec.name });
  }

  if (!bySource[SOURCE_PARCELS].length) {
    throw new Error(`Expected at least one ${SOURCE_PARCELS} capture in assembled Hillsborough archive`);
  }

  // Deterministic cross-capture and input parcel_identifier consistency checks.
  let pid = inputPid;
  for (const c of bySource[SOURCE_PARCELS]) {
    if (pid === null) pid = c.capPid;
    else if (c.capPid !== pid) return reject('PARCEL_IDENTIFIER_MISMATCH');
  }
  for (const c of bySource[SOURCE_OWNERS]) {
    if (c.capPid !== pid) return reject('OWNER_PARCEL_MISMATCH');
  }
  for (const c of bySource[SOURCE_EXEMPTIONS]) {
    if (c.capPid !== pid) return reject('EXEMPTION_PARCEL_MISMATCH');
  }
  for (const c of bySource[SOURCE_SALES]) {
    if (c.capPid !== pid) return reject('SALES_PARCEL_MISMATCH');
  }

  if (bySource[SOURCE_PARCELS].some((c) => !c.cap.rows.length)) {
    return reject('EMPTY_PARCEL_CAPTURE');
  }
  if (bySource[SOURCE_OWNERS].some((c) => !c.cap.rows.length)) {
    return reject('EMPTY_OWNER_CAPTURE');
  }
  if (bySource[SOURCE_EXEMPTIONS].some((c) => !c.cap.rows.length)) {
    return reject('EMPTY_EXEMPTION_CAPTURE');
  }
  if (bySource[SOURCE_SALES].some((c) => !c.cap.rows.length)) {
    return reject('EMPTY_SALES_CAPTURE');
  }

  // Validate strictly one hcpa_parcels row.
  const parcelRows = bySource[SOURCE_PARCELS].flatMap((c) => c.cap.rows.map((row, i) => ({
    row, cap: c.cap, capName: c.name, reqName: c.reqName, i,
  })));
  if (parcelRows.length !== 1) {
    return reject('DUPLICATE_PARCEL_ROWS');
  }
  const { row: a, cap: parcelCap, capName: parcelCapName, reqName: parcelReqName, i: parcelRowIdx } = parcelRows[0];

  const taxYear = parcelCap.tax_year;
  const homesAtStreet = Number.isInteger(parcelCap.homes_at_street_address) && parcelCap.homes_at_street_address >= 1
    ? parcelCap.homes_at_street_address : 1;
  const style = isPlainObject(parcelCap.owner_name_style)
    ? { comma: Boolean(parcelCap.owner_name_style.comma), order: parcelCap.owner_name_style.order === 'FIRST LAST' ? 'FIRST LAST' : 'LAST FIRST' }
    : { comma: false, order: 'LAST FIRST' };

  const rowStrapRes = readStrictStringField(a, 'STRAP');
  if (!rowStrapRes.ok) {
    return reject('NON_STRING_STRAP');
  }
  const rowStrap = rowStrapRes.value;
  if (!rowStrap) {
    return reject('BLANK_STRAP');
  }
  if (rowStrap !== pid) {
    return reject('STRAP_MISMATCH');
  }
  if ([a.OWNER, a.SITE_ADDR, a.ADDR_1, a.ADDR_2, a.CITY].some(isMask)) {
    return reject('CONFIDENTIAL_PARCEL');
  }
  const parcelFolioRes = readStrictStringField(a, 'FOLIO');
  if (!parcelFolioRes.ok) {
    return reject('NON_STRING_FOLIO');
  }
  const parcelFolio = parcelFolioRes.value;

  // Validate owner rows independently (confidentiality, FOLIO consistency, non-conflicting OWNER_NUM).
  const ownerRows = bySource[SOURCE_OWNERS].flatMap((c) => c.cap.rows.map((row, i) => ({
    row, capName: c.name, reqName: c.reqName, i,
  })));
  const ownerByNum = new Map();
  for (const o of ownerRows) {
    const oFolioRes = readStrictStringField(o.row, 'FOLIO');
    if (!oFolioRes.ok) {
      return reject('NON_STRING_FOLIO');
    }
    const oFolio = oFolioRes.value;
    if (parcelFolio && oFolio && oFolio !== parcelFolio) {
      return reject('OWNER_FOLIO_MISMATCH');
    }
    if (isMask(o.row.OWNER_NAME)) {
      return reject('CONFIDENTIAL_OWNER');
    }
    const numVal = o.row.OWNER_NUM;
    if (numVal !== undefined && numVal !== null && String(numVal).trim() !== '') {
      const numKey = String(numVal).trim();
      const oName = str(o.row.OWNER_NAME) ?? '';
      const prev = ownerByNum.get(numKey);
      if (prev !== undefined && prev !== oName) {
        return reject('CONTRADICTORY_OWNER_NUM');
      }
      ownerByNum.set(numKey, oName);
    }
  }

  // Validate exemption rows independently (STRAP match & non-contradictory FOLIO).
  const exemptionRows = bySource[SOURCE_EXEMPTIONS].flatMap((c) => c.cap.rows.map((row, i) => ({
    row, capName: c.name, reqName: c.reqName, i,
  })));
  for (const x of exemptionRows) {
    const xStrapRes = readStrictStringField(x.row, 'STRAP');
    if (!xStrapRes.ok) {
      return reject('NON_STRING_STRAP');
    }
    const xFolioRes = readStrictStringField(x.row, 'FOLIO');
    if (!xFolioRes.ok) {
      return reject('NON_STRING_FOLIO');
    }
    const xStrap = xStrapRes.value;
    const xFolio = xFolioRes.value;
    if (xStrap !== pid) {
      return reject('EXEMPTION_STRAP_MISMATCH');
    }
    if (parcelFolio && xFolio && xFolio !== parcelFolio) {
      return reject('EXEMPTION_FOLIO_MISMATCH');
    }
  }

  // Validate sales rows independently (FOLIO consistency).
  const salesRows = bySource[SOURCE_SALES].flatMap((c) => c.cap.rows.map((row, i) => ({
    row, capName: c.name, reqName: c.reqName, i,
  })));
  for (const s of salesRows) {
    const sFolioRes = readStrictStringField(s.row, 'FOLIO');
    if (!sFolioRes.ok) {
      return reject('NON_STRING_FOLIO');
    }
    const sFolio = sFolioRes.value;
    if (parcelFolio && sFolio && sFolio !== parcelFolio) {
      return reject('SALES_FOLIO_MISMATCH');
    }
  }

  // === Build domain entities & relationships ===
  const entities = [];
  const relationships = [];
  const counters = {};
  const rc = {};
  const mappedNotes = [];
  const stats = {};

  const bump = (k, n = 1) => { stats[k] = (stats[k] || 0) + n; };
  const next = (cls) => `${cls}_${(counters[cls] = (counters[cls] || 0) + 1)}`;
  const ent = (name, obj, reqName, clsOverride = null) => {
    entities.push({ name, obj, reqName, clsOverride });
    return name;
  };
  const rel = (type, from, to) => {
    rc[type] = (rc[type] || 0) + 1;
    relationships.push({ type, name: `relationship_${type}_${rc[type]}`, from, to });
  };
  const note = (entity, fields, capName, rowIdx, cols, cls = null) => {
    for (const col of cols) {
      mappedNotes.push({ entity, capture: capName, path: ['rows', rowIdx, col], fields, cls });
    }
  };
  const noteA = (entity, fields, ...cols) => note(entity, fields, parcelCapName, parcelRowIdx, cols);

  // ---------- property ----------
  const code = dorCode(a.DOR_C);
  const yr = (v) => {
    const n = num(v);
    return n != null && Number.isInteger(n) && n >= 1700 && n <= taxYear + 1 ? n : null;
  };
  const built = yr(a.ACT);
  const eff = yr(a.EFF);
  const living = pos(a.HEAT_AR);
  const units = pos(a.tUNITS);
  const bldgs = pos(a.tBLDGS);
  const legal = [a.LEGAL1, a.LEGAL2, a.LEGAL3, a.LEGAL4].map(str).filter(Boolean).join(' ') || null;

  const property = {
    parcel_identifier: pid,
    property_type: (code && TYPE[code]) || 'LandParcel',
    property_usage_type: code && USAGE[code] != null ? USAGE[code] : null,
    property_legal_description_text: legal,
    ...(code && VACANT.has(code) ? { build_status: 'VacantLand' } : bldgs != null || built != null ? { build_status: 'Improved' } : {}),
    ...(code && ESTATE[code] ? { ownership_estate_type: ESTATE[code] } : {}),
    ...(built != null ? { property_structure_built_year: built } : {}),
    ...(eff != null ? { property_effective_built_year: eff } : {}),
    ...(living != null && living >= 10 ? { livable_floor_area: String(Math.round(living)) } : {}),
    ...(units != null && Number.isInteger(units) ? { number_of_units: units } : {}),
    ...(str(a.SUB_DSC) ? { subdivision: str(a.SUB_DSC) } : {}),
    ...(str(a.ZONING) ? { zoning: str(a.ZONING) } : {}),
  };

  // ---------- normalized site address (required by County schema; never substitute mailing/placeholder) ----------
  const siteRes = buildNormalizedSiteAddress(a, property, homesAtStreet);
  if (!siteRes.ok) {
    if (!SITE_ADDRESS_REASONS.has(siteRes.reason)) {
      throw new Error(`Unexpected Hillsborough site address reason: ${siteRes.reason}`);
    }
    return reject(siteRes.reason);
  }

  // ---------- location (TRS from STRAP; required by County schema) ----------
  const location = trsFromStrap(pid);
  if (!location.section && !location.township && !location.range) {
    return reject('MISSING_PARCEL_LOCATION');
  }

  ent('property', property, parcelReqName);
  ent('normalized_address', siteRes.address, parcelReqName);
  rel('property_has_address', 'property', 'normalized_address');
  ent('location', location, parcelReqName);
  rel('property_has_location', 'property', 'location');
  ent('parcel', { parcel_identifier: pid }, parcelReqName);
  rel('property_has_parcel', 'property', 'parcel');

  noteA('property', ['parcel_identifier'], 'STRAP');
  noteA('property', ['property_type', 'property_usage_type', 'ownership_estate_type', 'build_status'], 'DOR_C');
  if (!(code && VACANT.has(code))) {
    const bsCols = [];
    if (bldgs != null) bsCols.push('tBLDGS');
    if (built != null) bsCols.push('ACT');
    if (bsCols.length) noteA('property', ['build_status'], ...bsCols);
  }
  noteA('property', ['property_legal_description_text'], 'LEGAL1', 'LEGAL2', 'LEGAL3', 'LEGAL4');
  noteA('property', ['property_structure_built_year'], 'ACT');
  noteA('property', ['property_effective_built_year'], 'EFF');
  noteA('property', ['livable_floor_area'], 'HEAT_AR');
  noteA('property', ['number_of_units'], 'tUNITS');
  noteA('property', ['subdivision'], 'SUB_DSC');
  noteA('property', ['zoning'], 'ZONING');
  noteA('normalized_address', ['street_number', 'street_pre_directional_text', 'street_name', 'street_suffix_type', 'street_post_directional_text', 'unit_identifier'], 'SITE_ADDR');
  noteA('normalized_address', ['city_name'], 'SITE_ADDR', 'SITE_CITY');
  noteA('normalized_address', ['postal_code', 'plus_four_postal_code'], 'SITE_ADDR', 'SITE_ZIP');
  noteA('location', ['section', 'township', 'range'], 'STRAP');
  noteA('parcel', ['parcel_identifier'], 'STRAP');

  // ---------- lot (ACREAGE) ----------
  const acres = pos(a.ACREAGE);
  if (acres != null && Math.round(acres * 43560) >= 1) {
    const sqft = Math.round(acres * 43560);
    const lotName = ent('lot', {
      ...nulls(LOT_NULLS),
      lot_area_sqft: sqft,
      lot_size_acre: Math.round(acres * 1e4) / 1e4,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    }, parcelReqName);
    rel('property_has_lot', 'property', lotName);
    noteA(lotName, ['lot_area_sqft', 'lot_size_acre', 'lot_type'], 'ACREAGE');
  }

  // ---------- structure ----------
  if (bldgs != null && Number.isInteger(bldgs)) {
    const stories = pos(a.tSTORIES);
    ent('structure', {
      ...nulls(STRUCTURE_NULLS),
      number_of_buildings: bldgs,
      ...(stories != null ? { number_of_stories: stories } : {}),
    }, parcelReqName);
    rel('property_has_structure', 'property', 'structure');
    noteA('structure', ['number_of_buildings'], 'tBLDGS');
    noteA('structure', ['number_of_stories'], 'tSTORIES');
  }

  // ---------- tax (layer 0 certified roll values) ----------
  const jv = num(a.JUST);
  let taxName = null;
  if (jv != null) {
    const av = num(a.ASD_VAL);
    const tv = num(a.TAX_VAL);
    const ex = num(a.EXF);
    taxName = ent('tax_1', {
      tax_year: taxYear,
      property_market_value_amount: jv,
      ...(av != null ? { property_assessed_value_amount: av } : {}),
      ...(tv != null ? { property_taxable_value_amount: tv } : {}),
      ...(ex != null ? { property_exemption_amount: ex } : {}),
      property_land_amount: num(a.LAND),
      property_building_amount: num(a.BLDG),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }, parcelReqName);
    rel('property_has_tax', 'property', taxName);
    noteA(taxName, ['property_market_value_amount'], 'JUST');
    noteA(taxName, ['property_assessed_value_amount'], 'ASD_VAL');
    noteA(taxName, ['property_taxable_value_amount'], 'TAX_VAL');
    noteA(taxName, ['property_exemption_amount'], 'EXF');
    noteA(taxName, ['property_land_amount'], 'LAND');
    noteA(taxName, ['property_building_amount'], 'BLDG');
  } else {
    bump('tax_none');
  }

  // ---------- exemptions (layer 3) ----------
  if (exemptionRows.length && taxName) {
    const jurName = ent('tax_jurisdiction_1', {
      jurisdiction_name: 'Hillsborough County',
      jurisdiction_type: 'County',
    }, exemptionRows[0].reqName);
    rel('tax_has_tax_jurisdiction', taxName, jurName);
    for (const { row: x, capName, reqName, i } of exemptionRows) {
      const ecode = str(x.EX_CODE);
      const exYearNum = num(x.EX_YEAR);
      const exYear = exYearNum != null && Number.isInteger(exYearNum) && exYearNum >= 1900 && exYearNum <= 2100 ? exYearNum : taxYear;
      const eObj = { tax_year: exYear };
      if (ecode && EXEMPTION_TYPE[ecode]) eObj.exemption_type = EXEMPTION_TYPE[ecode];
      else bump('exemption_type_null');
      const exVal = num(x.EX_VALUE);
      if (exVal != null) eObj.exemption_value = exVal;
      const en = ent(next('tax_exemption'), eObj, reqName);
      rel('tax_jurisdiction_has_tax_exemption', jurName, en);
      note(en, ['exemption_type'], capName, i, ['EX_CODE']);
      note(en, ['exemption_value'], capName, i, ['EX_VALUE']);
    }
  } else if (exemptionRows.length) {
    bump('exemptions_without_tax');
  }

  // ---------- sales and deeds: allsales.dbf, plus layer 0 SALE1-SALE3 not in file ----------
  const sales = [];
  const seenSales = new Map();
  for (const { row: s, capName, reqName, i } of salesRows) {
    const date = dbfDate(s.S_DATE);
    const price = num(s.S_AMT);
    if (!date) { bump('sales_unparseable_date'); continue; }
    if (price == null) { bump('sales_unparseable_price'); continue; }
    const dk = `${date}|${price}`;
    seenSales.set(dk, (seenSales.get(dk) || 0) + 1);
    sales.push({
      reqName, capName, i, date, price,
      qu: str(s.QU), rea: str(s.REA_CD), type: str(s.S_TYPE),
      book: str(s.OR_BK), page: str(s.OR_PG), doc: str(s.DOC_NUM),
      cols: { date: 'S_DATE', price: 'S_AMT', qu: 'QU', rea: 'REA_CD', type: 'S_TYPE', book: 'OR_BK', page: 'OR_PG', doc: 'DOC_NUM' },
    });
  }
  for (const k of [1, 2, 3]) {
    const date = epochDate(a[`SALE${k}_DATE`]);
    const price = num(a[`SALE${k}_PRC`]);
    if (!date || price == null) continue;
    const dk = `${date}|${price}`;
    if ((seenSales.get(dk) || 0) > 0) {
      seenSales.set(dk, seenSales.get(dk) - 1);
      continue;
    }
    bump('sales_from_layer0_only');
    sales.push({
      reqName: parcelReqName, capName: parcelCapName, i: parcelRowIdx, date, price,
      qu: str(a[`SALE${k}_QUAL`]), rea: null, type: str(a[`SALE${k}_DEED`]),
      book: str(a[`SALE${k}_ORBK`]), page: str(a[`SALE${k}_ORPG`]), doc: str(a[`SALE${k}_DOC`]),
      cols: {
        date: `SALE${k}_DATE`, price: `SALE${k}_PRC`, qu: `SALE${k}_QUAL`, type: `SALE${k}_DEED`,
        book: `SALE${k}_ORBK`, page: `SALE${k}_ORPG`, doc: `SALE${k}_DOC`,
      },
    });
  }

  // Deterministic newest-first sort.
  sales.sort((x, y) => (
    (x.date < y.date ? 1 : x.date > y.date ? -1 : 0)
    || (y.price - x.price)
    || ((x.doc ?? '') < (y.doc ?? '') ? -1 : (x.doc ?? '') > (y.doc ?? '') ? 1 : 0)
    || ((x.book ?? '') < (y.book ?? '') ? -1 : (x.book ?? '') > (y.book ?? '') ? 1 : 0)
    || ((x.page ?? '') < (y.page ?? '') ? -1 : (x.page ?? '') > (y.page ?? '') ? 1 : 0)
  ));

  const saleNames = [];
  for (const s of sales) {
    const saleObj = { ownership_transfer_date: s.date, purchase_price_amount: s.price };
    const st = saleType(s.qu, s.rea);
    if (st) saleObj.sale_type = st;
    const sn = ent(next('sales_history'), saleObj, s.reqName);
    saleNames.push(sn);
    rel('property_has_sales_history', 'property', sn);
    note(sn, ['ownership_transfer_date'], s.capName, s.i, [s.cols.date]);
    note(sn, ['purchase_price_amount'], s.capName, s.i, [s.cols.price]);
    if (st) {
      const stCols = [s.cols.qu];
      if (s.cols.rea) stCols.push(s.cols.rea);
      note(sn, ['sale_type'], s.capName, s.i, stCols);
    }

    const deedObj = {};
    if (s.book && !/^0*$/.test(s.book)) deedObj.book = s.book;
    if (deedObj.book && s.page && !/^0*$/.test(s.page)) deedObj.page = s.page;
    if (s.doc) deedObj.instrument_number = s.doc;
    if (s.type && DEED_TYPE[s.type]) deedObj.deed_type = DEED_TYPE[s.type];
    if (Object.keys(deedObj).length > 0) {
      const dn = ent(next('deed'), deedObj, s.reqName);
      rel('sales_history_has_deed', sn, dn);
      note(dn, ['book'], s.capName, s.i, [s.cols.book]);
      note(dn, ['page'], s.capName, s.i, [s.cols.page]);
      note(dn, ['instrument_number'], s.capName, s.i, [s.cols.doc]);
      note(dn, ['deed_type'], s.capName, s.i, [s.cols.type]);
    }
  }

  // ---------- owners (layer 5 in OWNER_NUM order, else layer 0 OWNER) + normalized mailing address ----------
  const sortedOwnerRows = ownerRows.slice().sort((x, y) => (num(x.row.OWNER_NUM) ?? 0) - (num(y.row.OWNER_NUM) ?? 0));
  const ownerCandidates = sortedOwnerRows.length
    ? sortedOwnerRows.map((o) => ({ raw: o.row.OWNER_NAME, capName: o.capName, reqName: o.reqName, i: o.i, col: 'OWNER_NAME' }))
    : [{ raw: a.OWNER, capName: parcelCapName, reqName: parcelReqName, i: parcelRowIdx, col: 'OWNER' }];

  const owners = [];
  const seenOwner = new Set();
  for (const cand of ownerCandidates) {
    const o = parseOwner(cand.raw, style);
    if (!o) {
      if (str(cand.raw)) bump('owner_unparsed');
      continue;
    }
    const key = JSON.stringify(o);
    if (seenOwner.has(key)) continue;
    seenOwner.add(key);
    owners.push({
      kind: o.kind,
      capName: cand.capName,
      reqName: cand.reqName,
      i: cand.i,
      col: cand.col,
      obj: o.kind === 'company'
        ? { name: o.name, sunbiz_document_number: null }
        : {
            first_name: o.first_name,
            last_name: o.last_name,
            middle_name: o.middle_name,
            prefix_name: null,
            suffix_name: o.suffix_name,
            birth_date: null,
            us_citizenship_status: null,
            veteran_status: null,
          },
    });
  }

  if (owners.length) {
    let holding = saleNames[0];
    if (!holding) {
      holding = ent(next('sales_history'), { ownership_transfer_date: null }, parcelReqName);
      rel('property_has_sales_history', 'property', holding);
    }
    const mailingAddr = buildNormalizedMailingAddress(a);
    let mailingName = null;
    if (mailingAddr) {
      mailingName = ent('mailing_address_1', mailingAddr, parcelReqName, 'normalized_address');
      const mailCols = ['ADDR_1', 'ADDR_2', 'CITY', 'STATE', 'ZIP'].filter((k) => str(a[k]));
      note(
        mailingName,
        ['street_number', 'street_pre_directional_text', 'street_name', 'street_suffix_type', 'street_post_directional_text', 'unit_identifier', 'city_name', 'state_code', 'postal_code', 'plus_four_postal_code'],
        parcelCapName,
        parcelRowIdx,
        mailCols,
        'normalized_address',
      );
    }
    for (const o of owners) {
      const oName = ent(next(o.kind), o.obj, o.reqName);
      note(
        oName,
        o.kind === 'company' ? ['name'] : ['first_name', 'last_name', 'middle_name', 'suffix_name'],
        o.capName,
        o.i,
        [o.col],
      );
      rel(`sales_history_has_${o.kind}`, holding, oName);
      if (mailingName) rel(`${o.kind}_has_mailing_address`, oName, mailingName);
    }
  }

  // ---------- write source_http_request entities and link strictly to their own source_documents ----------
  for (const { name, obj, docs } of requestByKey.values()) {
    await writeJson(name, obj);
    for (const docStem of docs) {
      rel('source_http_request_has_source_document', name, docStem);
    }
  }

  // ---------- write domain entities and link each to its originating source_http_request ----------
  const entityMap = new Map();
  for (const { name, obj, reqName, clsOverride } of entities) {
    await writeJson(name, obj);
    entityMap.set(name, obj);
    const cls = clsOverride || name.replace(/(_\d+)+$/, '');
    rel(`${cls}_has_source_http_request`, name, reqName);
  }
  for (const r of relationships) {
    await writeRelationship(r);
  }

  // ---------- record mapped work ----------
  if (typeof map === 'function') {
    const done = new Set();
    for (const { entity, capture, path, fields, cls } of mappedNotes) {
      const obj = entityMap.get(entity);
      if (!obj) continue;
      for (const field of fields) {
        const val = obj[field];
        if (val == null || val === '' || (Array.isArray(val) && !val.length)) continue;
        const dedup = JSON.stringify([capture, path, entity, field]);
        if (done.has(dedup)) continue;
        done.add(dedup);
        const target = cls ? { entity, field, class: cls } : { entity, field };
        map(capture, path, target);
      }
    }
  }

  if (logger?.info) {
    logger.info(JSON.stringify({ county: 'FL/Hillsborough', parcel: pid, stats }));
  }
}
