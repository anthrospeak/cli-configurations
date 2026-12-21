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
    throw Error('Expected a 12-digit Ramsey PIN');
  return {
    where: [`ParcelID='${id}'`],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  };
}
function parcel(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete parcel');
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
    throw Error('Missing property address');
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
    throw Error('Conflicting property street or unit');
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
    throw Error('Ambiguous street or additional unit');
  if (
    (type && !['UNIT', 'APARTMENT', 'SUITE', 'GARAGE'].includes(type)) ||
    (type && !unit) ||
    (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || placeholder.test(unit)))
  )
    throw Error('Invalid secondary address');
  for (const m of upper(r.TaxDescription).matchAll(
    /\b(?:UNIT|APARTMENT|SUITE)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/g,
  ))
    if (m[1] !== unit) throw Error('Conflicting legal unit');
  if (unit && type === 'GARAGE') throw Error('Separate garage designator is not a dwelling unit');
  if (upper(r.LandUseCodeDescription) === 'CONDO' && !unit) throw Error('Missing condo unit');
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
  if (date < '1901-01-01' || date === '1970-01-01') throw Error('Placeholder sale date');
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
function bills(r) {
  const amount = (v) => {
    if (v == null || v === 0 || v === -9999) return null;
    if (!Number.isFinite(v) || v < 0) throw Error('Invalid tax amount');
    return v;
  };
  const rows = [];
  for (const [year, market, land, building, total, due] of [
    [r.TaxYear, r.EMVYear, r.EMVLand, r.EMVBuilding, r.EMVTotal, r.TotalTax],
    [r.TaxYear1, r.EMVYear1, r.EMVLand1, r.EMVBuilding1, r.EMVTotal1, r.TotalTax1],
    [r.TaxYear2, r.EMVYear2, r.EMVLand2, r.EMVBuilding2, r.EMVTotal2, r.TotalTax2],
  ]) {
    if (!year && ![market, land, building, total, due].some(amount)) continue;
    if (
      !Number.isInteger(year) ||
      year < 1901 ||
      year > new Date(r.PropertyDataJoinDate).getUTCFullYear() + 1 ||
      rows.some((b) => b.tax_year === year)
    )
      throw Error('Invalid or duplicate payable year');
    const t = {
      tax_year: year,
      yearly_tax_amount: amount(due),
      property_building_amount: null,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    };
    if ([land, building, total].some(amount)) {
      if (market !== year - 1) throw Error('Unexpected market year');
      if (total > 0 && land > 0 && building > 0 && Math.abs(land + building - total) > 0.01)
        throw Error('Inconsistent estimated values');
      if (amount(total)) t.property_market_value_amount = total;
      t.property_land_amount = amount(land);
      t.property_building_amount = amount(building);
    }
    if (
      t.yearly_tax_amount ||
      t.property_market_value_amount ||
      t.property_land_amount ||
      t.property_building_amount
    )
      rows.push(t);
  }
  return rows;
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Expected parcel_id alone');
  async function get(multiValueQueryString) {
    const response = await tools.http.request({ url, method: 'GET', multiValueQueryString });
    if (response.status !== 200) throw Error('Ramsey HTTP ' + response.status);
    return response;
  }
  const result = await get(query(input.parcel_id));
  const { attributes: r } = parcel(result.json());
  if (r.ParcelID !== input.parcel_id) throw Error('Unexpected PIN');
  address(r);

  await tools.capture.save('parcel', result);
  const priceQuery = checkPrice(r);
  if (priceQuery) {
    const count = await get(priceQuery);
    unique(count.json());
    await tools.capture.save('consideration', count);
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
