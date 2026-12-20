// Duval County, FL — Offline County transform from assembled per-parcel DCPAO captures.
// Consumes one assembled per-parcel archive produced by assemblers/by_parcel/handler.js:
//   captures/roll-current.json  (required; current certified pipe-delimited roll lines)
//   captures/roll-prior.json    (optional; prior certified pipe-delimited roll lines)
//   captures/sales.json         (optional; fixed-width instrument sales lines)
// First-acquisition scope: no previously published Seed anchor or registered geometry.
// Independently enforces strict single-00001 header, non-truncation, and confidentiality
// checks on roll-current and (when present) roll-prior so independently supplied archives
// cannot leak duplicate/conflicting or prior-only confidential records. Emits explicit
// host reject(...) outcomes for deterministic record/evidence rejections before any writes.
export const config = { timeoutMs: 60000 };

// === Shared deterministic US site-address repair (Duval Decision D3) ===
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

// === Helpers and DCPAO record layouts ===
const CAP_CURRENT = 'roll-current';
const CAP_PRIOR = 'roll-prior';
const CAP_SALES = 'sales';

const str = (v) => (v == null ? null : String(v).replace(/\s+/g, ' ').trim() || null);
const num = (v) => {
  const s = str(v);
  if (s == null || !/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const titleCase = (s) => s.toLowerCase().replace(/(^|[ \-',.])([a-z])/g, (_, p, c) => p + c.toUpperCase());
const nulls = (keys) => Object.fromEntries(keys.map((k) => [k, null]));
const strip0 = (v) => {
  const s = str(v);
  return s ? s.replace(/^0+/, '') || null : null;
};
const up = (v) => (v == null ? '' : String(v).toUpperCase().replace(/[.']/g, '').replace(/\s+/g, ' ').trim());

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

function usDate(v, max) {
  const m = str(v)?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return null;
  return iso >= '1900-01-01' && (!max || iso <= max) ? iso : null;
}

const R1 = {
  section: 2, township: 3, range: 4, confidential: 6,
  mail1: 7, mail2: 8, mailCity: 9, mailState: 10, mailZip: 11,
  use: 12, subdivision: 14, assessed: 22, building: 23, market: 24,
  schoolTaxable: 25, taxable: 26, landSqft: 29,
};
const R4 = { number: 2, dir: 3, name: 4, type: 5, unit: 6, city: 7, zip: 8, bldg: 9 };
const R5 = { bldg: 2, typeCode: 3, typeDesc: 4, yearBuilt: 8, effYear: 9, value: 11, heated: 12 };
const R12 = { useCode: 2, useDesc: 3, zoning: 4, value: 10 };
const SALE = {
  parcel: [5, 17], seq: [17, 22], grantor: [22, 72], book: [72, 80], page: [80, 88],
  qualCode: [88, 90], vacant: [90, 91], instrument: [91, 93], reason: [93, 95],
  date: [95, 120], recorded: [120, 145], price: [145, null],
};

const rollFields = (line) => line.split('|');
const records = (lines, type) => (lines || []).filter((l) => l.startsWith(`${type}|`)).map(rollFields);
const recsAtRoll = (lines, type) => (lines || []).flatMap((l, line) => (l.startsWith(`${type}|`) ? [{ f: rollFields(l), line }] : []));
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

function siteParts(lines) {
  const f = records(lines, '00004')[0];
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

const UNIT_WORD = /^(?:(?:APT|APARTMENT|UNIT|STE|SUITE|LOT|LT|TRLR|BLDG|RM|ROOM|SPC|SPACE|FL|FLOOR|PH|DEPT)(?:\s+#?|\s*#)\s*|#\s*)/i;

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

function buildNormalizedMailingAddress(p1) {
  const m1 = str(p1[R1.mail1]);
  const m2 = str(p1[R1.mail2]);
  const city = str(p1[R1.mailCity])?.toUpperCase() ?? null;
  const state = str(p1[R1.mailState])?.toUpperCase() ?? null;
  const rawZip = str(p1[R1.mailZip])?.replace(/\s+/g, '') ?? null;
  const zm = rawZip?.match(/^(\d{5})-?(\d{4})?$/);
  const zip5 = zm && zm[1] !== '00000' ? zm[1] : null;
  const plus4 = zm?.[2] && zm[2] !== '0000' ? zm[2] : null;
  if (!m1 || !city || !state || !/^[A-Z]{2}$/.test(state) || !zip5) return null;
  if (/^\s*P\.?\s*O\.?\s+BOX\b/i.test(m1)) return null;
  const streetPart = [m1, m2].filter(Boolean).join(' ');
  const full = `${streetPart}, ${city}, ${state} ${zip5}${plus4 ? `-${plus4}` : ''}`;
  const parsed = parseAddress(full, { city, state });
  if (parsed.status !== 'parsed') return null;
  const f = parsed.fields;
  if (!f.street_number || !f.street_name || !f.city_name || !f.state_code || !f.postal_code) return null;
  if (schemaProblem(f)) return null;
  return {
    country_code: 'US',
    state_code: f.state_code,
    city_name: f.city_name,
    postal_code: f.postal_code,
    plus_four_postal_code: f.plus_four_postal_code ?? plus4,
    street_number: f.street_number,
    street_pre_directional_text: f.street_pre_directional_text,
    street_name: f.street_name,
    street_suffix_type: f.street_suffix_type,
    street_post_directional_text: f.street_post_directional_text,
    unit_identifier: f.unit_identifier,
    route_number: null,
  };
}

// === Statewide DOR use classes ===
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

const OUTPUT_FILE_LIMIT = 1500;

// === Buildings (structure, utility, layout) ===
const { buildingGroup } = (() => {
  const FEATURE_MAPPINGS = [
    { matchers: [/^POL/i, /^PLX/i, /POOL/i], layout: { spaceType: 'Outdoor Pool', isExterior: true, isFinished: false }, accessory: { type: 'Pool' } },
    { matchers: [/^SPAC/i, /^SPAR/i, /^SPAB/i, /^JAC/i, /HOT\s*TUB/i, /JACUZZI/i, /\bSPA\b(?=.*(HOT|TUB|JACUZZI))/i], layout: { spaceType: 'Hot Tub / Spa Area', isExterior: true, isFinished: false }, accessory: { type: 'Hot Tub' } },
    { matchers: [/^SCP/i, /^SCN/i, /^SC[A-Z]/i, /^FSP/i, /^FDS/i, /^UDS/i, /^USP/i, /SCREEN(?:ED)?\s*PORCH/i], layout: { spaceType: 'Screened Porch', isExterior: true, isFinished: false } },
    { matchers: [/^FEP/i, /^ENCL?/i, /ENCLOSED PORCH/i], layout: { spaceType: 'Enclosed Porch', isExterior: true, isFinished: false } },
    { matchers: [/^FOP/i, /^OP(?!P)/i, /OPEN\s+PORCH/i], layout: { spaceType: 'Open Porch', isExterior: true, isFinished: false } },
    { matchers: [/^DCK/i, /^DC/i, /DECK/i], layout: { spaceType: 'Deck', isExterior: true, isFinished: false } },
    { matchers: [/^PTO/i, /^PAT/i, /PATIO/i], layout: { spaceType: 'Patio', isExterior: true, isFinished: false } },
    { matchers: [/^BAL/i, /^LOG/i, /BALCONY/i], layout: { spaceType: 'Balcony', isExterior: true, isFinished: false } },
    { matchers: [/^CAB/i, /CABANA/i], layout: { spaceType: 'Enclosed Cabana', isExterior: true, isFinished: false }, accessory: { type: 'Cabana' } },
    { matchers: [/^GZ/i, /GAZEBO/i], layout: { spaceType: 'Gazebo', isExterior: true, isFinished: false }, accessory: { type: 'Gazebo' } },
    { matchers: [/^CP/i, /^CPP/i, /CARPORT/i], layout: { spaceType: 'Detached Carport', isExterior: true, isFinished: false }, accessory: { type: 'Carport' } },
    { matchers: [/^FCP/i, /^FDC/i, /DET\s*CARPORT/i], layout: { spaceType: 'Detached Carport', isExterior: true, isFinished: false }, accessory: { type: 'Carport' } },
    { matchers: [/^FGR/i, /^FDG/i, /GARAGE/i], layout: { spaceType: 'Detached Garage', isExterior: true, isFinished: false }, accessory: { type: 'Garage' } },
    { matchers: [/^GR/i], layout: { spaceType: 'Detached Garage', isExterior: true, isFinished: false }, accessory: { type: 'Garage' } },
    { matchers: [/^SH/i, /^TS/i, /^HS/i, /^ST(?!P|OOP)/i, /SHED/i], layout: { spaceType: 'Shed', isExterior: true, isFinished: false }, accessory: { type: 'Shed' } },
    { matchers: [/^GH/i, /GREENHOUSE/i], layout: { spaceType: 'Greenhouse', isExterior: true, isFinished: true }, accessory: { type: 'Greenhouse' } },
    { matchers: [/^MZ/i, /LOFT/i], layout: { spaceType: 'Storage Loft', isExterior: false, isFinished: true }, accessory: { type: 'Storage Loft' } },
    { matchers: [/^RB/i, /GAME ROOM/i], layout: { spaceType: 'Game Room', isExterior: false, isFinished: true } },
    { matchers: [/^PV/i, /PAV(?:E|ING)/i], accessory: { type: 'Paved Surface' } },
    { matchers: [/^FCL/i, /^FCB/i, /^FC/i, /^FW/i, /FENCE/i], accessory: { type: 'Fence' } },
    { matchers: [/^WM/i, /WALL/i], accessory: { type: 'Retaining Wall' } },
    { matchers: [/^LP/i, /LIGHT\s*POLE/i], accessory: { type: 'Light Pole' }, utilitySmartFeature: 'Exterior Lighting' },
    { matchers: [/^FP/i, /FIREPLACE/i], utilitySmartFeature: 'Fireplace' },
    { matchers: [/^EL/i, /ELEVATOR/i], utilitySmartFeature: 'Elevator' },
    { matchers: [/^ES\d/i, /ESCALATOR/i], utilitySmartFeature: 'Escalator' },
    { matchers: [/^FE(?!NC)/i, /FREIGHT\s+ELEV/i], utilitySmartFeature: 'Freight Elevator' },
    { matchers: [/^SDS/i, /^SWS/i, /SPRINKLER/i], utilitySmartFeature: 'Fire Sprinkler System' },
    { matchers: [/^SN/i, /SAUNA/i], utilitySmartFeature: 'Sauna' },
    { matchers: [/^SV/i, /^VAL/i, /SOUND/i, /AUDIO/i], utilitySmartFeature: 'Sound System' },
    { matchers: [/^SOL/i, /SOLAR/i], utilityAdjustments: { solarPanelPresent: true } },
  ];

  const CODE_MATCHER_CACHE = new Map();
  const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function createCodeMatcher(code) {
    if (code == null) return null;
    const normalized = String(code).trim().toUpperCase();
    if (!normalized) return null;
    if (!CODE_MATCHER_CACHE.has(normalized)) {
      CODE_MATCHER_CACHE.set(normalized, new RegExp(`^${escapeRegex(normalized)}$`, 'i'));
    }
    return CODE_MATCHER_CACHE.get(normalized);
  }
  function pushExactCodeMapping(codes, descriptor = {}) {
    if (!Array.isArray(codes) || codes.length === 0) return;
    const matchers = codes.map(createCodeMatcher).filter((re) => re instanceof RegExp);
    if (!matchers.length) return;
    const mapping = { matchers };
    if (descriptor.layout?.spaceType) {
      const { spaceType, isExterior = false, isFinished = false } = descriptor.layout;
      mapping.layout = { spaceType, isExterior, isFinished };
    }
    if (descriptor.accessory?.type) mapping.accessory = { type: descriptor.accessory.type };
    if (descriptor.utilitySmartFeature) mapping.utilitySmartFeature = descriptor.utilitySmartFeature;
    if (descriptor.utilityAdjustments) mapping.utilityAdjustments = { ...descriptor.utilityAdjustments };
    if (descriptor.structureAdjustments) mapping.structureAdjustments = { ...descriptor.structureAdjustments };
    FEATURE_MAPPINGS.push(mapping);
  }

  pushExactCodeMapping(['ADD', 'ADT', 'APT', 'AD', 'ADP', 'ADX'], { layout: { spaceType: 'Living Area', isFinished: true } });
  pushExactCodeMapping(['AOF', 'FOF', 'GOF', 'LOF', 'MOF'], { layout: { spaceType: 'Office Room', isFinished: true } });
  pushExactCodeMapping(['BUA', 'BUB', 'BUC', 'BUD', 'BUE', 'BUF', 'BUG', 'BUH', 'BUI', 'BUJ', 'BUK', 'BUL', 'BUM', 'BUN', 'BUO', 'BUP', 'BUQ', 'BUR', 'BUS', 'BUT', 'BUU'], { layout: { spaceType: 'Common Room', isFinished: true } });
  pushExactCodeMapping(['BRA', 'BRG', 'BRS'], { layout: { spaceType: 'Bar Area', isFinished: true } });
  pushExactCodeMapping(['BA', 'BAL', 'BP'], { layout: { spaceType: 'Balcony', isExterior: true, isFinished: false } });
  pushExactCodeMapping(['BAS'], { layout: { spaceType: 'First Floor', isFinished: true } });
  pushExactCodeMapping(['BSM', 'SFB', 'UBM'], { layout: { spaceType: 'Basement', isFinished: false } });
  pushExactCodeMapping(['FBM'], { layout: { spaceType: 'Basement', isFinished: true } });
  pushExactCodeMapping(['BRCK'], { structureAdjustments: { exterior_wall_material_primary: 'Brick' } });
  pushExactCodeMapping(['FAT', 'FHS'], { layout: { spaceType: 'Attic', isFinished: true } });
  pushExactCodeMapping(['FST', 'SC'], { layout: { spaceType: 'Storage Room', isFinished: true } });
  pushExactCodeMapping(['UST', 'ST'], { layout: { spaceType: 'Storage Room', isFinished: false } });
  pushExactCodeMapping(['FDU'], { layout: { spaceType: 'Detached Utility Closet', isExterior: true, isFinished: true } });
  pushExactCodeMapping(['UDU'], { layout: { spaceType: 'Detached Utility Closet', isExterior: true, isFinished: false } });
  for (let idx = 0; idx < 20; idx++) {
    const code = `FU${String.fromCharCode(65 + idx)}`;
    const floorNumber = idx + 2;
    const spaceType = floorNumber === 2 ? 'Second Floor' : floorNumber === 3 ? 'Third Floor' : floorNumber === 4 ? 'Fourth Floor' : 'Floor';
    pushExactCodeMapping([code], { layout: { spaceType, isFinished: true } });
  }
  pushExactCodeMapping(['UUS'], { layout: { spaceType: 'Floor', isFinished: false } });
  pushExactCodeMapping(['KTA', 'KTG'], { layout: { spaceType: 'Kitchen', isFinished: true } });
  pushExactCodeMapping(['LBA', 'LBG'], { layout: { spaceType: 'Lobby / Entry Hall', isFinished: true } });
  pushExactCodeMapping(['RSA', 'RSG'], { layout: { spaceType: 'Dining Room', isFinished: true } });
  pushExactCodeMapping(['SDA'], { layout: { spaceType: 'Common Room', isFinished: true } });
  pushExactCodeMapping(['SPA'], { layout: { spaceType: 'Plant Floor', isFinished: true } });
  pushExactCodeMapping(['MEZ', 'LF', 'MZSC6', 'MZWC6', 'MZWR7'], { layout: { spaceType: 'Storage Loft', isFinished: true } });
  pushExactCodeMapping(['CAN', 'CDN', 'CDCC2', 'CDMC2', 'CDMR2', 'CDWC2', 'CDWR2'], { layout: { spaceType: 'Porch', isExterior: true, isFinished: false } });
  pushExactCodeMapping(['CLP', 'ULP', 'CVPC2', 'CVPR2', 'OPP'], { layout: { spaceType: 'Patio', isExterior: true, isFinished: false } });
  pushExactCodeMapping(['STP'], { layout: { spaceType: 'Stoop', isExterior: true, isFinished: false } });
  pushExactCodeMapping(['ASP', 'SLB', 'SL', 'MHPC3', 'MHPR5'], { accessory: { type: 'Paved Surface' } });
  pushExactCodeMapping(['UCP', 'UDC', 'CP', 'CPP', 'CPAC2', 'CPAR2', 'CPMC2', 'CPMR2', 'CPWC2', 'CPWR2'], { layout: { spaceType: 'Detached Carport', isExterior: true, isFinished: false }, accessory: { type: 'Carport' } });
  pushExactCodeMapping(['UDG', 'UGR'], { layout: { spaceType: 'Detached Garage', isExterior: true, isFinished: false }, accessory: { type: 'Garage' } });
  pushExactCodeMapping(['UCB'], { layout: { spaceType: 'Enclosed Cabana', isExterior: true, isFinished: false }, accessory: { type: 'Cabana' } });
  pushExactCodeMapping(['UEP', 'EP', 'GP', 'GPP', 'GPX'], { layout: { spaceType: 'Enclosed Porch', isExterior: true, isFinished: false } });
  pushExactCodeMapping(['UOP'], { layout: { spaceType: 'Open Porch', isExterior: true, isFinished: false } });
  pushExactCodeMapping(['SO', 'SFRC2', 'SFRR2'], { layout: { spaceType: 'Sunroom', isFinished: true } });
  pushExactCodeMapping(['SCNA', 'SCNF', 'SCNG', 'SEFP', 'SCNC5', 'SCNR3'], { layout: { spaceType: 'Screen Enclosure (Custom)', isExterior: true, isFinished: false } });
  pushExactCodeMapping(['SP', 'SPP', 'SPX', 'SCPC2', 'SCPR2'], { layout: { spaceType: 'Screened Porch', isExterior: true, isFinished: false } });
  pushExactCodeMapping(['BCWC5', 'BCWR6'], { accessory: { type: 'Boat Cover' } });
  pushExactCodeMapping(['BS', 'BSP', 'BSPP', 'BSS', 'BSVC5', 'BSVR6'], { accessory: { type: 'Boat Slip' } });
  pushExactCodeMapping(['BHAC1', 'BHCC1', 'BHPC1', 'BHPR6', 'BHSC1', 'BHWC1', 'BHWR6'], { accessory: { type: 'Bulkhead' } });
  pushExactCodeMapping(['BVMC6'], { layout: { spaceType: 'Safe Room / Panic Room', isFinished: true } });
  pushExactCodeMapping(['BVRC6'], { layout: { spaceType: 'Storage Room', isFinished: true } });
  pushExactCodeMapping(['CRCC2', 'CRCR2', 'CSDC2', 'CSDR2', 'CSSR2', 'DACC2', 'DACR2', 'HSDC2', 'HSDR2', 'HSSC2', 'HSSR2', 'STCC2', 'STCR2', 'STDC2', 'STDR2', 'STSC2', 'STSR2'], { accessory: { type: 'Barn' } });
  pushExactCodeMapping(['DHCC5', 'DHCR6', 'DHWC5', 'DHWR6', 'DLWC5', 'DLWR6', 'DMCC5', 'DMCR6', 'DMWC5', 'DMWR6', 'DK', 'RWDC1'], { accessory: { type: 'Dock' } });
  pushExactCodeMapping(['PHCR2', 'PHDR2'], { accessory: { type: 'Poultry House' } });
  pushExactCodeMapping(['DKWC2', 'DKWR2'], { layout: { spaceType: 'Deck', isExterior: true, isFinished: false } });
  pushExactCodeMapping(['ESDC2', 'ESDR2', 'ESSC2', 'ESSR2', 'ESMR2', 'TSCC2', 'TSCR2', 'TSDR2', 'TSSC2', 'TSSR2'], { accessory: { type: 'Shed' } });
  pushExactCodeMapping(['FVYC1'], { accessory: { type: 'Fence' } });
  pushExactCodeMapping(['GBCC2', 'GBCR2', 'GBDC2', 'GBDR2', 'GBSR2'], { accessory: { type: 'Barn' } });
  pushExactCodeMapping(['GLSC1', 'GLSR5'], { accessory: { type: 'Guardrail' } });
  pushExactCodeMapping(['GOFC5', 'GOMC5'], { accessory: { type: 'Golf Course' } });
  pushExactCodeMapping(['GRBC2', 'GRBR2', 'GRCC2', 'GRCR2', 'GRMC2', 'GRMR2', 'GRWC2', 'GRWR2'], { accessory: { type: 'Garage' } });
  pushExactCodeMapping(['LITC1', 'LITR5'], { accessory: { type: 'Exterior Lighting' }, utilitySmartFeature: 'Exterior Lighting' });
  pushExactCodeMapping(['RBCC5', 'RBCR2'], { accessory: { type: 'Sports Court' } });
  pushExactCodeMapping(['RELC6', 'RELR7', 'ESAC6', 'ESAR7', 'ESCC6', 'ESCR7', 'ESHC6', 'ESHR7', 'ESRC6', 'ESRR7'], { utilitySmartFeature: 'Elevator' });
  pushExactCodeMapping(['RRSC1', 'RRSR5'], { accessory: { type: 'Railroad Spur' } });
  pushExactCodeMapping(['SIMR5'], { accessory: { type: 'Site Improvement' } });
  pushExactCodeMapping(['SNAC5', 'SNAR7'], { utilitySmartFeature: 'Sauna' });
  pushExactCodeMapping(['SPAC5', 'SPAR3'], { layout: { spaceType: 'Hot Tub / Spa Area', isExterior: true, isFinished: false }, accessory: { type: 'Hot Tub' } });
  pushExactCodeMapping(['TCAC5', 'TCAR5', 'TCCC5', 'TCCR5', 'TCLC5', 'TCLR5'], { accessory: { type: 'Tennis Court' } });
  pushExactCodeMapping(['UTCC2', 'UTCR2', 'UTDC2', 'UTDR2', 'UTSC2', 'UTSR2'], { accessory: { type: 'Utility Building' } });

  const recsAt = (lines, type) => (lines || []).flatMap((l, line) => (typeof l === 'string' && l.startsWith(`${type}|`) ? [{ f: l.split('|'), line }] : []));
  const txt = (v) => (v == null ? '' : String(v).trim());
  function parseNumber(v) {
    if (v == null) return null;
    const s = String(v).replace(/[^0-9.\-]/g, '');
    if (!s) return null;
    const n = Number(s);
    return Number.isNaN(n) ? null : n;
  }

  const BUILDING_ELEMENT_LABEL = {
    EW: 'Exterior Wall', RS: 'Roof Struct', RC: 'Roofing Cover', IW: 'Interior Wall', IF: 'Int Flooring',
    HF: 'Heating Fuel', HT: 'Heating Type', AC: 'Air Cond', FR: 'Comm Frame',
  };

  function parseBuildings(lines) {
    const byNo = new Map();
    for (const { f, line } of recsAt(lines, '00005')) {
      const no = Number(txt(f[2]));
      if (!Number.isFinite(no)) continue;
      byNo.set(no, { number: no, typeCode: txt(f[3]), typeDesc: txt(f[4]), yearBuilt: txt(f[8]), elements: [], attributes: [], areas: [], line });
    }
    const at = (f) => byNo.get(Number(txt(f[2])));
    for (const { f, line } of recsAt(lines, '00006')) {
      const b = at(f);
      if (!b) continue;
      b.elements.push({ element: BUILDING_ELEMENT_LABEL[txt(f[3])] ?? txt(f[3]), code: txt(f[4]), detail: txt(f[5]), line });
    }
    for (const { f, line } of recsAt(lines, '00007')) {
      const b = at(f);
      if (!b) continue;
      b.attributes.push({ code: txt(f[3]), label: txt(f[4]), value: parseNumber(f[5]), line });
    }
    for (const { f, line } of recsAt(lines, '00008')) {
      const b = at(f);
      if (!b) continue;
      b.areas.push({ code: txt(f[3]), type: txt(f[4]), gross: parseNumber(f[5]), effective: parseNumber(f[6]), heated: parseNumber(f[7]), line });
    }
    return [...byNo.values()].sort((a, b) => a.number - b.number);
  }

  function parseExtraFeatures(lines) {
    return recsAt(lines, '00011').map(({ f, line }) => {
      const bn = parseNumber(f[2]);
      return {
        code: txt(f[3]),
        description: txt(f[4]),
        buildingNumber: Number.isFinite(bn) && bn > 0 ? bn : null,
        length: parseNumber(f[6]),
        width: parseNumber(f[7]),
        totalUnits: parseNumber(f[8]),
        value: txt(f[12]) || null,
        line,
      };
    });
  }

  function parseCondo(lines) {
    const r = recsAt(lines, '00009')[0];
    if (!r) return { beds: null, baths: null };
    const { f, line } = r;
    return { beds: txt(f[8]) === '' ? null : parseNumber(f[8]), baths: txt(f[9]) === '' ? null : parseNumber(f[9]), line };
  }

  const featuresOfBuilding = (features, buildingNumber) => (buildingNumber == null ? features : features.filter((ft) => ft.buildingNumber == null || ft.buildingNumber === buildingNumber));

  const FEATURE_CLASSIFICATIONS = new Map();
  function classifyExtraFeature(feature) {
    if (!feature) return null;
    const code = feature.code ? String(feature.code).trim().toUpperCase() : '';
    const description = feature.description ? String(feature.description).trim().toUpperCase() : '';
    const key = `${code}\n${description}`;
    if (FEATURE_CLASSIFICATIONS.has(key)) return FEATURE_CLASSIFICATIONS.get(key);
    const layoutMatches = [];
    const smart = new Set();
    const utilityAdjustments = {};
    const structureAdjustments = {};
    let accessory = false;
    for (const mapping of FEATURE_MAPPINGS) {
      if (!mapping.matchers.some((re) => (code && re.test(code)) || (description && re.test(description)))) continue;
      if (mapping.layout) layoutMatches.push({ spaceType: mapping.layout.spaceType, isExterior: mapping.layout.isExterior ?? false, isFinished: mapping.layout.isFinished ?? false });
      if (mapping.accessory) accessory = true;
      if (mapping.utilitySmartFeature) smart.add(mapping.utilitySmartFeature);
      if (mapping.utilityAdjustments) Object.assign(utilityAdjustments, mapping.utilityAdjustments);
      if (mapping.structureAdjustments) Object.assign(structureAdjustments, mapping.structureAdjustments);
    }
    const layout = [];
    for (const m of layoutMatches) if (!layout.some((x) => x.spaceType === m.spaceType)) layout.push(m);
    const out = (!layout.length && !accessory && !smart.size && !Object.keys(utilityAdjustments).length && !Object.keys(structureAdjustments).length)
      ? null : { layout, utilitySmartFeatures: [...smart], utilityAdjustments, structureAdjustments };
    FEATURE_CLASSIFICATIONS.set(key, out);
    return out;
  }

  const SECONDARY_WALL = {
    Brick: 'Brick Accent', 'Natural Stone': 'Stone Accent', 'Manufactured Stone': 'Stone Accent',
    Stucco: 'Stucco Accent', 'Vinyl Siding': 'Vinyl Accent', 'Wood Siding': 'Wood Trim',
    'Fiber Cement Siding': 'Wood Trim', 'Metal Siding': 'Metal Trim', 'Concrete Block': 'Decorative Block',
    EIFS: 'Stucco Accent',
  };

  const STRUCTURE_ENUMS = {
    exteriorWallMaterial: new Set(['Brick', 'Natural Stone', 'Manufactured Stone', 'Stucco', 'Vinyl Siding', 'Wood Siding', 'Fiber Cement Siding', 'Metal Siding', 'Concrete Block', 'EIFS', 'Log', 'Adobe', 'Precast Concrete', 'Curtain Wall']),
    exteriorWallMaterialSecondary: new Set(['Brick Accent', 'Stone Accent', 'Wood Trim', 'Metal Trim', 'Stucco Accent', 'Vinyl Accent', 'Decorative Block']),
    roofDesignType: new Set(['Gable', 'Hip', 'Flat', 'Mansard', 'Gambrel', 'Shed', 'Saltbox', 'Butterfly', 'Bonnet', 'Clerestory', 'Dome', 'Barrel', 'Combination']),
    roofCoveringMaterial: new Set(['3-Tab Asphalt Shingle', 'Architectural Asphalt Shingle', 'Metal Standing Seam', 'Metal Corrugated', 'Clay Tile', 'Concrete Tile', 'Natural Slate', 'Synthetic Slate', 'Wood Shake', 'Wood Shingle', 'TPO Membrane', 'EPDM Membrane', 'Modified Bitumen', 'Built-Up Roof', 'Green Roof System', 'Solar Integrated Tiles']),
    roofStructureMaterial: new Set(['Wood Truss', 'Wood Rafter', 'Steel Truss', 'Concrete Beam', 'Engineered Lumber']),
    roofMaterialType: new Set(['Manufactured', 'EngineeredWood', 'Terazzo', 'Brick', 'Wood', 'CinderBlock', 'Concrete', 'Shingle', 'Composition', 'Linoleum', 'Stone', 'CeramicTile', 'Block', 'WoodSiding', 'ImpactGlass', 'Carpet', 'Marble', 'Vinyl', 'Tile', 'PouredConcrete', 'Metal', 'Glass', 'Laminate']),
    interiorWallSurface: new Set(['Drywall', 'Plaster', 'Wood Paneling', 'Exposed Brick', 'Exposed Block', 'Wainscoting', 'Shiplap', 'Board and Batten', 'Tile', 'Stone Veneer', 'Metal Panels', 'Glass Panels', 'Concrete']),
    interiorWallSurfaceSecondary: new Set(['Wainscoting', 'Chair Rail', 'Crown Molding', 'Baseboards', 'Wood Trim', 'Stone Accent', 'Tile Accent', 'Metal Accent', 'Glass Insert', 'Decorative Panels', 'Feature Wall Material']),
    flooringMaterial: new Set(['Solid Hardwood', 'Engineered Hardwood', 'Laminate', 'Luxury Vinyl Plank', 'Ceramic Tile', 'Carpet', 'Area Rugs', 'Transition Strips']),
    primaryFramingMaterial: new Set(['Wood Frame', 'Steel Frame', 'Concrete Block', 'Poured Concrete', 'Masonry', 'Engineered Lumber', 'Post and Beam', 'Log Construction']),
    attachmentType: new Set(['Attached', 'SemiDetached', 'Detached']),
  };
  const ensureEnum = (v, set) => (typeof v === 'string' && set.has(v.trim()) ? v.trim() : null);

  function mapExteriorWall(detail) {
    if (!detail) return null;
    const upper = detail.toUpperCase();
    if (/VINYL/.test(upper)) return 'Vinyl Siding';
    if (/ALUM/.test(upper)) return 'Metal Siding';
    if (/BRICK/.test(upper)) return 'Brick';
    if (/STUCCO/.test(upper)) return 'Stucco';
    if (/CONCRETE\s*BLK|C\.?B\.?/i.test(detail)) return 'Concrete Block';
    if (/FIBER|HARDI|LAP/.test(upper)) return 'Fiber Cement Siding';
    if (/CEDAR|REDWOOD|WOOD|VERTICAL SHEET|HORIZONTAL LAP/.test(upper)) return 'Wood Siding';
    if (/STONE/.test(upper)) return 'Manufactured Stone';
    return null;
  }
  function mapRoofDesign(detail) {
    if (!detail) return null;
    const upper = detail.toUpperCase();
    if (/GABLE/.test(upper) && /HIP/.test(upper)) return 'Combination';
    if (/GABLE/.test(upper)) return 'Gable';
    if (/HIP/.test(upper)) return 'Hip';
    if (/FLAT/.test(upper)) return 'Flat';
    if (/SHED/.test(upper)) return 'Shed';
    if (/MANSARD/.test(upper)) return 'Mansard';
    if (/GAMBREL/.test(upper)) return 'Gambrel';
    return null;
  }
  function mapRoofCovering(detail) {
    if (!detail) return null;
    const upper = detail.toUpperCase();
    if (/ASPH|COMP|SHNG/.test(upper)) return 'Architectural Asphalt Shingle';
    if (/BUILT\s*UP|BUILT-UP|T&G/.test(upper)) return 'Built-Up Roof';
    if (/METAL/.test(upper)) return 'Metal Standing Seam';
    if (/CLAY TILE/.test(upper)) return 'Clay Tile';
    if (/CONC(?:RETE)?\s*TILE/.test(upper)) return 'Concrete Tile';
    return null;
  }
  function mapRoofStructure(detail) {
    if (!detail) return null;
    const upper = detail.toUpperCase();
    if (/WOOD\s*TRUSS/.test(upper)) return 'Wood Truss';
    if (/WOOD\s*RAFTER/.test(upper)) return 'Wood Rafter';
    if (/REINF|CONC/.test(upper)) return 'Concrete Beam';
    if (/RIGID|BAR\s*J|STEEL/.test(upper)) return 'Steel Truss';
    if (/ENGINEERED/.test(upper)) return 'Engineered Lumber';
    return null;
  }
  function mapRoofMaterial(detail) {
    if (!detail) return null;
    const upper = detail.toUpperCase();
    if (/WOOD/.test(upper)) return 'Wood';
    if (/CONC/.test(upper)) return 'Concrete';
    if (/STEEL|METAL/.test(upper)) return 'Metal';
    if (/SHING/.test(upper)) return 'Shingle';
    if (/COMP/.test(upper)) return 'Composition';
    if (/CERAMIC|TILE/.test(upper)) return 'CeramicTile';
    if (/VINYL/.test(upper)) return 'Vinyl';
    if (/GLASS/.test(upper)) return 'Glass';
    if (/LAMINATE/.test(upper)) return 'Laminate';
    if (/BLOCK/.test(upper)) return 'Block';
    return null;
  }
  function mapInteriorWallSurface(detail) {
    if (!detail) return null;
    const upper = detail.toUpperCase();
    if (/DRYWALL/.test(upper)) return 'Drywall';
    if (/PLASTER/.test(upper)) return 'Plaster';
    if (/MASONRY/.test(upper) || /BLOCK/.test(upper)) return 'Exposed Block';
    if (/WOOD/.test(upper)) return 'Wood Paneling';
    if (/BRICK/.test(upper)) return 'Exposed Brick';
    if (/TILE|DECOR/.test(upper)) return 'Tile';
    return null;
  }
  function mapInteriorWallSurfaceSecondary(detail) {
    if (!detail) return null;
    const upper = detail.toUpperCase();
    if (/WAINSCOT/.test(upper)) return 'Wainscoting';
    if (/CHAIR\s*RAIL/.test(upper)) return 'Chair Rail';
    if (/CROWN\s*MOLD/.test(upper)) return 'Crown Molding';
    if (/BASEBOARD/.test(upper)) return 'Baseboards';
    if (/WOOD\s*TRIM|TRIM|WOOD\s*CUSTOM|WOOD\s*PANEL|WOOD/.test(upper)) return 'Wood Trim';
    if (/STONE\s*ACCENT/.test(upper)) return 'Stone Accent';
    if (/TILE\s*ACCENT/.test(upper)) return 'Tile Accent';
    if (/METAL\s*ACCENT/.test(upper)) return 'Metal Accent';
    if (/GLASS\s*INSERT/.test(upper)) return 'Glass Insert';
    if (/DECORAT/.test(upper)) return 'Decorative Panels';
    if (/FEATURE\s*WALL/.test(upper)) return 'Feature Wall Material';
    return null;
  }
  function addFlooringMaterial(detail, set) {
    if (!detail) return;
    const upper = detail.toUpperCase();
    if (/NONE/.test(upper)) return;
    if (/CARPET/.test(upper)) set.add('Carpet');
    if (/HARDWOOD|PARQUET/.test(upper)) set.add('Solid Hardwood');
    if (/VINYL|VNYL|ASPHALT/.test(upper)) set.add('Sheet Vinyl');
    if (/CORK/.test(upper)) set.add('Cork');
    if (/CER|TILE/.test(upper)) set.add('Ceramic Tile');
    if (/PORCELAIN/.test(upper)) set.add('Porcelain Tile');
    if (/STONE|MARBLE/.test(upper)) set.add('Natural Stone Tile');
    if (/LAMINATE/.test(upper)) set.add('Laminate');
    if (/CONCRETE/.test(upper)) set.add('Polished Concrete');
    if (/LINOL/.test(upper)) set.add('Linoleum');
    if (/TERRAZZO/.test(upper)) set.add('Terrazzo');
  }
  function mapFramingMaterial(detail) {
    if (!detail) return null;
    const upper = detail.toUpperCase();
    if (/WOOD/.test(upper)) return 'Wood Frame';
    if (/MASONRY/.test(upper)) return 'Masonry';
    if (/CONC/.test(upper)) return 'Concrete Block';
    if (/STEEL/.test(upper)) return 'Steel Frame';
    return null;
  }

  const STRUCTURE_FIELDS = [
    'architectural_style_type', 'attachment_type', 'ceiling_condition', 'ceiling_height_average',
    'ceiling_insulation_type', 'ceiling_structure_material', 'ceiling_surface_material', 'exterior_door_installation_date',
    'exterior_door_material', 'exterior_wall_condition', 'exterior_wall_condition_primary', 'exterior_wall_condition_secondary',
    'exterior_wall_insulation_type', 'exterior_wall_insulation_type_primary', 'exterior_wall_insulation_type_secondary',
    'exterior_wall_material_primary', 'exterior_wall_material_secondary', 'finished_base_area', 'finished_basement_area',
    'finished_upper_story_area', 'flooring_condition', 'flooring_material_primary', 'flooring_material_secondary',
    'foundation_condition', 'foundation_material', 'foundation_repair_date', 'foundation_type', 'foundation_waterproofing',
    'gutters_condition', 'gutters_material', 'interior_door_material', 'interior_wall_condition', 'interior_wall_finish_primary',
    'interior_wall_finish_secondary', 'interior_wall_structure_material', 'interior_wall_structure_material_primary',
    'interior_wall_structure_material_secondary', 'interior_wall_surface_material_primary', 'interior_wall_surface_material_secondary',
    'number_of_buildings', 'number_of_stories', 'primary_framing_material', 'roof_age_years', 'roof_condition',
    'roof_covering_material', 'roof_date', 'roof_design_type', 'roof_material_type', 'roof_structure_material',
    'roof_underlayment_type', 'secondary_framing_material', 'siding_installation_date', 'structural_damage_indicators',
    'subfloor_material', 'unfinished_base_area', 'unfinished_basement_area', 'unfinished_upper_story_area',
    'window_frame_material', 'window_glazing_type', 'window_installation_date', 'window_operation_type', 'window_screen_material',
  ];
  const emptyOf = (fields) => Object.fromEntries(fields.map((k) => [k, null]));
  const int = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
  const posInt = (v) => (v != null && Number.isInteger(v) && v > 0 ? v : null);
  const linesOf = (items) => items.map((x) => x.line);
  const elementLines = (b, ...labels) => linesOf(b.elements.filter((e) => labels.some((l) => e.element.toLowerCase() === l.toLowerCase())));

  const STRUCTURE_ELEMENT = {
    exterior_wall_material_primary: ['Exterior Wall'], exterior_wall_material_secondary: ['Exterior Wall'],
    flooring_material_primary: ['Int Flooring'], flooring_material_secondary: ['Int Flooring'],
    interior_wall_surface_material_primary: ['Interior Wall'], interior_wall_surface_material_secondary: ['Interior Wall'],
    primary_framing_material: ['Comm Frame'], roof_covering_material: ['Roofing Cover'],
    roof_design_type: ['Roof Struct'], roof_structure_material: ['Roof Struct'], roof_material_type: ['Roof Struct', 'Roofing Cover'],
  };

  function structureOfBuilding(b, features, totalBuildings) {
    if (!b.elements.length) return null;
    const details = (name) => b.elements.filter((e) => e.element.toLowerCase() === name.toLowerCase()).map((e) => e.detail);
    const exteriorWalls = details('Exterior Wall');
    const roofStruct = details('Roof Struct')[0] || '';
    const roofCover = details('Roofing Cover')[0] || '';
    const interiorWalls = details('Interior Wall');
    const intFlooring = details('Int Flooring');
    const commFrame = details('Comm Frame')[0] || '';

    let finishedBase = null;
    let finishedUpper = null;
    for (const a of b.areas) {
      if (a.type === 'Base Area') finishedBase = a.heated;
      else if (a.type.toLowerCase().startsWith('finished upper story')) finishedUpper = a.heated;
    }
    let stories = null;
    let ceiling = null;
    for (const a of b.attributes) {
      if (a.label === 'Stories') stories = a.value;
      else if (/avg\s*story\s*height/i.test(a.label) && a.value != null) ceiling = a.value;
    }
    const walls = [];
    for (const d of exteriorWalls) {
      const m = mapExteriorWall(d);
      if (m && !walls.includes(m)) walls.push(m);
    }
    const floors = new Set();
    intFlooring.forEach((d) => addFlooringMaterial(d, floors));
    const fl = [...floors];

    const s = emptyOf(STRUCTURE_FIELDS);
    Object.assign(s, {
      attachment_type: /TOWNHOUSE/i.test(b.typeDesc) ? 'Attached' : null,
      ceiling_height_average: ceiling != null && ceiling > 0 ? ceiling : null,
      exterior_wall_material_primary: ensureEnum(walls[0], STRUCTURE_ENUMS.exteriorWallMaterial),
      exterior_wall_material_secondary: ensureEnum(SECONDARY_WALL[walls[1]] ?? null, STRUCTURE_ENUMS.exteriorWallMaterialSecondary),
      finished_base_area: int(finishedBase),
      finished_upper_story_area: int(finishedUpper),
      flooring_material_primary: ensureEnum(fl[0], STRUCTURE_ENUMS.flooringMaterial),
      flooring_material_secondary: ensureEnum(fl[1], STRUCTURE_ENUMS.flooringMaterial),
      interior_wall_surface_material_primary: ensureEnum(mapInteriorWallSurface(interiorWalls[0] || ''), STRUCTURE_ENUMS.interiorWallSurface),
      interior_wall_surface_material_secondary: ensureEnum(mapInteriorWallSurfaceSecondary(interiorWalls[1] || ''), STRUCTURE_ENUMS.interiorWallSurfaceSecondary),
      number_of_buildings: totalBuildings,
      number_of_stories: posInt(stories),
      primary_framing_material: ensureEnum(mapFramingMaterial(commFrame), STRUCTURE_ENUMS.primaryFramingMaterial),
      roof_covering_material: ensureEnum(mapRoofCovering(roofCover), STRUCTURE_ENUMS.roofCoveringMaterial),
      roof_date: null,
      roof_design_type: ensureEnum(mapRoofDesign(roofStruct), STRUCTURE_ENUMS.roofDesignType),
      roof_material_type: ensureEnum(mapRoofMaterial(roofStruct) || mapRoofMaterial(roofCover), STRUCTURE_ENUMS.roofMaterialType),
      roof_structure_material: ensureEnum(mapRoofStructure(roofStruct), STRUCTURE_ENUMS.roofStructureMaterial),
    });
    for (const ft of features) {
      const c = classifyExtraFeature(ft);
      for (const [k, v] of Object.entries(c?.structureAdjustments ?? {})) {
        if (v != null && k in s && s[k] == null) s[k] = v;
      }
    }
    return s;
  }

  function structureSources(b, features, total, s, allBuildings, fallback = false) {
    const src = allBuildings ? { number_of_buildings: linesOf(allBuildings) } : {};
    src.number_of_stories = linesOf(b.attributes.filter((a) => (fallback ? /stories/i : /^Stories$/).test(a.label)));
    src.finished_base_area = linesOf(b.areas.filter((a) => /base area/i.test(a.type)));
    src.finished_upper_story_area = linesOf(b.areas.filter((a) => /finished upper story/i.test(a.type)));
    if (fallback) return src;
    src.attachment_type = [b.line];
    src.ceiling_height_average = linesOf(b.attributes.filter((a) => /avg\s*story\s*height/i.test(a.label)));
    const own = structureOfBuilding(b, [], total);
    for (const k of Object.keys(s)) {
      if (s[k] == null || own[k] != null || src[k]) continue;
      src[k] = linesOf(features.filter((ft) => { const c = classifyExtraFeature(ft); return c && c.structureAdjustments[k] != null; }));
    }
    for (const [k, labels] of Object.entries(STRUCTURE_ELEMENT)) if (!src[k]) src[k] = elementLines(b, ...labels);
    return src;
  }

  function fallbackStructure(b, totalBuildings) {
    const s = emptyOf(STRUCTURE_FIELDS);
    s.number_of_buildings = totalBuildings;
    for (const a of b.attributes) if (/stories/i.test(a.label) && a.value != null) s.number_of_stories = posInt(a.value);
    for (const a of b.areas) {
      if (/base area/i.test(a.type) && a.gross) s.finished_base_area = int(a.gross);
      if (/finished upper story/i.test(a.type) && a.gross) s.finished_upper_story_area = int(a.gross);
    }
    return s;
  }

  function structureRecords(parsed) {
    const { buildings, features } = parsed;
    if (!buildings.length) return [];
    const total = buildings.length;
    const out = [];
    for (const b of buildings) {
      const own = featuresOfBuilding(features, b.number);
      const s = structureOfBuilding(b, own, total);
      if (s) out.push({ buildingNumber: b.number, s, src: structureSources(b, own, total, s, out.length ? null : buildings) });
    }
    if (!out.length) {
      const s = fallbackStructure(buildings[0], total);
      out.push({ buildingNumber: buildings[0].number, s, src: structureSources(buildings[0], [], total, s, buildings, true) });
    }
    return out.map(({ buildingNumber, s, src }) => {
      for (const [k, set] of [
        ['exterior_wall_material_primary', STRUCTURE_ENUMS.exteriorWallMaterial],
        ['exterior_wall_material_secondary', STRUCTURE_ENUMS.exteriorWallMaterialSecondary],
        ['roof_design_type', STRUCTURE_ENUMS.roofDesignType],
        ['roof_material_type', STRUCTURE_ENUMS.roofMaterialType],
        ['flooring_material_primary', STRUCTURE_ENUMS.flooringMaterial],
        ['attachment_type', STRUCTURE_ENUMS.attachmentType],
      ]) {
        s[k] = s[k] == null ? null : ensureEnum(s[k], set);
      }
      return { buildingNumber, obj: s, src };
    });
  }

  const UTILITY_FIELDS = [
    'cooling_system_type', 'electrical_panel_capacity', 'electrical_panel_installation_date',
    'electrical_rewire_date', 'electrical_wiring_type', 'electrical_wiring_type_other_description', 'heating_fuel_type',
    'heating_system_type', 'hvac_capacity_kw', 'hvac_capacity_tons', 'hvac_condensing_unit_present', 'hvac_equipment_component',
    'hvac_equipment_manufacturer', 'hvac_equipment_model', 'hvac_installation_date', 'hvac_seer_rating', 'hvac_system_configuration',
    'hvac_unit_condition', 'hvac_unit_issues', 'plumbing_system_installation_date', 'plumbing_system_type',
    'plumbing_system_type_other_description', 'public_utility_type', 'sewer_connection_date', 'sewer_type',
    'smart_home_features', 'smart_home_features_other_description', 'solar_installation_date', 'solar_inverter_installation_date',
    'solar_inverter_manufacturer', 'solar_inverter_model', 'solar_inverter_visible', 'solar_panel_present', 'solar_panel_type',
    'solar_panel_type_other_description', 'water_connection_date', 'water_heater_installation_date', 'water_heater_manufacturer',
    'water_heater_model', 'water_source_type', 'well_installation_date',
  ];
  const UTILITY_ENUMS = {
    heatingSystemType: new Set(['ElectricFurnace', 'Electric', 'GasFurnace', 'Ductless', 'Radiant', 'Solar', 'HeatPump', 'Central', 'Baseboard', 'Gas']),
    heatingFuelType: new Set(['Electric', 'NaturalGas', 'Propane', 'Oil', 'Kerosene', 'WoodPellet', 'Wood', 'Geothermal', 'Solar', 'DistrictSteam', 'Other']),
    coolingSystemType: new Set(['CeilingFans', 'Electric', 'Ductless', 'Hybrid', 'CentralAir', 'WindowAirConditioner', 'WholeHouseFan', 'CeilingFan', 'GeothermalCooling', 'Zoned']),
    smartHomeFeatures: new Set(['Fireplace', 'Elevator', 'Escalator', 'Freight Elevator', 'Fire Sprinkler System', 'Sauna', 'Sound System', 'Exterior Lighting']),
  };

  function utilityOfBuilding(b, features) {
    if (!b.elements.length) return null;
    const det = (name) => b.elements.find((e) => e.element.toLowerCase() === name.toLowerCase())?.detail ?? '';
    const ht = det('Heating Type');
    let heating = null;
    if (/none/i.test(ht)) heating = null;
    else if (/(forced|frcd)/i.test(ht) && /not\s*duct/i.test(ht)) heating = 'Radiant';
    else if (/(forced|frcd)/i.test(ht) && /duct/i.test(ht)) heating = 'Central';
    else if (/heat\s*pump/i.test(ht)) heating = 'HeatPump';

    const hf = det('Heating Fuel');
    let fuel = null;
    if (/electric/i.test(hf)) fuel = 'Electric';
    else if (/gas/i.test(hf)) fuel = 'NaturalGas';
    else if (/propane/i.test(hf)) fuel = 'Propane';
    else if (/oil/i.test(hf)) fuel = 'Oil';
    else if (/kerosene/i.test(hf)) fuel = 'Kerosene';

    const ac = det('Air Cond');
    let cooling = null;
    if (/none/i.test(ac)) cooling = null;
    else if (/central|pack/i.test(ac)) cooling = 'CentralAir';
    else if (/wall/i.test(ac)) cooling = 'WindowAirConditioner';
    else if (/ductless|mini\s*split/i.test(ac)) cooling = 'Ductless';

    const u = emptyOf(UTILITY_FIELDS);
    u.heating_system_type = ensureEnum(heating, UTILITY_ENUMS.heatingSystemType);
    u.heating_fuel_type = ensureEnum(fuel, UTILITY_ENUMS.heatingFuelType);
    u.cooling_system_type = ensureEnum(cooling, UTILITY_ENUMS.coolingSystemType);
    u.hvac_condensing_unit_present = u.cooling_system_type ? (u.cooling_system_type === 'CentralAir' ? 'Yes' : 'No') : null;
    const smart = new Set();
    let solar = false;
    for (const ft of features) {
      const c = classifyExtraFeature(ft);
      if (!c) continue;
      c.utilitySmartFeatures.forEach((x) => smart.add(x));
      if (c.utilityAdjustments.solarPanelPresent) solar = true;
    }
    const sm = [...smart].filter((x) => UTILITY_ENUMS.smartHomeFeatures.has(x));
    if (sm.length) u.smart_home_features = sm;
    u.solar_panel_present = solar;
    u.solar_inverter_visible = false;
    return u;
  }

  function utilityRecords(parsed) {
    const { buildings, features } = parsed;
    const out = [];
    for (const b of buildings) {
      const own = featuresOfBuilding(features, b.number);
      const u = utilityOfBuilding(b, own);
      if (!u) continue;
      const first = (label) => elementLines(b, label).slice(0, 1);
      const featureLines = (pred) => linesOf(own.filter((ft) => { const c = classifyExtraFeature(ft); return c && pred(c); }));
      const src = {
        heating_system_type: first('Heating Type'),
        heating_fuel_type: first('Heating Fuel'),
        cooling_system_type: first('Air Cond'),
        hvac_condensing_unit_present: first('Air Cond'),
        smart_home_features: featureLines((c) => c.utilitySmartFeatures.length > 0),
        ...(u.solar_panel_present === true ? { solar_panel_present: featureLines((c) => !!c.utilityAdjustments.solarPanelPresent) } : {}),
      };
      out.push({ buildingNumber: b.number, obj: u, src });
    }
    return out;
  }

  const LAYOUT_FIELDS = [
    'adjustable_area_sq_ft', 'area_under_air_sq_ft', 'bathroom_renovation_date', 'building_number',
    'cabinet_style', 'clutter_level', 'condition_issues', 'countertop_material', 'decor_elements', 'design_style',
    'fixture_finish_quality', 'flooring_installation_date', 'flooring_material_type', 'flooring_wear', 'furnished',
    'has_windows', 'heated_area_sq_ft', 'installation_date', 'is_exterior', 'is_finished', 'kitchen_renovation_date',
    'lighting_features', 'livable_area_sq_ft', 'natural_light_quality', 'paint_condition', 'pool_condition', 'pool_equipment',
    'pool_installation_date', 'pool_surface_type', 'pool_type', 'pool_water_quality', 'safety_features', 'size_square_feet',
    'spa_installation_date', 'spa_type', 'space_index', 'space_type', 'space_type_index', 'story_type', 'total_area_sq_ft',
    'view_type', 'visible_damage', 'window_design_type', 'window_material_type', 'window_treatment_type',
  ];
  const LAYOUT_SPACE_TYPES = new Set([
    'Building', 'Living Room', 'Family Room', 'Great Room', 'Dining Room', 'Office Room',
    'Conference Room', 'Class Room', 'Plant Floor', 'Kitchen', 'Breakfast Nook', 'Pantry', 'Primary Bedroom', 'Secondary Bedroom',
    'Guest Bedroom', "Children's Bedroom", 'Nursery', 'Full Bathroom', 'Three-Quarter Bathroom', 'Half Bathroom / Powder Room',
    'En-Suite Bathroom', 'Jack-and-Jill Bathroom', 'Primary Bathroom', 'Laundry Room', 'Mudroom', 'Closet', 'Bedroom',
    'Walk-in Closet', 'Mechanical Room', 'Storage Room', 'Server/IT Closet', 'Home Office', 'Library', 'Den', 'Study',
    'Media Room / Home Theater', 'Game Room', 'Home Gym', 'Music Room', 'Craft Room / Hobby Room', 'Prayer Room / Meditation Room',
    'Safe Room / Panic Room', 'Wine Cellar', 'Bar Area', 'Greenhouse', 'Attached Garage', 'Detached Garage', 'Carport', 'Workshop',
    'Storage Loft', 'Porch', 'Screened Porch', 'Sunroom', 'Deck', 'Patio', 'Pergola', 'Balcony', 'Terrace', 'Gazebo', 'Pool House',
    'Outdoor Kitchen', 'Lobby / Entry Hall', 'Common Room', 'Utility Closet', 'Elevator Lobby', 'Mail Room', "Janitor's Closet",
    'Pool Area', 'Indoor Pool', 'Outdoor Pool', 'Hot Tub / Spa Area', 'Shed', 'Lanai', 'Open Porch', 'Enclosed Porch', 'Attic',
    'Enclosed Cabana', 'Attached Carport', 'Detached Carport', 'Detached Utility Closet', 'Jacuzzi', 'Courtyard', 'Open Courtyard',
    'Screen Porch (1-Story)', 'Screen Enclosure (2-Story)', 'Screen Enclosure (3-Story)', 'Screen Enclosure (Custom)',
    'Lower Garage', 'Lower Screened Porch', 'Stoop', 'First Floor', 'Second Floor', 'Third Floor', 'Fourth Floor', 'Floor',
    'Basement', 'Sub-Basement', 'Living Area',
  ]);
  const BEDROOM_LIKE = new Set(['Bedroom', 'Primary Bedroom', 'Secondary Bedroom', 'Guest Bedroom', "Children's Bedroom", 'Nursery', 'Living Area']);
  const CHILD_PRIORITY = new Map([['Primary Bedroom', 1], ['Bedroom', 2], ['Primary Bathroom', 3], ['Full Bathroom', 4], ['Half Bathroom / Powder Room', 5], ['Living Area', 6], ['Kitchen', 7]]);
  const prio = (t) => CHILD_PRIORITY.get(t) ?? 100;
  const BUILDING_LIMITS = { maxLayouts: 400 };

  function adjustSpaceType(spaceType, usage) {
    if (!usage || !BEDROOM_LIKE.has(spaceType)) return spaceType;
    if (usage.includes('school') || usage.includes('university') || usage.includes('college')) return 'Class Room';
    if (usage.includes('office')) return 'Office Room';
    return spaceType;
  }

  function assignSpaceTypeIndexes(entries) {
    const byId = new Map(entries.map((e) => [e.localId, e]));
    const kids = new Map();
    const roots = [];
    for (const e of entries) {
      if (e.parentLocalId && byId.has(e.parentLocalId)) {
        if (!kids.has(e.parentLocalId)) kids.set(e.parentLocalId, []);
        kids.get(e.parentLocalId).push(e.localId);
      } else {
        roots.push(e.localId);
      }
    }
    roots.sort((a, b) => {
      const ta = byId.get(a).record.space_type;
      const tb = byId.get(b).record.space_type;
      if (ta === 'Building' && tb !== 'Building') return -1;
      if (ta !== 'Building' && tb === 'Building') return 1;
      return a.localeCompare(b);
    });
    const walk = (id, path) => {
      const byType = new Map();
      for (const k of kids.get(id) || []) {
        const t = byId.get(k).record.space_type;
        if (!byType.has(t)) byType.set(t, []);
        byType.get(t).push(k);
      }
      byType.forEach((ids) => ids.sort((a, b) => a.localeCompare(b)));
      [...byType.keys()].sort((a, b) => (prio(a) - prio(b)) || a.localeCompare(b)).forEach((t) => {
        byType.get(t).forEach((k, i) => {
          const p = path.concat(String(i + 1));
          byId.get(k).record.space_type_index = p.join('.');
          walk(k, p);
        });
      });
    };
    roots.forEach((id, i) => {
      byId.get(id).record.space_type_index = String(i + 1);
      walk(id, [String(i + 1)]);
    });
  }

  function layoutRecords(parsed, propertyUsageType, limits = BUILDING_LIMITS) {
    const { buildings, features, condo } = parsed;
    const usage = typeof propertyUsageType === 'string' ? propertyUsageType.trim().toLowerCase() : '';
    const run = (buildingsOnly) => {
      const entries = [];
      let counter = 0;
      const buildingLocal = new Map();
      const add = (localId, spaceType, overrides, parentLocalId = null, src = {}) => {
        const t = adjustSpaceType(spaceType, usage);
        if (!LAYOUT_SPACE_TYPES.has(t)) return null;
        counter += 1;
        const record = { ...emptyOf(LAYOUT_FIELDS), space_type: t, space_index: counter, is_finished: true, is_exterior: false, ...overrides };
        const e = { localId, parentLocalId, record, src };
        entries.push(e);
        return e;
      };
      buildings.forEach((b, index) => {
        const localId = `building_${index + 1}`;
        const bn = b.number;
        let totalGross = null;
        let totalHeated = null;
        let totalEffective = null;
        if (b.areas.length) {
          totalGross = b.areas.reduce((s, a) => s + (a.gross ?? 0), 0);
          totalHeated = b.areas.reduce((s, a) => s + (a.heated ?? 0), 0);
          totalEffective = b.areas.reduce((s, a) => s + (a.effective ?? 0), 0);
        }
        const floorAreas = [];
        for (const a of b.areas) {
          let floor = null;
          if (/base/i.test(a.type)) floor = 1;
          const m = a.type.match(/upper\s*story\s*(\d+)/i);
          if (m) floor = 1 + Number(m[1]);
          if (floor != null) floorAreas.push({ floor, gross: a.gross, heated: a.heated, effective: a.effective, line: a.line });
        }
        let beds = 0;
        let baths = 0;
        let stories = null;
        let hasBed = false;
        let hasBath = false;
        for (const a of b.attributes) {
          if (/bedroom/i.test(a.label)) { hasBed = true; if (a.value != null) beds = Math.max(0, Math.round(a.value)); }
          if (/bath/i.test(a.label)) { hasBath = true; if (a.value != null) baths = Number(a.value); }
          if (/stories/i.test(a.label) && a.value != null) stories = Math.round(a.value);
        }
        if (buildings.length === 1 && !hasBed && condo.beds != null) beds = Math.max(0, Math.round(condo.beds));
        if (buildings.length === 1 && !hasBath && condo.baths != null) baths = Number(condo.baths);
        const useCode = b.typeCode.match(/^(\d{2})\d{2}$/);
        if (useCode && Number(useCode[1]) >= 10 && !hasBed) baths = 0;
        if (!floorAreas.length && stories && stories > 0) for (let f = 1; f <= stories; f += 1) floorAreas.push({ floor: f, gross: null, heated: null, effective: null });
        if (totalGross == null && floorAreas.length) totalGross = floorAreas.reduce((s, fa) => s + (fa.gross ?? 0), 0);
        if (totalHeated == null && floorAreas.length) totalHeated = floorAreas.reduce((s, fa) => s + (fa.heated ?? 0), 0);
        if (totalEffective == null && floorAreas.length) {
          const eff = floorAreas.map((fa) => fa.effective).filter((v) => v != null);
          if (eff.length) totalEffective = eff.reduce((s, v) => s + v, 0);
        }
        const areaLines = b.areas.length ? linesOf(b.areas) : linesOf(b.attributes.filter((a) => /stories/i.test(a.label)));
        const be = add(
          localId,
          'Building',
          {
            building_number: bn,
            total_area_sq_ft: int(totalGross),
            size_square_feet: int(totalGross),
            livable_area_sq_ft: int(totalHeated),
            area_under_air_sq_ft: int(totalHeated),
            heated_area_sq_ft: int(totalHeated),
            adjustable_area_sq_ft: int(totalEffective),
          },
          null,
          {
            building_number: [b.line],
            ...Object.fromEntries(['total_area_sq_ft', 'size_square_feet', 'livable_area_sq_ft', 'area_under_air_sq_ft', 'heated_area_sq_ft', 'adjustable_area_sq_ft'].map((k) => [k, areaLines])),
          },
        );
        buildingLocal.set(bn, be.localId);
        if (buildingsOnly) return;
        const pending = [];
        let seq = 0;
        const queue = (id, t, o, src = {}) => pending.push({ id, t, o: { building_number: bn, ...o }, seq: (seq += 1), src: { building_number: [b.line], ...src } });
        const sizeSrc = (ls) => Object.fromEntries(['size_square_feet', 'heated_area_sq_ft', 'livable_area_sq_ft', 'area_under_air_sq_ft', 'adjustable_area_sq_ft'].map((k) => [k, ls]));
        const sorted = floorAreas.slice().sort((a, c) => a.floor - c.floor);
        let living = false;
        sorted.forEach((fa, i) => {
          if (fa.heated == null || fa.heated <= 0) return;
          living = true;
          const h = Math.round(fa.heated);
          queue(sorted.length > 1 ? `${localId}_living_${i + 1}` : `${localId}_living`, 'Living Area', { size_square_feet: h, heated_area_sq_ft: h, livable_area_sq_ft: h, area_under_air_sq_ft: h, adjustable_area_sq_ft: int(fa.effective) }, sizeSrc(fa.line != null ? [fa.line] : []));
        });
        if (!living && totalHeated != null && totalHeated > 0) {
          const h = Math.round(totalHeated);
          queue(`${localId}_living`, 'Living Area', { size_square_feet: h, heated_area_sq_ft: h, livable_area_sq_ft: h, area_under_air_sq_ft: h, adjustable_area_sq_ft: int(totalEffective) }, sizeSrc(areaLines));
        }
        const countLines = (re, condoUsed) => (b.attributes.some((a) => re.test(a.label)) ? linesOf(b.attributes.filter((a) => re.test(a.label))) : condoUsed && condo.line != null ? [condo.line] : []);
        const bedSrc = { space_type: countLines(/bedroom/i, buildings.length === 1) };
        const bathSrc = { space_type: countLines(/bath/i, buildings.length === 1) };
        for (let i = 0; i < beds; i += 1) queue(i === 0 ? `${localId}_primary_bedroom` : `${localId}_bedroom_${i + 1}`, i === 0 ? 'Primary Bedroom' : 'Bedroom', {}, bedSrc);
        const full = Math.floor(baths);
        for (let i = 0; i < full; i += 1) queue(`${localId}_bathroom_${i + 1}`, i === 0 ? 'Primary Bathroom' : 'Full Bathroom', {}, bathSrc);
        if (baths - full >= 0.5) queue(`${localId}_half_bath`, 'Half Bathroom / Powder Room', {}, bathSrc);
        pending.sort((a, c) => (prio(a.t) - prio(c.t)) || (a.seq - c.seq)).forEach((c) => add(c.id, c.t, c.o, localId, c.src));
      });
      if (!buildingsOnly) {
        const only = buildingLocal.size === 1 ? [...buildingLocal.entries()][0] : null;
        features.forEach((ft, index) => {
          const c = classifyExtraFeature(ft);
          if (!c || !c.layout.length) return;
          const parent = (ft.buildingNumber != null && buildingLocal.get(ft.buildingNumber)) || (only ? only[1] : null);
          const bn = ft.buildingNumber != null ? ft.buildingNumber : parent && only ? only[0] : null;
          let area = null;
          if (ft.totalUnits != null && ft.totalUnits > 0) area = ft.totalUnits;
          else if (ft.length > 0 && ft.width > 0) area = ft.length * ft.width;
          c.layout.forEach((li, j) => add(
            c.layout.length === 1 ? `extra_feature_layout_${index + 1}` : `extra_feature_layout_${index + 1}_${j + 1}`,
            li.spaceType,
            { building_number: bn, size_square_feet: int(area), total_area_sq_ft: int(area), is_finished: li.isFinished, is_exterior: li.isExterior },
            parent,
            Object.fromEntries(['space_type', 'size_square_feet', 'total_area_sq_ft', 'is_finished', 'is_exterior', ...(ft.buildingNumber != null ? ['building_number'] : [])].map((k) => [k, [ft.line]])),
          ));
        });
      }
      return { entries, buildingLocal };
    };
    let res = run(!!limits.buildingsOnly);
    let capped = !!limits.buildingsOnly;
    if (!capped && res.entries.length > limits.maxLayouts) { res = run(true); capped = true; }
    if (res.entries.length > limits.maxLayouts) res.entries = res.entries.slice(0, limits.maxLayouts);
    assignSpaceTypeIndexes(res.entries);
    const idx = new Map(res.entries.map((e, i) => [e.localId, i]));
    const links = [];
    res.entries.forEach((e, i) => { if (e.parentLocalId && idx.has(e.parentLocalId)) links.push([idx.get(e.parentLocalId), i]); });
    const buildingIndexOf = {};
    for (const [bn, lid] of res.buildingLocal) if (idx.has(lid)) buildingIndexOf[bn] = idx.get(lid);
    return { layouts: res.entries.map((e) => e.record), srcs: res.entries.map((e) => e.src), links, buildingIndexOf, capped };
  }

  function buildingGroup(lines, propertyUsageType, { property = 'property', maxFiles = 400, maxLayouts = BUILDING_LIMITS.maxLayouts } = {}) {
    const parsed = { buildings: parseBuildings(lines), features: parseExtraFeatures(lines), condo: parseCondo(lines) };
    const structures = structureRecords(parsed);
    const utilities = utilityRecords(parsed);
    const assemble = (lay) => {
      const entities = [];
      const relationships = [];
      const mapped = [];
      const lname = lay.layouts.map((obj, i) => {
        const n = `layout_${i + 1}`;
        entities.push({ name: n, obj });
        mapped.push({ entity: n, src: lay.srcs[i] });
        return n;
      });
      const child = new Set(lay.links.map(([, c]) => c));
      lay.layouts.forEach((_, i) => { if (!child.has(i)) relationships.push({ type: 'property_has_layout', from: property, to: lname[i] }); });
      lay.links.forEach(([p, c]) => relationships.push({ type: 'layout_has_layout', from: lname[p], to: lname[c] }));
      const hang = (list, prefix, type, fallbackType) => {
        let n = 0;
        let onProperty = false;
        for (const r of list) {
          const li = lay.buildingIndexOf[r.buildingNumber];
          if (li == null && onProperty) continue;
          const name = `${prefix}_${++n}`;
          entities.push({ name, obj: r.obj });
          mapped.push({ entity: name, src: r.src });
          if (li != null) relationships.push({ type, from: lname[li], to: name });
          else { relationships.push({ type: fallbackType, from: property, to: name }); onProperty = true; }
        }
      };
      hang(structures, 'structure', 'layout_has_structure', 'property_has_structure');
      hang(utilities, 'utility', 'layout_has_utility', 'property_has_utility');
      return { entities, relationships, mapped };
    };
    const files = (g) => g.entities.length + g.relationships.length;
    const full = layoutRecords(parsed, propertyUsageType, { maxLayouts });
    let g = assemble(full);
    if (files(g) > maxFiles && !full.capped) {
      g = assemble(layoutRecords(parsed, propertyUsageType, { maxLayouts, buildingsOnly: true }));
    }
    const parcelStructure = () => ({ ...emptyOf(STRUCTURE_FIELDS), number_of_buildings: parsed.buildings.length });
    const parcelStructureSrc = { entity: 'structure_1', src: { number_of_buildings: linesOf(parsed.buildings) } };
    if (files(g) > maxFiles) {
      const lay = layoutRecords(parsed, propertyUsageType, { maxLayouts, buildingsOnly: true });
      g = assemble({ ...lay, links: [], buildingIndexOf: {} });
      g = {
        entities: g.entities.filter((e) => e.name.startsWith('layout_')),
        relationships: g.relationships.filter((r) => r.type === 'property_has_layout'),
        mapped: g.mapped.filter((m) => m.entity.startsWith('layout_')).concat([parcelStructureSrc]),
      };
      g.entities.push({ name: 'structure_1', obj: parcelStructure() });
      g.relationships.push({ type: 'property_has_structure', from: property, to: 'structure_1' });
    }
    if (files(g) > maxFiles) {
      g = {
        entities: [{ name: 'structure_1', obj: parcelStructure() }],
        relationships: [{ type: 'property_has_structure', from: property, to: 'structure_1' }],
        mapped: [parcelStructureSrc],
      };
    }
    return g;
  }

  return { buildingGroup };
})();

// === Owners ===
const MASK_WORD = /\b(CONFIDENTIAL|PROTECTED|REDACTED|WITHHELD)\b/i;
const MASK_ALLOW = /\b(L ?L ?C|INC|CORP|CORPORATION|CO|COMPANY|LTD|L ?P|LLP|TRUST|HOLDINGS?|PROPERT(Y|IES|IE)|STORAGE|HARBOR|ACCOUNTING|ASSOC|ASSOCIATES?|ASSOCIATION|ASSN|SERVICES?|GROUP|PARTNERS|SERIES|BANK|CHURCH|FUND|FOUNDATION)\b|\bA PROTECTED$/i;
const isMask = (v) => { const t = str(v); return !!t && MASK_WORD.test(t) && !MASK_ALLOW.test(t); };
const ORG = /(^\d)|(^THE\b)|\b(L ?L ?C|L ?L ?L ?P|INC|INCORPORATED|CORP|CORPORATION|CO|COMPANY|L ?P|LLP|LTD|LIMITED|TRUST|TRUSTEES?|TR|TRS|TRE|TTEE|TTEES|BANK|BANCORP|ASSN|ASSOC|ASSOCIATES?|ASSOCIATION|REALTY|HOLDINGS?|PROPERTIES|PROPERTY|PROP|PROPS|DEVELOPMENT|DEV|DEVELOPERS?|MANAGEMENT|MGMT|GROUP|ENTERPRISES?|PARTNERS|PARTNERSHIP|PTNRSHP|CHURCH|TEMPLE|SYNAGOGUE|CONGREGATION|SOCIETY|FOUNDATION|AUTHORITY|DISTRICT|DIST|TOWN|VILLAGE|CITY|COUNTY|CNTY|STATE|SCHOOL|UNIVERSITY|COLLEGE|HOSPITAL|CLUB|FUND|INSTITUTE|CENTER|CENTRE|RAILROAD|RAILWAY|DEPT|DEPARTMENT|ELECTRIC|GAS|WATER|TELEPHONE|CONDO|CONDOMINIUM|HOMEOWNERS|HOA|POA|ESTATE|ESTATES|EST|SERVICES?|SYSTEMS?|NATIONAL|AMERICA|AMERICAN|UNITED|USA|INTERNATIONAL|INTL|MAINTENANCE|CIVIC|COMMUNITY|HOMES|BUILDERS|CONSTRUCTION|INVESTMENTS?|INVESTORS?|CAPITAL|VENTURES?|FUNDING|MINISTRIES|MINISTRY|HEIRS|RENTALS?|LEASING|DST|UNKNOWN|FLORIDA|FL|TIITF|BOARD|BD|COMMISSION|COMMISSIONERS|PLLC|PC|PA|FAMILY|LIVING|REVOCABLE|REV|IRREVOCABLE|IRREV|BAPTIST|METHODIST|CATHOLIC|LUTHERAN|PRESBYTERIAN|EPISCOPAL|ARCHDIOCESE|DIOCESE|CEMETERY|PARK|OWNERS|REAL|LAND|LANDS|RANCH|FARMS?|GROVES?|NURSERY|AUTO|MOTORS|STORAGE|APARTMENTS?|APTS|HUD|SECRETARY|FEDERAL|MORTGAGE|FINANCIAL|FINANCE|CREDIT|UNION|LOAN|SAVINGS|INSURANCE|N ?A|FSB|PLAZA|MALL|SHOPPES?|CENTERS?|RESORT|HOTEL|MOTEL|INN|MARINA|YACHT|GOLF|COUNTRY|VILLAS?|TOWNHOMES?|ASSO|ASSC|SUBDIVISION|UTILITIES|UTILITY|COOPERATIVE|CO-?OP|TRANSPORTATION|HIGHWAY|AIRPORT|PORT|HOUSING|REDEVELOPMENT|AGENCY|GOVERNMENT|GOVT|US|U S A?|STATES|ARMY|NAVY|VETERANS|LODGE|POST|LEGION|ELKS|MOOSE|VFW|FRATERNAL|ORDER|SOLUTIONS|ENERGY|POWER|LIGHT|COMMUNICATIONS|TELECOM|WIRELESS|TOWERS?|PIPELINE|MINING|MATERIALS|INDUSTRIES|INDUSTRIAL|MANUFACTURING|MFG|PRODUCTS|SUPPLY|DISTRIBUTORS?|WHOLESALE|RETAIL|STORES?|MARKETS?|RESTAURANTS?|FOODS?|MEDICAL|HEALTH|HEALTHCARE|CLINIC|DENTAL|PHARMACY|LABORATORIES|LABS|ACADEMY|LEARNING|DAYCARE|CHILDCARE|STUDIOS?|GALLERY|MUSEUM|LIBRARY|THEATRE|THEATER|CINEMA|BROADCASTING|MEDIA|PUBLISHING|PRESS|AIRLINES|AVIATION|MARINE|SHIPPING|LOGISTICS|TRUCKING|FREIGHT|TOWING|PARKING|GARAGE|CAR WASH|LAUNDRY|CLEANERS|SALON|SPA|FITNESS|GYM|ORTHODOX|CHRISTIAN|ASSEMBLY|CHAPEL|FELLOWSHIP|MISSION|TABERNACLE|PENTECOSTAL|ADVENTIST|MOSQUE|ISLAMIC|JEWISH|HEBREW|GOD|CHRIST|PUBLIC)\b/;
const NAME_TOKEN = /^[A-Z]+(['\-][A-Z]+)*$/;
const SUFFIX = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' };
const PARTICLES = ['DE LA', 'DE LOS', 'DE LAS', 'DEL', 'DE', 'VAN DER', 'VAN DEN', 'VAN', 'VON', 'MC', 'ST', 'MAC', 'LA', 'LE', 'DI', 'DA', 'DOS', 'SAN'];
const NOISE = /\b(ET ?AL|ET ?UX|ET ?VIR|H ?\/ ?W|H ?& ?W|W ?\/ ?H|JT ?RS|JTWROS|JTRS|T ?\/ ?E|TBE|TIC|L ?\/ ?E|H ?\/ ?E|LIFE EST(ATE)?)\b\.?|\(.*?\)/g;
const ownerLine = (raw) => String(raw ?? '').replace(/(^|\s)(R\/S|T\/C|B\/E|J\/T|T\/E|JTR\/S|JT\/RS)(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();

function parseOwner(raw) {
  const name = str(raw);
  if (!name) return null;
  const upName = name.toUpperCase();
  if (/^(UNKNOWN|UNKNOWN OWNER|OWNER UNKNOWN|NONE|N\/A|NA)$/.test(upName) || isMask(upName)) return null;
  if (ORG.test(upName)) return { kind: 'company', name };
  const parts = upName.split(/\s*[&;+]\s*|\s+AND\s+/);
  const first = parts[0].replace(NOISE, ' ').replace(/[.]/g, ' ').replace(/\s+/g, ' ').trim();
  let last = null;
  let rest;
  if (first.includes(',')) {
    const [l, ...r] = first.split(',');
    if (r.length !== 1) return null;
    last = l.trim();
    rest = r[0].trim().split(' ').filter(Boolean);
    if (rest.length > 1 && rest.at(-1) === 'LE') rest.pop();
  } else {
    let toks = first.split(' ').filter(Boolean);
    if (toks.length > 2 && toks.at(-1) === 'LE') toks.pop();
    if (toks.length < 2) return null;
    for (const p of PARTICLES) {
      const pt = p.split(' ');
      if (toks.length > pt.length + 1 && pt.every((x, i) => toks[i] === x)) {
        last = toks.slice(0, pt.length + 1).join(' ');
        toks = toks.slice(pt.length + 1);
        break;
      }
    }
    if (!last) { last = toks[0]; toks = toks.slice(1); }
    rest = toks;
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

const DEED_TYPE = {
  WD: 'Warranty Deed', SW: 'Special Warranty Deed', QC: 'Quitclaim Deed', TD: 'Tax Deed',
  RW: 'Right of Way Deed', AG: 'Contract for Deed', MS: 'Miscellaneous',
};
const NOT_A_TRANSFER = new Set(['PB']);
const LOT_NULLS = [
  'lot_length_feet', 'lot_width_feet', 'landscaping_features', 'view', 'fencing_type',
  'fence_height', 'fence_length', 'driveway_material', 'driveway_condition', 'lot_condition_issues',
];
const TAX_NULLS = { monthly_tax_amount: null, period_start_date: null, period_end_date: null };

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

export async function handler({ input, readCapture, writeJson, writeRelationship, map, reject }) {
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
  if (typeof re !== 'string' || !re) {
    throw new Error('roll-current capture is missing string parcel_identifier');
  }
  if (input.parcel?.parcel_identifier != null && typeof input.parcel.parcel_identifier !== 'string') {
    throw new Error('input.parcel.parcel_identifier must be a string');
  }
  const currLines = currData.lines;
  if (!Array.isArray(currLines)) {
    throw new Error(`${re}: roll-current capture is missing lines array`);
  }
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

  // Optional prior roll
  const priorEntry = capByName.get(CAP_PRIOR) || null;
  let priorData = null;
  let priorDoc = null;
  if (priorEntry) {
    if (!priorEntry.request) throw new Error('roll-prior capture is missing originating request');
    priorDoc = input.capture_documents?.[CAP_PRIOR];
    if (!priorDoc) throw new Error('Expected embedded source_document for roll-prior (--embed-captures)');
    priorData = JSON.parse(await readCapture(CAP_PRIOR));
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

  // Optional sales capture
  const salesEntry = capByName.get(CAP_SALES) || null;
  let salesData = null;
  let salesDoc = null;
  if (salesEntry) {
    if (!salesEntry.request) throw new Error('sales capture is missing originating request');
    salesDoc = input.capture_documents?.[CAP_SALES];
    if (!salesDoc) throw new Error('Expected embedded source_document for sales (--embed-captures)');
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

  // Build property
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

  // Site address (required by County schema; never fabricate or substitute mailing address)
  const r4At = recsAtRoll(currLines, '00004');
  const siteRes = buildNormalizedSiteAddress(siteParts(currLines), property, homesAtStreet);
  if (!siteRes.ok) {
    if (!SITE_ADDRESS_REASONS.has(siteRes.reason)) {
      throw new Error(`Unexpected Duval site address reason: ${siteRes.reason}`);
    }
    return reject(siteRes.reason);
  }
  const normalizedAddress = siteRes.address;

  // Location (TRS from 00001; required by County schema)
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

  // Output writers & provenance links
  const entities = [];
  const relationships = [];
  const rc = {};
  const mappedNotes = [];

  const ent = (name, obj, reqName, clsOverride = null) => {
    entities.push({ name, obj, reqName, clsOverride });
    return name;
  };
  const rel = (type, from, to) => {
    rc[type] = (rc[type] || 0) + 1;
    relationships.push({ type, name: `relationship_${type}_${rc[type]}`, from, to });
  };
  const note = (entity, fields, capture, lineIndexes, cls = null) => {
    for (const r of lineIndexes) {
      const i = typeof r === 'number' ? r : r?.line;
      if (i != null) mappedNotes.push({ entity, capture, path: ['lines', i], fields, cls });
    }
  };

  const REQ_CURR = 'source_http_request_roll_current';
  const REQ_PRIOR = 'source_http_request_roll_prior';
  const REQ_SALES = 'source_http_request_sales';

  // Core entities from roll-current
  ent('property', property, REQ_CURR);
  ent('normalized_address', normalizedAddress, REQ_CURR);
  rel('property_has_address', 'property', 'normalized_address');
  ent('location', location, REQ_CURR);
  rel('property_has_location', 'property', 'location');
  ent('parcel', { parcel_identifier: re }, REQ_CURR);
  rel('property_has_parcel', 'property', 'parcel');

  note('property', ['parcel_identifier', 'property_type', 'property_usage_type', 'ownership_estate_type', 'build_status', 'subdivision'], CAP_CURRENT, [p1Line]);
  if (!(code && VACANT.has(code))) note('property', ['build_status'], CAP_CURRENT, b5At);
  note('property', ['property_structure_built_year', 'property_effective_built_year'], CAP_CURRENT, b5At.slice(0, 1));
  note('property', ['livable_floor_area'], CAP_CURRENT, b5At);
  note('property', ['number_of_units'], CAP_CURRENT, rmAt);
  note('property', ['property_legal_description_text'], CAP_CURRENT, legalAt);
  note('property', ['zoning'], CAP_CURRENT, zoningAt.slice(0, 1));
  note('normalized_address', ['street_number', 'street_pre_directional_text', 'street_name', 'street_suffix_type', 'street_post_directional_text', 'unit_identifier', 'city_name', 'postal_code', 'plus_four_postal_code'], CAP_CURRENT, r4At.slice(0, 1));
  note('location', ['section', 'township', 'range'], CAP_CURRENT, [p1Line]);
  note('parcel', ['parcel_identifier'], CAP_CURRENT, [p1Line]);

  // Lot from roll-current 00001
  const sqft = num(f1('landSqft'));
  if (sqft != null && Math.round(sqft) >= 1) {
    const acres = Math.round((sqft / 43560) * 1e4) / 1e4;
    ent('lot', {
      ...nulls(LOT_NULLS),
      lot_area_sqft: Math.round(sqft),
      lot_size_acre: acres,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    }, REQ_CURR);
    rel('property_has_lot', 'property', 'lot');
    note('lot', ['lot_area_sqft', 'lot_size_acre', 'lot_type'], CAP_CURRENT, [p1Line]);
  }

  // Tax rows: prior certified roll (if present) then current certified roll
  let tn = 0;
  const rollInputs = [];
  if (priorData) rollInputs.push({ data: priorData, cap: CAP_PRIOR, req: REQ_PRIOR });
  rollInputs.push({ data: currData, cap: CAP_CURRENT, req: REQ_CURR });

  for (const { data, cap, req } of rollInputs) {
    const r01 = recsAtRoll(data.lines, '00001')[0];
    if (!r01) continue;
    const v = (k) => num(r01.f[R1[k]]);
    const vals = { assessed: v('assessed'), building: v('building'), market: v('market'), school: v('schoolTaxable'), taxable: v('taxable') };
    if (Object.values(vals).some((x) => x == null)) continue;
    const r12 = recsAtRoll(data.lines, '00012');
    const land = r12.length ? r12.reduce((s, x) => s + (num(x.f[R12.value]) ?? 0), 0) : null;
    const tName = `tax_${++tn}`;
    ent(tName, {
      tax_year: data.tax_year,
      property_assessed_value_amount: vals.assessed,
      property_building_amount: vals.building,
      property_market_value_amount: vals.market,
      school_taxable_value_amount: vals.school,
      property_taxable_value_amount: vals.taxable,
      county_taxable_value_amount: vals.taxable,
      ...(land != null ? { property_land_amount: land } : {}),
      ...TAX_NULLS,
    }, req);
    rel('property_has_tax', 'property', tName);
    note(tName, ['property_assessed_value_amount', 'property_building_amount', 'property_market_value_amount', 'school_taxable_value_amount', 'property_taxable_value_amount', 'county_taxable_value_amount'], cap, [r01.line]);
    if (r12.length) note(tName, ['property_land_amount'], cap, r12);
  }

  // Sales history and deeds from fixed-width sales file (00003 records)
  if (salesData) {
    const seen = new Set();
    const sLines = saleLineIndexes(salesData.lines);
    let sn = 0;
    for (const [ri, line] of saleRecords(salesData.lines).entries()) {
      if (!line.startsWith('00003')) continue;
      const sf = (k) => str(saleField(line, k));
      const ins = sf('instrument');
      if (ins && NOT_A_TRANSFER.has(ins)) continue;
      const dk = [sf('book'), sf('page'), ins, sf('date'), sf('price')].map((x) => x ?? '').join('|');
      if (seen.has(dk)) continue;
      seen.add(dk);
      const date = usDate(sf('date'), salesData.file_date ?? null);
      const pr = sf('price');
      const price = pr && /^[0-9]+$/.test(pr) && Number(pr) > 0 ? Number(pr) : null;
      const known = (val) => (val && !/^9{5,}$/.test(val) ? val : null);
      const book = known(strip0(sf('book')));
      const page = known(strip0(sf('page')));
      const deed = book && page ? { book, page, ...(ins && DEED_TYPE[ins] ? { deed_type: DEED_TYPE[ins] } : {}) } : null;
      if (!date && price == null && !deed) continue;

      const shName = `sales_history_${++sn}`;
      ent(shName, {
        ownership_transfer_date: date,
        ...(price != null ? { purchase_price_amount: price } : {}),
      }, REQ_SALES);
      rel('property_has_sales_history', 'property', shName);
      note(shName, ['ownership_transfer_date', 'purchase_price_amount'], CAP_SALES, sLines[ri]);
      if (deed) {
        const dName = `deed_${sn}`;
        ent(dName, deed, REQ_SALES);
        rel('sales_history_has_deed', shName, dName);
        note(dName, ['book', 'page', 'deed_type'], CAP_SALES, sLines[ri]);
      }
    }
  }

  // Current roll owners (00003) linked directly to property; normalized mailing address only when parseable
  const ownerRecs = recsAtRoll(currLines, '00003').sort((a, b) => Number(a.f[2]) - Number(b.f[2]));
  const parsedOwners = [];
  const ownerLineGroups = [];
  for (const r of ownerRecs) {
    const raw = r.f.slice(3).join('|');
    const o = parseOwner(ownerLine(raw));
    if (!o) continue;
    const same = parsedOwners.findIndex((x) => JSON.stringify(x) === JSON.stringify(o));
    if (same < 0) {
      parsedOwners.push(o);
      ownerLineGroups.push([r.line]);
    } else {
      ownerLineGroups[same].push(r.line);
    }
  }
  const mailingAddr = buildNormalizedMailingAddress(p1);
  let mailName = null;
  let pn = 0;
  let cn = 0;
  for (const [idx, o] of parsedOwners.entries()) {
    const oName = o.kind === 'company' ? `company_${++cn}` : `person_${++pn}`;
    ent(
      oName,
      o.kind === 'company'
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
      REQ_CURR,
    );
    rel(`${o.kind}_has_property`, oName, 'property');
    note(oName, o.kind === 'company' ? ['name'] : ['first_name', 'last_name', 'middle_name', 'suffix_name'], CAP_CURRENT, ownerLineGroups[idx]);
    if (mailingAddr) {
      if (!mailName) {
        mailName = ent('mailing_address_1', mailingAddr, REQ_CURR, 'normalized_address');
        note(mailName, ['street_number', 'street_pre_directional_text', 'street_name', 'street_suffix_type', 'street_post_directional_text', 'unit_identifier', 'city_name', 'state_code', 'postal_code', 'plus_four_postal_code'], CAP_CURRENT, [p1Line], 'normalized_address');
      }
      rel(`${o.kind}_has_mailing_address`, oName, mailName);
    }
  }

  // Buildings: structure, utility, layout (00005-00011)
  const bg = buildingGroup(currLines, property.property_usage_type, {
    property: 'property',
    maxFiles: Math.max(0, OUTPUT_FILE_LIMIT - 10 - entities.length - relationships.length),
  });
  for (const e of bg.entities) ent(e.name, e.obj, REQ_CURR);
  for (const r of bg.relationships) rel(r.type, r.from, r.to);
  for (const m of bg.mapped) {
    for (const [field, idxs] of Object.entries(m.src || {})) {
      note(m.entity, [field], CAP_CURRENT, idxs);
    }
  }

  // Write source_http_request entities and link to their embedded source_documents
  await writeJson(REQ_CURR, currEntry.request);
  rel('source_http_request_has_source_document', REQ_CURR, currDoc);
  if (priorEntry) {
    await writeJson(REQ_PRIOR, priorEntry.request);
    rel('source_http_request_has_source_document', REQ_PRIOR, priorDoc);
  }
  if (salesEntry) {
    await writeJson(REQ_SALES, salesEntry.request);
    rel('source_http_request_has_source_document', REQ_SALES, salesDoc);
  }

  // Write all domain entities and link each to its originating source_http_request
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

  // Record mapped work against exact JSON paths in each capture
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
}
