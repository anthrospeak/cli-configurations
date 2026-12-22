// Williamson County, TX, from the bulk download (sources/wcad): one account's rows, split out of pages of
// the whole table by assemblers/by_account. The facts are read exactly as for a single account.
// Williamson Central Appraisal District open data, "Property - Certified" (Socrata ai3c-c9pf).
// One parcel per prepared ZIP: the district's certified roll row for one quick reference id.
// The row states the tax year, the property's own site address, its legal description, and the certified
// market value (total, land, improvements), assessed value and agricultural-use value. It states no taxable
// value, exemption amount, tax rate or tax bill, so none are written. Taxable values differ by taxing unit
// in Texas and this dataset does not list them. The property is placed by the block and lot the row gives
// and by a point inside the parcel boundary that the district's "Parcels" layer (Socrata an3x-cnmw) gives
// for the same quick reference id.

const DIRECTIONS = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW']);
const DIRECTION_WORDS = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', NORTHEAST: 'NE', NORTHWEST: 'NW',
  SOUTHEAST: 'SE', SOUTHWEST: 'SW' };
// USPS Publication 28 street suffixes: common spelling -> standard abbreviation in lexicon casing.
const SUFFIX_FORMS = {
  Aly: 'ALLEY ALLY ALY', Ave: 'AVENUE AVE AV AVEN AVENU AVN AVNUE', Blvd: 'BOULEVARD BLVD BOUL BOULV',
  Bnd: 'BEND BND', Cir: 'CIRCLE CIR CIRC CIRCL CRCL CRCLE', Ct: 'COURT CT CRT', Cts: 'COURTS CTS',
  Cv: 'COVE CV', Cres: 'CRESCENT CRES CRSENT CRSNT', Crk: 'CREEK CRK', Xing: 'CROSSING XING CRSSNG',
  Dr: 'DRIVE DR DRIV DRV', Expy: 'EXPRESSWAY EXPY EXP EXPR EXPRESS EXPW', Fwy: 'FREEWAY FWY FREEWY FRWAY FRWY',
  Gln: 'GLEN GLN', Grn: 'GREEN GRN', Grv: 'GROVE GRV GROV', Hbr: 'HARBOR HBR HARB HARBR HRBOR',
  Hts: 'HEIGHTS HTS HT', Hwy: 'HIGHWAY HWY HIGHWY HIWAY HIWY HWAY', Hl: 'HILL HL', Hls: 'HILLS HLS',
  Holw: 'HOLLOW HOLW HLLW HOLLOWS HOLWS', Is: 'ISLAND IS ISLND', Jct: 'JUNCTION JCT JCTION JCTN JUNCTN JUNCTON',
  Knl: 'KNOLL KNL KNOL', Lk: 'LAKE LK', Lks: 'LAKES LKS', Lndg: 'LANDING LNDG LNDNG', Ln: 'LANE LN',
  Loop: 'LOOP LOOPS', Mdw: 'MEADOW MDW', Mdws: 'MEADOWS MDWS MEDOWS', Mews: 'MEWS', Ml: 'MILL ML',
  Mnr: 'MANOR MNR', Oval: 'OVAL OVL', Park: 'PARK PRK', Pkwy: 'PARKWAY PKWY PARKWY PKWAY PKY', Pass: 'PASS',
  Path: 'PATH PATHS', Pike: 'PIKE PIKES', Pl: 'PLACE PL', Plz: 'PLAZA PLZ PLZA', Pt: 'POINT PT',
  Rd: 'ROAD RD', Rdg: 'RIDGE RDG RDGE', Riv: 'RIVER RIV RVR RIVR', Row: 'ROW', Run: 'RUN',
  Shr: 'SHORE SHR SHOAR', Shrs: 'SHORES SHRS SHOARS', Spg: 'SPRING SPG SPNG SPRNG',
  Spgs: 'SPRINGS SPGS SPNGS SPRNGS', Sq: 'SQUARE SQ SQR SQRE SQU', St: 'STREET ST STRT STR',
  Ter: 'TERRACE TER TERR', Trce: 'TRACE TRCE TRACES', Trl: 'TRAIL TRL TRAILS TRLS',
  Vw: 'VIEW VW', Vis: 'VISTA VIS VIST VST VSTA', Vlg: 'VILLAGE VLG VILL VILLAG VILLG VILLIAGE',
  Vly: 'VALLEY VLY VALLY VLLY', Walk: 'WALK WALKS', Way: 'WAY WY', Xrd: 'CROSSROAD XRD',
  Cswy: 'CAUSEWAY CSWY CAUSWA', Ctr: 'CENTER CTR CEN CENT CENTR CNTER CNTR', Est: 'ESTATE EST',
  Ests: 'ESTATES ESTS', Fls: 'FALLS FLS', Frst: 'FOREST FRST FORESTS', Gdns: 'GARDENS GDNS GARDNS',
  Gdn: 'GARDEN GDN GARDN GRDEN GRDN', Isle: 'ISLE ISLES', Cyn: 'CANYON CYN CANYN CNYN',
  Br: 'BRANCH BR BRNCH', Brg: 'BRIDGE BRG BRDGE', Cmn: 'COMMON CMN', Crse: 'COURSE CRSE',
  Cor: 'CORNER COR', Frk: 'FORK FRK', Byp: 'BYPASS BYP BYPA BYPAS BYPS',
};
const SUFFIX = new Map();
for (const [standard, forms] of Object.entries(SUFFIX_FORMS))
  for (const form of forms.split(' ')) SUFFIX.set(form, standard);
