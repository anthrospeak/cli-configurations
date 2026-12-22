// Williamson County, TX, from the bulk download (sources/wcad): one account's rows, split out of pages of
// the whole table by assemblers/by_account. The facts are read exactly as for a single account.
// Williamson Central Appraisal District open data, "Parcels" (Socrata an3x-cnmw).
// One parcel per prepared ZIP: the district's parcel-layer row for one quick reference id.
// The row states the parcel id, its site address, the district's use code, the subdivision, the assessed
// acreage and the parcel boundary. It carries no building, sale, owner or dated value facts, so none are
// written. The location is a point inside the parcel boundary the row itself gives.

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

// District use codes (usecd) whose description states the use. C1..C6, CA and L state none.
const USAGE = { RES: 'Residential', RAD: 'Residential', COM: 'Commercial', LTR: 'TransitionalProperty',
  LTRC: 'TransitionalProperty', LTRR: 'TransitionalProperty' };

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
  // The download is shared with sales and tax; property uses the parcel row alone.
  const captures = (input.captures?.captures ?? []).filter((each) => each.name === 'parcel');
  if (captures.length !== 1) throw new Refused('WCAD lists no single parcel for this account');
  const { request, id } = pageOf(input, 'parcel', 'https://data.wcad.org/resource/an3x-cnmw.json', 'parcelid');
  const asked = [id];
  const document = input.capture_documents?.parcel;
  if (!document) throw new Refused('Need the embedded WCAD parcel capture');
  const rows = JSON.parse(await readCapture('parcel'));
  const row = rows?.[0];
  if (!Array.isArray(rows) || rows.length !== 1 || row?.parcelid !== asked[0] ||
      (input.captures.request_identifier != null && input.captures.request_identifier !== row.parcelid) ||
      (input.parcel && input.parcel.parcel_identifier !== row.parcelid))
    throw new Refused('Missing, ambiguous or mismatched WCAD parcel');

  // The County group requires the property's own address and a location.
  // The property is a LandParcel, so a situs without a house number ("CR 466", "CHANDLER RD") is written
  // with a null street number.
  const address = parseSitus(row.siteaddress, { numberless: true });
  if (!address) throw new Refused('WCAD parcel states no single site address');
  const parts = polygons(row.geometry);
  const point = interiorPoint(parts);

  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  const source = 'source_http_request';
  await writeJson(source, request);
  await link('source_http_request_has_source_document', source, document);
  const cite = (name) => link(name + '_has_source_http_request', name, source);

  // "S13735 - WICKER PLACE PH 2": a subdivision. Abstracts and other conveyance names are not subdivisions.
  const subdivision = /^S\d{3,6} - (\S.*)$/.exec(clean(row.cnvyname) ?? '')?.[1] ?? null;
  await writeJson('property', {
    parcel_identifier: row.parcelid,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    subdivision,
    property_usage_type: USAGE[clean(row.usecd)] ?? null,
  });
  await cite('property');
  await writeJson('normalized_address', address);
  await cite('normalized_address');
  await link('property_has_address', 'property', 'normalized_address');
  await writeJson('location', { ...point, township: null, range: null, section: null, block: null });
  await cite('location');
  await link('property_has_location', 'property', 'location');
  await writeJson('parcel', { parcel_identifier: row.parcelid });
  await cite('parcel');
  await link('property_has_parcel', 'property', 'parcel');

  const acres = /^\d+(?:\.\d+)?$/.test(row.assessedacres ?? '') ? Number(row.assessedacres) : null;
  if (acres && acres > 0 && Math.round(acres * 43560) > 0) {
    await writeJson('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    });
    await cite('lot');
    await link('property_has_lot', 'property', 'lot');
  }
  // One outline without holes can be written as a polygon; several parts or holes cannot.
  if (parts.length === 1 && parts[0].length === 1) {
    await writeJson('geometry', { polygon: parts[0][0].map(([longitude, latitude]) => ({ latitude, longitude })) });
    await cite('geometry');
    await link('parcel_has_geometry', 'parcel', 'geometry');
  }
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
