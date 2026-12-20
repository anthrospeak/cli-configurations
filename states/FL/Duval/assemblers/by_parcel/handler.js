// Duval County, FL — Offline ordered streaming assembler for DCPAO bulk archives.
// Merges current certified pipe roll, prior certified pipe roll, and fixed-width
// instrument sales strictly on exact string RE parcel numbers parsed from file contents.
// First-acquisition scope: no previously published Seed anchor or registered geometry.
//
// Validation & confidentiality assumptions:
// - All three required bulk feeds (current roll, prior roll, sales) must be non-empty
//   and contain real records (sales must contain at least one 00003 transfer record);
//   individual parcels may still legitimately lack prior-roll or sales matches.
// - Every parcel group in BOTH certified pipe rolls must contain strictly one non-truncated
//   00001 parcel header (>= 30 pipe fields through landSqft in the 31-field DCPAO layout)
//   with an explicit Y/N confidentiality flag at field 6. Duplicate/conflicting, missing,
//   or truncated headers and known record types fail closed before any archive is emitted.
// - Multiple 00004 site-address rows per parcel (e.g., multi-building parcels) are allowed.
// - Clearly confidential parcels (current 00001 field 6 = Y) are omitted entirely (no
//   parcel archive emitted, counted in stats.confidential_parcels_omitted).
// - Prior-only confidential evidence (current 00001 field 6 = N while prior 00001 field 6
//   = Y) is handled conservatively by omitting the entire parcel archive (counted in
//   stats.confidential_prior_only_omitted) so restricted prior-roll or related sales data
//   cannot be embedded in an assembled archive or downstream CAR.
// - Optional verification subset mode (params.verification_ids: 1..25 unique exact string
//   Duval RE identifiers matching /^[0-9]{10}R$/) preserves full 3-stream validation, full
//   current-roll street counts in pass 1, sorted pass 2 merge, and confidential omissions,
//   failing closed if any requested identifier is absent from appraiser_roll_current.

const SOURCE_CURRENT = 'appraiser_roll_current';
const SOURCE_PRIOR = 'appraiser_roll_prior';
const SOURCE_SALES = 'appraiser_sales';

const ALLOWED_PARAMS = new Set(['current_tax_year', 'prior_tax_year', 'sales_file_date', 'verification_ids']);
const MAX_VERIFICATION_IDS = 25;
const VERIFICATION_ID_RE = /^[0-9]{10}R$/;

const R1 = { confidential: 6, use: 12 };
const R4 = { number: 2, dir: 3, name: 4, type: 5, unit: 6, city: 7, zip: 8 };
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

const TYPE = {
  '00': 'VacantLand', '01': 'SingleFamily', '02': 'ManufacturedHousing', '03': 'MultiFamilyMoreThan10',
  '04': 'Condominium', '05': 'Cooperative', '06': 'Retirement', '07': 'MiscellaneousResidential',
  '08': 'MultiFamilyLessThan10', '09': 'ResidentialCommonElementsAreas',
  '10': 'VacantLand', '40': 'VacantLand', '70': 'VacantLand',
};
const NOT_A_HOME = new Set(['LandParcel', 'VacantLand', 'ResidentialCommonElementsAreas']);

// Minimal USPS street-key parser aligned with Duval address-repair Decision D3
// (used strictly to count homes per normalized street address across the current roll).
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

const str = (v) => (v == null ? null : String(v).replace(/\s+/g, ' ').trim() || null);
const cleanAddr = (s) => s.toUpperCase().replace(/[.]/g, '').replace(/\s+/g, ' ').trim();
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

function rollRecords(lines, type) {
  const prefix = `${type}|`;
  const out = [];
  for (const l of lines) {
    if (l.startsWith(prefix)) out.push(l.split('|'));
  }
  return out;
}

function siteParts(lines) {
  const f = rollRecords(lines, '00004')[0];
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
  };
}