const UNIT_DESIGNATOR = /^(APT|APARTMENT|UNIT|STE|SUITE|#|LOT|LT|TRLR|BLDG|RM|ROOM|SPC|SPACE|FL|FLOOR|PH|DEPT)$/;
const UNIT_VALUE = /^[A-Z0-9]+(?:[- ][A-Z0-9]+)*$/;
const TRAILING_UNIT = /^(?=[A-Z0-9-]*\d)[A-Z0-9]+(?:-[A-Z0-9]+)*$|^[A-Z]$/;
const HOUSE = /^(\d+[A-Z]?|\d+-\d+[A-Z]?|[A-Z]?\d+)$/;
const PLACEHOLDER = /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NONE|NULL|TBD|TBA|N\/A|NO ADDRESS|NO SITUS|NOT ASSIGNED|VACANT)\b/;

// A designator that names something other than a unit stays in front of its value ("BLDG 4").
function unitText(designator, value) {
  return /^(BLDG|LOT|LT|SPC|SPACE|TRLR|RM|ROOM|FL|FLOOR|DEPT)$/.test(designator ?? '') ? designator + ' ' + value : value;
}

// The district prints a situs as "<number> <street>[, <unit>], <CITY>, TX  <ZIP>". Returns the lexicon fields,
// or null when the line does not state one street address in Texas (a list, a placeholder). Land often has
// no house number ("CR 466, COUPLAND, TX  78615"): with numberless set, such a street is returned with a
// null street number (the lexicon allows that for a LandParcel only).
function parseSitus(text, { numberless = false } = {}) {
  if (typeof text !== 'string' || /[()&;/]/.test(text.replace(/\b\d\/\d\b/g, ''))) return null;
  const parts = text.toUpperCase().replace(/[.]/g, '').replace(/\s+/g, ' ').trim().split(',').map((p) => p.trim());
  if (parts.length < 2 || parts.length > 4 || parts.some((p) => !p)) return null;
  const tail = /^TX(?: (7\d{4})(?:-?(\d{4}))?)?$/.exec(parts[parts.length - 1]);
  const city = parts.length >= 3 ? parts[parts.length - 2] : null;
  if (!tail || (city != null && (!/^[A-Z][A-Z '-]*$/.test(city) || PLACEHOLDER.test(city))) ||
      PLACEHOLDER.test(parts[0])) return null;
  let unit = null;
  if (parts.length === 4) {
    const segment = /^(?:([A-Z]+) )?#? ?([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(parts[1]);
    if (!segment || (segment[1] && !UNIT_DESIGNATOR.test(segment[1]))) return null;
    unit = unitText(segment[1], segment[2]);
  }
  let tokens = parts[0].replace(/'/g, '').replace(/\bU S\b/g, 'US').split(' ').filter(Boolean);
  let number = null;
  if (tokens.length >= 2 && HOUSE.test(tokens[0]) && !/^0+$/.test(tokens[0])) {
    number = tokens.shift();
    if (/^\d\/\d$/.test(tokens[0] ?? '')) number += ' ' + tokens.shift();
  } else if (!numberless || !tokens.length || /^0+$/.test(tokens[0])) return null;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    let found = null;
    if (token.startsWith('#') && token.length > 1 && i === tokens.length - 1) found = token.slice(1);
    else if (UNIT_DESIGNATOR.test(token) && i + 1 < tokens.length && i > 0)
      found = unitText(token, tokens.slice(i + 1).join(' ').replace(/^# ?/, ''));
    if (found == null) continue;
    if (unit != null) return null; // two unit statements
    unit = found;
    tokens = tokens.slice(0, i);
    break;
  }
  if (!tokens.length) return null;
  const isSuffix = (i) => SUFFIX.has(tokens[i]);
  let pre = null;
  const first = DIRECTION_WORDS[tokens[0]] ?? tokens[0];
  const directionIsName = tokens[0] in DIRECTION_WORDS && isSuffix(1) && !tokens.slice(2).some((_, j) => isSuffix(j + 2));
  if (DIRECTIONS.has(first) && tokens.length >= 2 && !directionIsName) { pre = first; tokens.shift(); }
  // Numbered routes ("FM 1460", "COUNTY ROAD 110", "IH 35", "HWY 29"): the whole text is the street name.
  const ROUTE = /^((US|STATE|COUNTY|SH|SR|CR|FM|RM|RR|IH|I|INTERSTATE|OLD) )*(HIGHWAY|HWY|ROAD|RD|ROUTE|RTE|FM|RM|RR|SH|SR|CR|IH|US)\s+\d+[A-Z]?$/;
  const lastToken = DIRECTION_WORDS[tokens[tokens.length - 1]] ?? tokens[tokens.length - 1];
  const routeTokens = tokens.length >= 2 && DIRECTIONS.has(lastToken) ? tokens.slice(0, -1) : tokens;
  const isRoute = ROUTE.test(routeTokens.join(' '));
  let at = -1;
  if (!isRoute) for (let i = tokens.length - 1; i >= 1; i--) if (isSuffix(i)) { at = i; break; }
  let suffix = null, post = null, nameTokens = tokens;
  if (at >= 1) {
    suffix = SUFFIX.get(tokens[at]);
    nameTokens = tokens.slice(0, at);
    let rest = tokens.slice(at + 1);
    const next = DIRECTION_WORDS[rest[0]] ?? rest[0];
    if (rest.length && DIRECTIONS.has(next)) { post = next; rest = rest.slice(1); }
    if (rest.length && unit == null && rest.length === 1 && TRAILING_UNIT.test(rest[0])) { unit = rest[0]; rest = []; }
    if (rest.length) return null;
  } else if (tokens.length >= 2 && DIRECTIONS.has(lastToken)) {
    post = lastToken;
    nameTokens = tokens.slice(0, -1);
  }
  const name = nameTokens.join(' ');
  if (!name || !/[A-Z]/.test(name) || (unit != null && !UNIT_VALUE.test(unit))) return null;
  // The lexicon rejects a street name that still carries a stand-alone direction ("RONALD W REAGAN").
  if (/\b(E|N|NE|NW|S|SE|SW|W)\b/.test(name)) return null;
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    county_name: 'Williamson',
    state_code: 'TX',
    country_code: 'US',
    postal_code: tail[1] ?? null,
    plus_four_postal_code: tail[2] && tail[2] !== '0000' ? tail[2] : null,
  };
}

function clean(value) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text === '' || /^(N\/A|NA|NULL|NONE|-+|\.|UNKNOWN)$/i.test(text) ? null : text;
}

// Rings of a GeoJSON MultiPolygon as [[lon, lat], ...] lists, first ring of each polygon is its outline.
function polygons(geometry) {
  if (geometry?.type !== 'MultiPolygon' || !Array.isArray(geometry.coordinates) || !geometry.coordinates.length)
    throw new Refused('Missing WCAD parcel boundary');
  for (const polygon of geometry.coordinates) {
    if (!Array.isArray(polygon) || !polygon.length) throw new Refused('Invalid WCAD parcel boundary');
    for (const ring of polygon)
      if (!Array.isArray(ring) || ring.length < 4 || ring.some((point) => !Array.isArray(point) ||
          !Number.isFinite(point[0]) || !Number.isFinite(point[1]) ||
          point[0] < -98.3 || point[0] > -97.0 || point[1] < 30.3 || point[1] > 31.1))
        throw new Refused('WCAD parcel boundary outside Williamson County');
  }
  return geometry.coordinates;
}

function ringArea(ring) {
  let twice = 0;
  for (let i = 0; i + 1 < ring.length; i++) twice += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return twice / 2;
}

function inside(polygon, x, y) {
  let within = false;
  for (const ring of polygon)
    for (let i = 0; i + 1 < ring.length; i++) {
      const [x1, y1] = ring[i], [x2, y2] = ring[i + 1];
      if ((y1 > y) !== (y2 > y) && x < x1 + ((y - y1) * (x2 - x1)) / (y2 - y1)) within = !within;
    }
  return within;
}

// A point inside the largest part of the parcel: the centroid of its outline when that lies inside the
// part, otherwise the middle of the widest stretch of the part along the centroid's latitude.
function interiorPoint(parts) {
  const part = parts.reduce((a, b) => (Math.abs(ringArea(b[0])) > Math.abs(ringArea(a[0])) ? b : a));
  const ring = part[0];
  const area = ringArea(ring);
  if (!area) throw new Refused('Degenerate WCAD parcel boundary');
  // Sums are taken relative to the first vertex so that small parcels keep their precision.
  const [ox, oy] = ring[0];
  let cx = 0, cy = 0, twice = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const x1 = ring[i][0] - ox, y1 = ring[i][1] - oy, x2 = ring[i + 1][0] - ox, y2 = ring[i + 1][1] - oy;
    const cross = x1 * y2 - x2 * y1;
    twice += cross; cx += (x1 + x2) * cross; cy += (y1 + y2) * cross;
  }
  if (!twice) throw new Refused('Degenerate WCAD parcel boundary');
  let x = ox + cx / (3 * twice);
  const y = oy + cy / (3 * twice);
  if (!inside(part, x, y)) {
    const crossings = [];
    for (const each of part)
      for (let i = 0; i + 1 < each.length; i++) {
        const [x1, y1] = each[i], [x2, y2] = each[i + 1];
        if ((y1 > y) !== (y2 > y)) crossings.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
      }
    crossings.sort((a, b) => a - b);
    let widest = 0;
    for (let i = 0; i + 1 < crossings.length; i += 2)
      if (crossings[i + 1] - crossings[i] > widest) {
        widest = crossings[i + 1] - crossings[i];
        x = (crossings[i] + crossings[i + 1]) / 2;
      }
    if (!widest || !inside(part, x, y)) throw new Refused('No point inside the WCAD parcel boundary');
  }
  const round = (value) => Math.round(value * 1e7) / 1e7;
  return { latitude: round(y), longitude: round(x) };
}

// The district's block and lot columns hold ten characters and sometimes carry spilled legal text instead of
// a block or lot ("UNDIVIDED", "AKA PECAN", "GRANGER LA", "27(PT), AK"). Such a value states no block or lot
// and is left out; a value that reads as one ("11", "1 (PT)", "A & B", "GG") is written exactly as printed.
function designation(value) {
  const text = clean(value);
  if (!text || /,|\b[AN]KA\b|^[&(]|&\s*[A-Z]{3}/i.test(text)) return null;
  if (/\d/.test(text)) return text;
  const tokens = text.replace(/\s*\([^)]*\)$/, '').split(/[\s\/&()-]+/).filter(Boolean);
  const reads = (token) => /^(?:[A-Z]{1,2}|([A-Z])\1+|PTS?|CTR)$/i.test(token);
  return tokens.length && tokens.every(reads) ? text : null;
}

// "3200000.000000" -> 3200000. Null when the column is absent; anything else is not a dollar amount.
function dollars(value, label) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value)) throw new Refused('Unreadable WCAD ' + label);
  return Math.round(Number(value) * 100) / 100;
}

