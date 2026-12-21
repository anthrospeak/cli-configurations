// Ramsey County Open Data, Parcels (layer 12).
const url = 'https://maps.co.ramsey.mn.us/arcgis/rest/services/OpenData/OpenData/FeatureServer/12/query';
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => clean(v).toUpperCase();
const placeholder =
  /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|TBD|UNNAMED|UNAVAILABLE|VARIOUS|MULTIPLE|UNADDRESSED|VACANT|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO VALUE|N A|NA|UNK|PENDING|TBA|BOX|LOT|TRACT)\b/;

function query(id) {
  if (typeof id !== 'string' || !/^(?!0{12})\d{12}$/.test(id))
    throw invalidSourceRecord;
  return { where: [`ParcelID='${id}'`], outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'] };
}
function parcel(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const feature = data.features[0],
    r = feature.attributes;
  if (r.CountyID !== '27123' || r.FIPsCodeParcelID !== '27123-' + r.ParcelID || r.RollType !== 'RP')
    throw Error('Conflicting or non-real parcel');
  const words = (...vs) => vs.map(upper).filter(Boolean).join(' ');
  if (
    ![
      'BuildingNumber',
      'StreetName',
      'StreetNameAll',
      'Unit',
      'UnitType',
      'UnitNumber',
      'SiteAddress',
      'SiteCityName',
      'SiteCityNameUSPS',
      'SiteZIP5',
      'SiteZIP4',
    ].every((k) => Object.hasOwn(r, k)) ||
    !/^[1-9]\d*$/.test(r.BuildingNumber) ||
    !upper(r.StreetName) ||
    placeholder.test(upper(r.StreetName))
  )
    throw invalidSourceRecord;
  const street = words(
    r.StreetPrefixDirection,
    r.StreetPrefixType,
    r.StreetName,
    r.StreetSuffixType,
    r.StreetSuffixDirection,
  );
  const unit = words(r.UnitType, r.UnitNumber);
  if (
    street !== upper(r.StreetNameAll) ||
    unit !== upper(r.Unit) ||
    words(r.BuildingNumber, r.BuildingNumberSuffix, street, unit) !== upper(r.SiteAddress)
  )
    throw invalidSourceRecord;
  const zip = [r.SiteZIP5, r.SiteZIP4].filter(clean).join('-');
  if (zip !== clean(r.SiteZIP) || words(r.SiteCityName, 'MN', zip) !== upper(r.SiteCityStateZIP))
    throw Error('Conflicting property city, state or ZIP');
  return feature;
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
  const name = upper(r.StreetName),
    unit = upper(r.UnitNumber),
    type = upper(r.UnitType);
  if (upper(r.StreetSuffixType) === 'TURN') throw Error('Unsupported Turn street suffix');
  if (
    [r.BuildingNumberSuffix, r.StreetPrefixType].some(clean) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /^(?:NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NO STREET|NO LOCATION|N A|N\.A\.|UNKN|TBD|UNDEFINED|NULL|NOT FOUND|NO NAME|NONAME)$/.test(
      name,
    ) ||
    /\b(?:APT|STE|SUITE|UNIT|AND|APARTMENT|BLDG)\b/.test(name)
  )
    throw invalidSourceRecord;
  if (
    (type && !['UNIT', 'APARTMENT', 'SUITE', 'GARAGE'].includes(type)) ||
    (type && !unit) ||
    (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || placeholder.test(unit)))
  )
    throw invalidSourceRecord;
  for (const m of upper(r.TaxDescription).matchAll(
    /\b(?:UNIT|APARTMENT|SUITE)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/g,
  ))
    if (m[1] !== unit) throw invalidSourceRecord;
  if (unit && type === 'GARAGE') throw invalidSourceRecord;
  if (upper(r.LandUseCodeDescription) === 'CONDO' && !unit) throw invalidSourceRecord;
  const zip = clean(r.SiteZIP5),
    plus = clean(r.SiteZIP4);
  if ((zip && !/^5[56]\d{3}$/.test(zip)) || (plus && (!zip || !/^\d{4}$/.test(plus))))
    throw Error('Invalid postal code');
  return {
    country_code: 'US',
    county_name: 'Ramsey',
    state_code: 'MN',
    city_name: city(r.SiteCityNameUSPS),
    municipality_name: city(r.SiteCityName),
    postal_code: zip || null,
    plus_four_postal_code: plus || null,
    street_number: String(r.BuildingNumber),
    street_name: name,
    street_pre_directional_text: direction(r.StreetPrefixDirection),
    street_post_directional_text: direction(r.StreetSuffixDirection),
    street_suffix_type: suffix(r.StreetSuffixType),
    unit_identifier: unit || null,
    route_number: null,
  };
}
function saleDate(r) {
  if (r.LastSaleDate == null || r.LastSaleDate === 0 || r.LastSaleDate === -9999) return null;
  if (
    !Number.isSafeInteger(r.LastSaleDate) ||
    r.LastSaleDate % 86400000 !== 0 ||
    !Number.isSafeInteger(r.PropertyDataJoinDate) ||
    r.LastSaleDate > r.PropertyDataJoinDate
  )
    throw Error('Invalid date of last sale');
  const date = new Date(r.LastSaleDate).toISOString().slice(0, 10);
  if (date < '1901-01-01' || date === '1970-01-01') throw invalidSourceRecord;
  return date;
}
function checkPrice(r) {
  const date = saleDate(r);
  if (!date || r.SalePrice == null || [0, -9999].includes(r.SalePrice)) return null;
  if (!Number.isSafeInteger(r.SalePrice) || r.SalePrice < 0) throw Error('Invalid sale value');
  // A repeated amount on this date can represent shared consideration.
  return {
    where: [`LastSaleDate=DATE '${date}' AND SalePrice=${r.SalePrice}`],
    returnCountOnly: ['true'],
    f: ['json'],
  };
}
function unique(data) {
  if (data.error || data.exceededTransferLimit || !Number.isSafeInteger(data.count) || data.count < 1)
    throw Error('Invalid sale count');
  return data.count === 1;
}
function property(r, location) {
  const plat = clean(r.PlatName);
  const legal =
    clean(r.TaxDescription) ||
    [location.lot && 'Lot ' + location.lot, location.block && 'Block ' + location.block, plat]
      .filter(Boolean)
      .join(', ');
  const p = {
    parcel_identifier: r.ParcelID,
    property_legal_description_text: legal || null,
    property_type: 'LandParcel',
  };
  if (plat) p.subdivision = plat;
  const year = new Date(r.PropertyDataJoinDate).getUTCFullYear();
  if (Number.isInteger(r.YearBuilt) && r.YearBuilt > 1700 && r.YearBuilt <= year)
    p.property_structure_built_year = r.YearBuilt;
  if (
    Number.isInteger(r.EffectiveYearBuilt) &&
    r.EffectiveYearBuilt > 1700 &&
    r.EffectiveYearBuilt <= year
  )
    p.property_effective_built_year = r.EffectiveYearBuilt;
  if (r.EMVBuilding > 0) p.build_status = 'Improved';
  if (Number.isSafeInteger(r.LivingUnit) && r.LivingUnit > 0) p.number_of_units = r.LivingUnit;
  const type = upper(r.LandUseCodeDescription);
  if (![r.UseType2, r.UseType3, r.UseType4].some(clean) && !/^Y/.test(upper(r.MultipleUseYN))) {
    const use = upper(r.UseType1);
    if (
      /\b(?:RESIDENTIAL|APARTMENT|LOW INC RENTAL)\b/.test(use) ||
      /^(?:SINGLE FAMILY DWELLING|CONDO$|TOWNHOME|APARTMENTS )/.test(type)
    )
      p.property_usage_type = 'Residential';
    else if (/\bCOMMERCIAL\b/.test(use)) p.property_usage_type = 'Commercial';
    else if (/\bINDUSTRIAL\b/.test(use)) p.property_usage_type = 'Industrial';
    else if (/\bAGRICULTURAL\b/.test(use)) p.property_usage_type = 'Agricultural';
  }
  if (/^SINGLE FAMILY DWELLING/.test(type)) p.property_type = 'SingleFamily';
  if (type === 'CONDO') {
    p.property_type = 'Unit';
    p.ownership_estate_type = 'Condominium';
    if (upper(r.HomeStyleDescription) === 'CONDO/APT') p.structure_form = 'ApartmentUnit';
  }
  if (/^TOWNHOME/.test(type)) p.structure_form = 'TownhouseRowhouse';
  if (/^APARTMENTS 4-6/.test(type)) p.structure_form = 'MultiFamilyLessThan10';
  if (/^DUPLEX\b/.test(type)) p.structure_form = 'Duplex';
  if (Number.isFinite(r.LivingAreaSquareFeet) && r.LivingAreaSquareFeet >= 10)
    p.livable_floor_area = String(r.LivingAreaSquareFeet);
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
  const { attributes: r, geometry } = parcel(data);
  await evidence('parcel', query(r.ParcelID));
  const site = address(r);
  const location = {
    lot: clean(r.Lot) || null,
    block: clean(r.Block) || null,
    section: r.Section > 0 ? String(r.Section) : null,
    township: r.Township > 0 ? String(r.Township) : null,
    range: r.Range > 0 ? String(r.Range) : null,
  };
  if (r.Latitude != null || r.Longitude != null) {
    if (!(r.Latitude > 44 && r.Latitude < 46 && r.Longitude > -94 && r.Longitude < -92))
      throw invalidSourceRecord;
    location.latitude = r.Latitude;
    location.longitude = r.Longitude;
  }
  const p = property(r, location);
  await add('property', p);
  await add('normalized_address', site);
  await link('property_has_address', 'property', 'normalized_address');
  await add('location', location);
  await link('property_has_location', 'property', 'location');
  const params = Object.entries(query(r.ParcelID)).map(
    ([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
  );
  await add('file', {
    name: 'Ramsey County parcel ' + r.ParcelID + '.json',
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
        sale.purchase_price_amount = r.SalePrice;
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
  if (!date) throw invalidSourceRecord;
  await link('sales_history_has_file', 'sales_history', 'file');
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