function siteLine(p) {
  if (!p || !p.name) return null;
  const street = [p.number, p.dir, p.name, p.type, p.unit].filter(Boolean).join(' ');
  return [street, p.city, ['FL', p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

function homeKey(lines, header) {
  const use = header ? str(header[R1.use]) : null;
  const type = (use && /^\d{4}$/.test(use) && TYPE[use.slice(0, 2)]) || 'LandParcel';
  if (NOT_A_HOME.has(type)) return null;
  const parts = siteParts(lines);
  if (!parts?.number || /^0+$/.test(parts.number)) return null;
  const f = parseStreetKey(siteLine({ ...parts, unit: null }), { city: parts.city, state: 'FL' });
  if (!f) return null;
  return [f.street_number, f.street_pre_directional_text, f.street_name, f.street_suffix_type, f.street_post_directional_text, f.postal_code].map((x) => x ?? '').join('|');
}

function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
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
  const mdy4 = text.match(/(?:^|[^0-9])(\d{2})-(\d{2})-((?:19|20)\d{2})(?=[^0-9]|$)/);
  if (mdy4) {
    const iso = `${mdy4[3]}-${mdy4[1]}-${mdy4[2]}`;
    if (isValidIsoDate(iso)) return iso;
  }
  const mdy2 = text.match(/(?:^|[^0-9])(\d{2})-(\d{2})-(\d{2})(?=\.[^.]+$|$)/);
  if (mdy2) {
    const iso = `20${mdy2[3]}-${mdy2[1]}-${mdy2[2]}`;
    if (isValidIsoDate(iso)) return iso;
  }
  return null;
}

function resolveTaxYear(label, paramVal, requestUrl, memberName) {
  let explicit = null;
  if (paramVal !== undefined && paramVal !== null) {
    if (!Number.isInteger(paramVal) || paramVal < 1900 || paramVal > 2100) {
      throw new Error(`Invalid ${label}: expected 4-digit integer year`);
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
  const memberDate = extractDateFromName(memberName);
  const urlYear = urlDate ? Number(urlDate.slice(0, 4)) : null;
  const memberYear = memberDate ? Number(memberDate.slice(0, 4)) : null;
  if (urlYear != null && memberYear != null && urlYear !== memberYear) {
    throw new Error(`Conflicting ${label} between request URL (${urlYear}) and ZIP member "${memberName}" (${memberYear})`);
  }
  const inferred = urlYear ?? memberYear;
  if (explicit != null && inferred != null && explicit !== inferred) {
    throw new Error(`Conflicting ${label}: params specify ${explicit} but artifact indicates ${inferred}`);
  }
  const resolved = explicit ?? inferred;
  if (resolved == null) {
    throw new Error(`Unable to determine ${label} from artifact URL/member or params; refusing to guess`);
  }
  return resolved;
}

function resolveSalesFileDate(paramVal, requestUrl, memberName) {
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
  const memberDate = extractDateFromName(memberName);
  if (urlDate && memberDate && urlDate !== memberDate) {
    throw new Error(`Conflicting sales file date between request URL (${urlDate}) and ZIP member "${memberName}" (${memberDate})`);
  }
  const inferred = urlDate ?? memberDate;
  if (explicit && inferred && explicit !== inferred) {
    throw new Error(`Conflicting sales_file_date: params specify ${explicit} but artifact indicates ${inferred}`);
  }
  return explicit ?? inferred ?? null;
}

function singleSourceCapture(sources, sourceId, tools) {
  const list = sources[sourceId];
  if (!Array.isArray(list) || list.length !== 1) {
    throw new Error(`Source "${sourceId}" requires exactly one prepared bulk archive (received ${Array.isArray(list) ? list.length : 0})`);
  }
  const inp = list[0];
  if (!Array.isArray(inp.captures) || inp.captures.length !== 1) {
    throw new Error(`Source "${sourceId}" archive "${inp.key}" requires exactly one bulk capture (received ${Array.isArray(inp.captures) ? inp.captures.length : 0})`);
  }
  const cap = inp.captures[0];
  if (!cap.request || typeof cap.request.url !== 'string') {
    throw new Error(`Source "${sourceId}" capture "${cap.name}" is missing a valid originating request`);
  }
  const members = tools.listZipMembers(cap).filter((m) => !m.is_dir);
  if (members.length !== 1) {
    throw new Error(`Source "${sourceId}" capture "${cap.name}" must contain exactly one text member (found ${members.length})`);
  }
  return { input: inp, capture: cap, member: members[0].name };
}

function salesKey(line) {
  const key = line.slice(5, 17).trim();
  return key || null;
}

function validateSalesLogical(recType, logical, lineNo, parcelKey, label) {
  if (recType === '00003' && logical.length < MIN_SALES_00003_LEN) {
    throw new Error(`${label} line ${lineNo}: truncated fixed-width 00003 sales record for parcel ${parcelKey} (length ${logical.length} < ${MIN_SALES_00003_LEN})`);
  }
  if (recType === '00001' && logical.length < MIN_SALES_00001_LEN) {
    throw new Error(`${label} line ${lineNo}: truncated fixed-width 00001 sales header for parcel ${parcelKey} (length ${logical.length} < ${MIN_SALES_00001_LEN})`);
  }
}

function* groupPipeRoll(reader, label) {
  let cur = null;
  let lines = [];
  let lineNumbers = [];
  let startOffset = 0;
  let headerFields = null;
  let headerLine = null;
  let headerConfidential = false;
  let groupCount = 0;

  for (const item of reader) {
    const text = item.text;
    if (!text.trim()) continue;
    if (!/^\d{5}\|/.test(text)) {
      throw new Error(`${label} line ${item.line}: expected pipe-delimited DCPAO roll record starting with 5-digit type and "|"`);
    }
    const fields = text.split('|');
    const recType = fields[0];
    const key = fields.length >= 3 ? (fields[1].trim() || null) : null;
    if (!key) {
      throw new Error(`${label} line ${item.line}: missing parcel RE number or malformed ${recType} roll record`);
    }
    const minFields = MIN_ROLL_FIELDS[recType];
    if (minFields !== undefined && fields.length < minFields) {
      throw new Error(`${label} line ${item.line}: truncated ${recType} roll record for parcel ${key} (expected at least ${minFields} pipe fields, got ${fields.length})`);
    }
    if (key !== cur) {
      if (cur !== null) {
        if (key < cur) {
          throw new Error(`${label} line ${item.line}: parcel ${key} after ${cur}; file is not sorted by parcel`);
        }
        if (headerFields === null) {
          throw new Error(`${label} line ${lineNumbers[0]}: missing 00001 parcel header for parcel ${cur}`);
        }
        groupCount++;
        yield { key: cur, lines, lineNumbers, startOffset, header: headerFields, confidential: headerConfidential };
      }
      cur = key;
      lines = [];
      lineNumbers = [];
      startOffset = item.offset;
      headerFields = null;
      headerLine = null;
      headerConfidential = false;
    }
    if (recType === '00001') {
      const conf = str(fields[R1.confidential])?.toUpperCase() ?? null;
      if (conf !== 'Y' && conf !== 'N') {
        throw new Error(`${label} line ${item.line}: malformed 00001 parcel header for parcel ${key} (expected confidential flag Y or N at field 6, got "${fields[R1.confidential] ?? ''}")`);
      }
      if (headerFields !== null) {
        throw new Error(`${label} line ${item.line}: duplicate/conflicting 00001 parcel header for parcel ${key} (first seen at line ${headerLine})`);
      }
      headerFields = fields;
      headerLine = item.line;
      headerConfidential = conf === 'Y';
    }
    lines.push(text);
    lineNumbers.push(item.line);
  }
  if (cur !== null) {
    if (headerFields === null) {
      throw new Error(`${label} line ${lineNumbers[0]}: missing 00001 parcel header for parcel ${cur}`);
    }
    groupCount++;
    yield { key: cur, lines, lineNumbers, startOffset, header: headerFields, confidential: headerConfidential };
  }
  if (groupCount === 0) {
    throw new Error(`${label}: required bulk feed is empty or contains no parcel records`);
  }
}

function* groupFixedSales(reader, label) {
  let cur = null;
  let lines = [];
  let lineNumbers = [];
  let startOffset = 0;
  let prevType = null;
  let prevLogical = '';
  let prevLogicalLine = 0;
  let groupCount = 0;
  let sales00003Count = 0;

  for (const item of reader) {
    const text = item.text;
    if (!text.trim()) continue;
    if (/^\d{5}\|/.test(text)) {
      throw new Error(`${label} line ${item.line}: expected fixed-width DCPAO sales record, received pipe-delimited line`);
    }
    // Wrapped grantor names occasionally break onto a second line without a 5-digit record type.
    // Keep continuation lines attached to the active parcel verbatim as archived.
    if (!/^\d{5}/.test(text)) {
      if (cur === null) {
        throw new Error(`${label} line ${item.line}: continuation line before any record`);
      }
      prevLogical += text;
      lines.push(text);
      lineNumbers.push(item.line);
      continue;
    }
    if (prevType !== null) {
      validateSalesLogical(prevType, prevLogical, prevLogicalLine, cur, label);
    }
    if (text.length < MIN_SALES_LINE_LEN) {
      throw new Error(`${label} line ${item.line}: truncated fixed-width sales record (length ${text.length} < ${MIN_SALES_LINE_LEN})`);
    }
    const key = salesKey(text);
    if (!key) {
      throw new Error(`${label} line ${item.line}: missing parcel RE number`);
    }
    if (key !== cur) {
      if (cur !== null) {
        if (key < cur) {
          throw new Error(`${label} line ${item.line}: parcel ${key} after ${cur}; file is not sorted by parcel`);
        }
        groupCount++;
        yield { key: cur, lines, lineNumbers, startOffset };
      }
      cur = key;
      lines = [];
      lineNumbers = [];
      startOffset = item.offset;
    }
    prevType = text.slice(0, 5);
    prevLogical = text;
    prevLogicalLine = item.line;
    if (prevType === '00003') sales00003Count++;
    lines.push(text);
    lineNumbers.push(item.line);
  }
  if (cur !== null) {
    if (prevType !== null) {
      validateSalesLogical(prevType, prevLogical, prevLogicalLine, cur, label);
    }
    groupCount++;
    yield { key: cur, lines, lineNumbers, startOffset };
  }
  if (groupCount === 0) {
    throw new Error(`${label}: required bulk feed is empty or contains no records`);
  }
  if (sales00003Count === 0) {
    throw new Error(`${label}: required sales bulk feed contains no 00003 sales records`);
  }
}

class MergeCursor {
  constructor(iterator) {
    this.iterator = iterator;
    this.current = null;
    this.done = false;
    this.advance();
  }

  advance() {
    const step = this.iterator.next();
    if (step.done) {
      this.done = true;
      this.current = null;
    } else {
      this.current = step.value;
    }
  }

  get key() {
    return this.done ? null : this.current.key;
  }

  take(key) {
    if (this.key !== key) return null;
    const value = this.current;
    this.advance();
    return value;
  }
}

function validateVerificationIds(raw) {
  if (raw === undefined) {
    return null;
  }
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_VERIFICATION_IDS) {
    throw new Error(`Invalid params.verification_ids: expected array of 1..${MAX_VERIFICATION_IDS} unique Duval RE identifiers (10 digits followed by R)`);
  }
  const seen = new Set();
  for (let i = 0; i < raw.length; i++) {
    const id = raw[i];
    if (typeof id !== 'string' || !VERIFICATION_ID_RE.test(id)) {
      throw new Error(`Invalid params.verification_ids[${i}]: expected exact Duval RE string (10 digits followed by R; no whitespace, trimming, or number coercion)`);
    }
    if (seen.has(id)) {
      throw new Error('Invalid params.verification_ids: duplicate Duval RE identifiers are not allowed');
    }
    seen.add(id);
  }
  return seen;
}

export async function assemble({ sources, params, emit, tools }) {
  if (params && typeof params === 'object' && !Array.isArray(params)) {
    for (const key of Object.keys(params)) {
      if (!ALLOWED_PARAMS.has(key)) {
        throw new Error(`Unknown assemble parameter "${key}"`);
      }
    }
  } else if (params !== undefined && params !== null) {
    throw new Error('params must be a JSON object');
  }
  const safeParams = params || {};
  const verificationSet = validateVerificationIds(safeParams.verification_ids);

  const current = singleSourceCapture(sources, SOURCE_CURRENT, tools);
  const prior = singleSourceCapture(sources, SOURCE_PRIOR, tools);
  const sales = singleSourceCapture(sources, SOURCE_SALES, tools);

  if (current.input.sha256 === prior.input.sha256) {
    throw new Error('appraiser_roll_current and appraiser_roll_prior cannot reference the same archive');
  }
  if (current.input.sha256 === sales.input.sha256 || prior.input.sha256 === sales.input.sha256) {
    throw new Error('appraiser_sales cannot reference the same archive as a certified roll');
  }
  if (canonicalJson(current.capture.request) === canonicalJson(prior.capture.request)) {
    throw new Error('appraiser_roll_current and appraiser_roll_prior must have distinct originating requests');
  }

  const currentTaxYear = resolveTaxYear(
    'current_tax_year',
    safeParams.current_tax_year,
    current.capture.request.url,
    current.member,
  );
  const priorTaxYear = resolveTaxYear(
    'prior_tax_year',
    safeParams.prior_tax_year,
    prior.capture.request.url,
    prior.member,
  );
  if (priorTaxYear >= currentTaxYear) {
    throw new Error(`prior_tax_year (${priorTaxYear}) must be earlier than current_tax_year (${currentTaxYear})`);
  }
  const salesFileDate = resolveSalesFileDate(
    safeParams.sales_file_date,
    sales.capture.request.url,
    sales.member,
  );

  // Pass 1 (current roll only): count non-confidential homes per normalized street address.
  // A single-parcel transform cannot observe whether 2+ homes share one street address.
  const homesByStreet = new Map();
  const matchedInCurrent = verificationSet !== null ? new Set() : null;
  const pass1Reader = tools.openLines(
    { capture: current.capture, member: current.member },
    { encoding: 'latin1' },
  );
  try {
    for (const group of groupPipeRoll(pass1Reader, `${SOURCE_CURRENT}/${current.member}`)) {
      if (matchedInCurrent !== null && verificationSet.has(group.key)) {
        matchedInCurrent.add(group.key);
      }
      if (group.confidential) continue;
      const hk = homeKey(group.lines, group.header);
      if (hk) homesByStreet.set(hk, (homesByStreet.get(hk) ?? 0) + 1);
    }
  } finally {
    pass1Reader.close();
  }

  if (matchedInCurrent !== null && matchedInCurrent.size !== verificationSet.size) {
    const missingCount = verificationSet.size - matchedInCurrent.size;
    throw new Error(
      `Verification subset failed: ${missingCount} of ${verificationSet.size} requested Duval RE identifier(s) were not found in ${SOURCE_CURRENT}`,
    );
  }

  // Pass 2: single-pass ordered 3-way merge of current roll, prior roll, and fixed-width sales.
  const currentReader = tools.openLines(
    { capture: current.capture, member: current.member },
    { encoding: 'latin1' },
  );
  const priorReader = tools.openLines(
    { capture: prior.capture, member: prior.member },
    { encoding: 'latin1' },
  );
  const salesReader = tools.openLines(
    { capture: sales.capture, member: sales.member },
    { encoding: 'latin1' },
  );

  const stats = {
    current_tax_year: currentTaxYear,
    prior_tax_year: priorTaxYear,
    sales_file_date: salesFileDate,
    current_parcels: 0,
    prior_parcels: 0,
    sales_parcels: 0,
    emitted: 0,
    unmatched_not_in_current_skipped: 0,
    confidential_parcels_omitted: 0,
    confidential_current_omitted: 0,
    confidential_prior_only_omitted: 0,
    multi_home_street_addresses: 0,
  };
  for (const count of homesByStreet.values()) {
    if (count > 1) stats.multi_home_street_addresses++;
  }

  let selectedMatchedCurrent = 0;
  let selectedConfidentialOmitted = 0;
  let selectedConfidentialCurrentOmitted = 0;
  let selectedConfidentialPriorOnlyOmitted = 0;
  let unselectedSkipped = 0;

  try {
    const cCurr = new MergeCursor(groupPipeRoll(currentReader, `${SOURCE_CURRENT}/${current.member}`));
    const cPrior = new MergeCursor(groupPipeRoll(priorReader, `${SOURCE_PRIOR}/${prior.member}`));
    const cSales = new MergeCursor(groupFixedSales(salesReader, `${SOURCE_SALES}/${sales.member}`));

    for (;;) {
      const keys = [cCurr.key, cPrior.key, cSales.key].filter((k) => k !== null);
      if (!keys.length) break;
      const re = keys.reduce((min, x) => (x < min ? x : min));

      const gCurr = cCurr.take(re);
      const gPrior = cPrior.take(re);
      const gSales = cSales.take(re);

      if (gCurr) stats.current_parcels++;
      if (gPrior) stats.prior_parcels++;
      if (gSales) stats.sales_parcels++;

      // Parcels present only in the prior roll or sales file (retired/split/merged before
      // current certification) are not current county parcels: count and skip.
      if (!gCurr) {
        stats.unmatched_not_in_current_skipped++;
        continue;
      }

      const isSelected = verificationSet === null || verificationSet.has(re);
      if (verificationSet !== null && isSelected) {
        selectedMatchedCurrent++;
      }

      // Do not emit parcel archives for confidential parcels. Prior-only confidential
      // evidence (current=N, prior=Y) is also conservatively omitted to avoid embedding
      // restricted prior-roll or related sales grantor records.
      const currConfidential = gCurr.confidential;
      const priorConfidential = Boolean(gPrior?.confidential);
      if (currConfidential || priorConfidential) {
        stats.confidential_parcels_omitted++;
        if (currConfidential) stats.confidential_current_omitted++;
        else stats.confidential_prior_only_omitted++;
        if (verificationSet !== null && isSelected) {
          selectedConfidentialOmitted++;
          if (currConfidential) selectedConfidentialCurrentOmitted++;
          else selectedConfidentialPriorOnlyOmitted++;
        }
        continue;
      }

      if (!isSelected) {
        unselectedSkipped++;
        continue;
      }

      const hk = homeKey(gCurr.lines, gCurr.header);
      const homeCount = hk ? (homesByStreet.get(hk) ?? 1) : 1;

      const captures = [
        {
          name: 'roll-current',
          type: 'json',
          json: {
            parcel_identifier: re,
            tax_year: currentTaxYear,
            homes_at_street_address: homeCount,
            lines: gCurr.lines,
          },
          provenance: {
            from: current.capture,
            member: current.member,
            lines: gCurr.lineNumbers,
            byte_offset: gCurr.startOffset,
          },
        },
      ];

      if (gPrior) {
        captures.push({
          name: 'roll-prior',
          type: 'json',
          json: {
            parcel_identifier: re,
            tax_year: priorTaxYear,
            lines: gPrior.lines,
          },
          provenance: {
            from: prior.capture,
            member: prior.member,
            lines: gPrior.lineNumbers,
            byte_offset: gPrior.startOffset,
          },
        });
      }

      if (gSales) {
        captures.push({
          name: 'sales',
          type: 'json',
          json: {
            parcel_identifier: re,
            file_date: salesFileDate,
            lines: gSales.lines,
          },
          provenance: {
            from: sales.capture,
            member: sales.member,
            lines: gSales.lineNumbers,
            byte_offset: gSales.startOffset,
          },
        });
      }

      const parts = siteParts(gCurr.lines);
      const fullAddr = parts ? siteLine(parts) : null;
      const record = {
        record_key: re,
        parcel: { parcel_identifier: re },
        captures,
      };
      if (fullAddr) {
        record.address = {
          full_address: fullAddr,
          county_jurisdiction: 'Duval',
        };
      }

      await emit(record);
      stats.emitted++;
    }
  } finally {
    currentReader.close();
    priorReader.close();
    salesReader.close();
  }

  if (verificationSet !== null && selectedMatchedCurrent !== verificationSet.size) {
    const missingCount = verificationSet.size - selectedMatchedCurrent;
    throw new Error(
      `Verification subset failed: ${missingCount} of ${verificationSet.size} requested Duval RE identifier(s) were not found in ${SOURCE_CURRENT}`,
    );
  }

  const diagnostics = {
    county: 'FL/Duval',
    assembler: 'by_parcel',
    ...(verificationSet !== null ? {
      scope: 'verification_subset',
      verification_subset: {
        requested_count: verificationSet.size,
        matched_current_count: selectedMatchedCurrent,
        emitted_count: stats.emitted,
        confidential_omitted_count: selectedConfidentialOmitted,
        confidential_current_omitted_count: selectedConfidentialCurrentOmitted,
        confidential_prior_only_omitted_count: selectedConfidentialPriorOnlyOmitted,
        unselected_skipped_count: unselectedSkipped,
      },
    } : {}),
    stats,
  };
  console.log(JSON.stringify(diagnostics));
}