// The request behind a capture is the page of the whole table that the row came from.
function pageOf(input, name, url, key) {
  const found = (input.captures?.captures ?? []).filter((each) => each.name === name);
  const request = found[0]?.request, where = request?.multiValueQueryString?.$where;
  const id = input.parcel?.parcel_identifier;
  if (found.length !== 1 || request?.method !== 'GET' || request.url !== url || typeof id !== 'string' ||
      !/^R\d{6}$/.test(id) || !Array.isArray(where) || where.length !== 1 ||
      !(where[0] === key + " like 'R______'" || new RegExp('^' + key + " in \\('R\\d{6}'(,'R\\d{6}')*\\)$").test(where[0])))
    throw new Refused('Expected one WCAD ' + name + ' page');
  return { request, id };
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const endpoint = 'https://data.wcad.org/resource/ai3c-c9pf.json';
  const parcels = 'https://data.wcad.org/resource/an3x-cnmw.json';
  const captures = input.captures?.captures ?? [];
  // The parcel table may hold no row for an account; the record then has no 'parcel' part.
  const shape = 'parcel', placed = captures.some((capture) => capture.name === shape);
  const requestFor = (name) => captures.find((capture) => capture.name === name)?.request;
  if (!requestFor('certified')) throw new Refused('WCAD lists no single certified row for this account');
  const { request, id } = pageOf(input, 'certified', endpoint, 'quickrefid');
  const boundaryRequest = placed ? pageOf(input, shape, parcels, 'parcelid').request : null;
  const asked = [id];
  const document = input.capture_documents?.certified;
  const boundaryDocument = input.capture_documents?.[shape];
  if (!document || (placed && !boundaryDocument)) throw new Refused('Need the embedded WCAD certified property and boundary captures');
  const rows = JSON.parse(await readCapture('certified'));
  const row = rows?.[0];
  if (!Array.isArray(rows) || rows.length !== 1 || row?.quickrefid !== asked[0] ||
      (input.captures.request_identifier != null && input.captures.request_identifier !== row.quickrefid) ||
      (input.parcel && input.parcel.parcel_identifier !== row.quickrefid))
    throw new Refused('Missing, ambiguous or mismatched WCAD certified property row');
  const shapes = placed ? JSON.parse(await readCapture(shape)) : [];
  if (!Array.isArray(shapes) || shapes.length > 1 || (shapes.length === 1 && shapes[0]?.parcelid !== row.quickrefid))
    throw new Refused('Ambiguous or mismatched WCAD parcel boundary');
  if (row.propertytypekey !== 'RP') throw new Refused('WCAD account is not real property');
  if (row.propertystatuscode !== 'A') throw new Refused('WCAD account is not active on the certified roll');

  // The Tax group requires the property's own address; the row prints it and also gives its parts.
  // The property is a LandParcel, so a situs without a house number ("CR 466", "CHANDLER RD") is written
  // with a null street number.
  const address = parseSitus(row.situsaddress, { numberless: true });
  if (!address) throw new Refused('WCAD certified row states no single site address');
  const number = clean(row.streetnumber), city = clean(row.city)?.toUpperCase(), zip = clean(row.zip);
  if ((number && number !== address.street_number.split(' ')[0]) || (city && address.city_name && city !== address.city_name) ||
      (zip && address.postal_code && zip.slice(0, 5) !== address.postal_code) ||
      (clean(row.state) && clean(row.state).toUpperCase() !== 'TX'))
    throw new Refused('WCAD certified row gives conflicting site address parts');

  if (!/^(?:19|20)\d{2}$/.test(row.tax_year ?? '')) throw new Refused('WCAD certified row states no tax year');
  const market = dollars(row.totalpropmktvalue, 'market value');
  const land = dollars(row.totallandmktvalue, 'land value');
  const building = dollars(row.totalimpmktvalue, 'improvement value');
  const assessed = dollars(row.totalassessedvalue, 'assessed value');
  const agUse = dollars(row.totalagusevalue, 'agricultural use value');
  if (market == null || assessed == null || building == null) throw new Refused('WCAD certified row states no certified values');
  if (land != null && land + building !== market)
    throw new Refused('WCAD land and improvement values do not add up to the market value');
  if (assessed > market) throw new Refused('WCAD assessed value exceeds the market value');

  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  const source = 'source_http_request';
  await writeJson(source, request);
  await link('source_http_request_has_source_document', source, document);
  const cite = (name) => link(name + '_has_source_http_request', name, source);

  // "S13735 - WICKER PLACE PH 2": a subdivision. Abstracts and other legal locations are not subdivisions.
  const subdivision = row.propertylegaltype === 'S'
    ? /^S\d{3,6} - (\S.*)$/.exec(clean(row.legallocationdesc) ?? '')?.[1] ?? null : null;
  await writeJson('property', {
    parcel_identifier: row.quickrefid,
    property_type: 'LandParcel',
    property_legal_description_text: clean(row.legaldescription),
    subdivision,
  });
  await cite('property');
  await writeJson('normalized_address', address);
  await cite('normalized_address');
  await link('property_has_address', 'property', 'normalized_address');

  // The certified row places the property by its subdivision block and lot when it has them; the parcel
  // layer places it by a point inside its boundary when it holds the parcel. The Tax group requires one.
  const block = designation(row.subblock), lot = designation(row.sublot);
  const point = shapes.length ? interiorPoint(polygons(shapes[0].geometry)) : null;
  if (!block && !lot && !point) throw new Refused('WCAD states no block, lot or boundary that places the property');
  await writeJson('location', { township: null, range: null, section: null, block, lot, ...(point ?? {}) });
  await link('property_has_location', 'property', 'location');
  if (block || lot) await cite('location');
  const boundarySource = 'source_http_request_boundary';
  if (placed) {
    await writeJson(boundarySource, boundaryRequest);
    await link('source_http_request_has_source_document', boundarySource, boundaryDocument);
    if (point) await link('location_has_source_http_request', 'location', boundarySource);
  }

  // The certified row itself is the public record this group cites: the same query prepare asked.
  await writeJson('file', {
    name: 'Williamson Central Appraisal District certified property record ' + row.quickrefid + ', tax year ' + row.tax_year,
    original_url: endpoint + '?quickrefid=' + row.quickrefid,
  });
  await cite('file');
  await link('property_has_file', 'property', 'file');

  const tax = {
    tax_year: Number(row.tax_year),
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
    property_market_value_amount: market,
    property_land_amount: land,
    property_building_amount: building,
    property_assessed_value_amount: assessed,
  };
  if (agUse) tax.agricultural_valuation_amount = agUse;
  await writeJson('tax', tax);
  await cite('tax');
  await link('property_has_tax', 'property', 'tax');
  await link('tax_has_file', 'tax', 'file');
}

// A record the source itself makes unusable is refused, not retried: only what the checks above say.
class Refused extends Error {}

export async function handler(context) {
  const archive = context.input?.captures;
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT');
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE');
  if (archive.captures.some((c) => !c?.name || !c.request) ||
      new Set(archive.captures.map((c) => c.name)).size !== archive.captures.length)
    return context.reject('INVALID_CAPTURE_METADATA');
  // Check the whole record before anything is written. Failures of the host itself pass through.
  const pending = [];
  try {
    await mapPreparedRecord({
      ...context,
      writeJson: (...args) => { pending.push(['writeJson', args]); },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]); },
    });
  } catch (error) {
    if (error instanceof Refused) return context.reject('INVALID_SOURCE_EVIDENCE');
    throw error;
  }
  for (const [method, args] of pending) await context[method](...args);
}
