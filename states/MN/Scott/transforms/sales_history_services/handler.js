// Scott County GIS parcels. Field definitions: gis.co.scott.mn.us/common/files/OpenDataParcelFields.pdf
const url =
  'https://services.arcgis.com/DqIh9WAsIZcPlBEF/arcgis/rest/services/Parcels/FeatureServer/0/query';
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => clean(v).toUpperCase();
const placeholder =
  /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|TBD|UNNAMED|UNAVAILABLE|VARIOUS|MULTIPLE|UNADDRESSED|VACANT|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO VALUE|N A|NA|UNK|PENDING|TBA|BOX|LOT|TRACT)\b/;
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{9})\d{9}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: [`PID='${id}'`],
    outFields: ['*'],
    returnGeometry: ['true'], outSR: ['4326'],
    f: ['json'],
  };
}
function parcel(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const feature = data.features[0],
    r = feature.attributes;

  if (
    r.RollType !== 'Real' ||
    typeof r.PID !== 'string' ||
    !r.PID.startsWith(String(r.TCV).padStart(2, '0'))
  )
    throw Error('Conflicting parcel or roll');
  if (
    !Number.isSafeInteger(r.PropertyHouseNo) ||
    r.PropertyHouseNo < 1 ||
    !upper(r.PropertyAddress1).startsWith(r.PropertyHouseNo + ' ') ||
    placeholder.test(upper(r.PropertyAddress1))
  )
    throw Error('Missing property address');
  if (upper(r.PropertyAddress) !== upper([r.PropertyAddress1, r.PropertyAddress2].join(' ')))
    throw Error('Conflicting address lines');
  if (
    /\b(?:UNT|UNIT|CONDO|CONDOMINIUM|CIC)\b/.test(
      upper([r.Legal1, r.Legal2, r.Lot, r.PlatName].join(' ')),
    ) &&
    !/\s(?:APT|UNIT|STE|SUITE|#)\s*[A-Z0-9-]+$/.test(upper(r.PropertyAddress1))
  )
    throw invalidSourceRecord;
  return feature;
}

function saleDate(r) {
  const value = clean(r.LastSaleDate);
  if (!value || ['01/01/1900', '12/30/1899', '01/01/0001'].includes(value)) return null;
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!m || Number(m[3]) < 1901 || Number(m[3]) > r.TaxYear + 1) throw Error('Invalid sale date');
  const iso = m[3] + '-' + m[1] + '-' + m[2];
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
  return iso;
}
function checkPrice(r) {
  if (!saleDate(r) || r.LastSalePrice == null || r.LastSalePrice === 0) return null;
  if (!Number.isSafeInteger(r.LastSalePrice) || r.LastSalePrice < 0)
    throw Error('Invalid sale amount');
  // The same consideration can be recorded against multiple parcels.
  return {
    where: [`LastSaleDate='${r.LastSaleDate}' AND LastSalePrice=${r.LastSalePrice}`],
    returnCountOnly: ['true'],
    f: ['json'],
  };
}
function unique(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid sale count');
  return data.count === 1;
}
const directions = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
};
function direction(value) {
  const key = upper(value);
  if (!key) return null;
  if (Object.values(directions).includes(key)) return key;
  if (!Object.hasOwn(directions, key)) throw Error('Unrecognized direction');
  return directions[key];
}
const suffixes = {
  AVENUE: 'Ave',
  STREET: 'St',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  DRIVE: 'Dr',
  ROAD: 'Rd',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  HIGHWAY: 'Hwy',
  TRAIL: 'Trl',
  PLACE: 'Pl',
  PARKWAY: 'Pkwy',
  WAY: 'Way',
  TERRACE: 'Ter',
  PATH: 'Path',
  COVE: 'Cv',
  RUN: 'Run',
  MANOR: 'Mnr',
  EXTENSION: 'Ext',
  CREST: 'Crst',
  JUNCTION: 'Jct',
  PASS: 'Pass',
  CROSSING: 'Xing',
  SQUARE: 'Sq',
  POINT: 'Pt',
  RIDGE: 'Rdg',
  LOOP: 'Loop',
  CURVE: 'Curv',
  GROVE: 'Grv',
  PARK: 'Park',
  PLAZA: 'Plz',
  WALK: 'Walk',
  BEND: 'Bnd',
  VIEW: 'Vw',
  HOLLOW: 'Holw',
  HEIGHTS: 'Hts',
  VALLEY: 'Vly',
  BEACH: 'Bch',
  LANDING: 'Ldg',
};
function suffix(v) {
  const key = upper(v);
  if (!key) return null;
  const value = suffixes[key] || Object.values(suffixes).find((x) => x.toUpperCase() === key);
  if (!value) throw Error('Unrecognized street type');
  return value;
}
function city(value) {
  const name = upper(value).replace(/\./g, '');
  if (!name) return null;
  if (!/^[A-Z][A-Z '-]+$/.test(name) || placeholder.test(name)) throw Error('Invalid community');
  return name;
}

function address(r) {
  const line = upper(r.PropertyAddress1).replace(/\./g, '');
  const m = /^([1-9]\d*) (.+?)(?: (?:APT |STE |SUITE |UNIT |# *)([A-Z0-9-]+))?$/.exec(line);
  if (
    !m ||
    m[1] !== String(r.PropertyHouseNo) ||
    /^0+$/.test(m[3]) ||
    (m[3] && placeholder.test(m[3]))
  )
    throw Error('Invalid street number or unit');
  const words = m[2].split(' ');
  const dir = /^(N|S|W|E|NW|SW|NE|SE)$/;
  const post = dir.test(words.at(-1)) ? words.pop() : null;
  const kind = words.pop();
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null;
  const name = words.join(' ');
  if (
    !kind ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:AND|APT|STE|SUITE|UNIT|BLDG|APARTMENT|N|S|W|E|NW|SW|NE|SE|NOT AVAILABLE|NO STREET|NO NAME)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord;
  for (const u of upper(r.Legal1 + ' ' + r.Legal2).matchAll(
    /\b(?:UNIT|APT|SUITE)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/g,
  ))
    if (u[1] !== m[3]) throw Error('Conflicting legal unit');
  const second = /^(.+?), MN (5[56]\d{3})(?:-(\d{4}))?$/.exec(upper(r.PropertyAddress2));
  if (
    !second ||
    !city(second[1]) ||
    city(second[1]) !== city(r.PropertyCity) ||
    second[2] !== clean(r.PropertyZip)
  )
    throw Error('Conflicting or missing property city or ZIP');
  const plus = clean(r.PropertyZip4) || second[3] || null;
  if ((plus && !/^\d{4}$/.test(plus)) || (second[3] && plus !== second[3]))
    throw Error('Invalid ZIP extension');
  const municipality = /^(?:CITY|TOWN) OF (.+)$/.exec(upper(r.CityDistrict));
  return {
    country_code: 'US',
    county_name: 'Scott',
    state_code: 'MN',
    city_name: city(second[1]),
    municipality_name: city(municipality?.[1]),
    postal_code: second[2],
    plus_four_postal_code: plus,
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: direction(pre),
    street_post_directional_text: direction(post),
    street_suffix_type: suffix(kind),
    unit_identifier: m[3] || null,
    route_number: null,
  };
}
function property(r) {
  const plat = clean(r.PlatName);
  const legal = clean([r.Legal1, r.Legal2].join(' '));
  const p = {
    parcel_identifier: r.PID,
    property_legal_description_text: legal || null,
    property_type: 'LandParcel',
  };
  if (plat) p.subdivision = plat;
  if (Number.isInteger(r.YearBuilt) && r.YearBuilt > 1700 && r.YearBuilt <= r.TaxYear)
    p.property_structure_built_year = r.YearBuilt;
  if (r.EMVImprove > 0) p.build_status = 'Improved';
  if (clean(r.Zone) && !placeholder.test(upper(r.Zone))) p.zoning = clean(r.Zone);
  {
    const code = upper(r.Classification).split(' ')[0];
    const uses = {
      101: 'Agricultural',
      104: 'Agricultural',
      105: 'Agricultural',
      111: 'Agricultural',
      201: 'Residential',
      203: 'Residential',
      205: 'Residential',
      206: 'Residential',
      209: 'Residential',
      220: 'MobileHomePark',
      262: 'MobileHomePark',
      233: 'Commercial',
      234: 'Industrial',
      247: 'GolfCourse',
      300: 'Commercial',
      305: 'Industrial',
      901: 'PublicSchool',
      902: 'PrivateSchool',
      911: 'MortuaryCemetery',
      912: 'MortuaryCemetery',
      915: 'Church',
      920: 'PublicHospital',
      921: 'PrivateHospital',
    };
    if (uses[code]) p.property_usage_type = uses[code];
    if (code === '206' && !p.property_structure_built_year && !p.build_status)
      p.property_type = 'VacantLand';
    if (upper(r.ModelDesc) === 'SINGLE-FAMILY') p.property_type = 'SingleFamily';
    if (code === '205' && p.property_structure_built_year) p.property_type = 'Apartment';
  }
  const style = upper(r.ArchitectureDesc);
  if (upper(r.ModelDesc) === 'TOWNHOUSE' || style === 'TOWNHOME') {
    p.property_type = 'Townhouse';
    p.structure_form = 'TownhouseRowhouse';
  }
  if (style === 'CONDO') p.property_type = 'Condominium';
  if (style === 'TWIN HOME') p.structure_form = 'SingleFamilySemiDetached';
  return p;
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  let sequence = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++sequence });
  async function evidence(name, expected) {
    const req = captures.find((x) => x.name === name)?.request;
    const q = req?.multiValueQueryString;
    if (
      !q ||
      !input.capture_documents[name] ||
      req.url !== url ||
      req.method !== 'GET' ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
    )
      throw Error('Unexpected ' + name + ' evidence');
    const id = 'source_http_request_' + name;
    await writeJson(id, req);
    await link('source_http_request_has_source_document', id, input.capture_documents[name]);
  }
  async function add(type, value, key = type) {
    await writeJson(key, value);
    await link(type + '_has_source_http_request', key, 'source_http_request_parcel');
  }
  const data = JSON.parse(await readCapture('parcel'));
  const { attributes: r } = parcel(data);
  await evidence('parcel', query(r.PID));
  const site = address(r);

  const plss = /^(\d+)-(\d+)-(\d+)$/.exec(clean(r.SectionTownshipRange));
  const location = {
    lot: /^(?:UNT|UNIT)$/.test(upper(r.Lot)) ? null : clean(r.Lot) || null,
    block: clean(r.Block) || null,
    section: plss?.[1] || null,
    township: plss?.[2] || null,
    range: plss?.[3] || null,
  };
  const p = property(r);
  await add('property', p);
  await add('normalized_address', site);
  await link('property_has_address', 'property', 'normalized_address');
  if (Object.values(location).some(Boolean)) {
    await add('location', location);
    await link('property_has_location', 'property', 'location');
  }
  const params = Object.entries(query(r.PID)).map(
    ([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
  );
  await add('file', {
    name: 'Scott County GIS parcel ' + r.PID + '.json',
    original_url: url + '?' + params.join('&'),
  });
  await link('property_has_file', 'property', 'file');
  const priceQuery = checkPrice(r);
  if (captures.length !== (priceQuery ? 2 : 1)) throw invalidSourceRecord;
  const date = saleDate(r);
  if (date) {
    const sale = { ownership_transfer_date: date };
    if (priceQuery) {
      await evidence('consideration', priceQuery);
      if (unique(JSON.parse(await readCapture('consideration'))))
        sale.purchase_price_amount = r.LastSalePrice;
    }
    await add('sales_history', sale);
    await link('property_has_sales_history', 'property', 'sales_history');
    if (priceQuery)
      await link(
        'sales_history_has_source_http_request',
        'sales_history',
        'source_http_request_consideration',
      );
  }
  if (date) await link('sales_history_has_file', 'sales_history', 'file');
  if (!date) throw invalidSourceRecord;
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
