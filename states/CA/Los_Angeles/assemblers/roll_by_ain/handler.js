// Los Angeles County Assessor, https://www.arcgis.com/home/item.html?id=0d3ac33a76e1495bb7fc522a8085729c
const LAYER = 'https://services.arcgis.com/RmCCgQtiZLDCtblq/arcgis/rest/services/Assessor%20Parcel%20Data%20Roll%202026/FeatureServer/0';
const FIELDS = 'SitusZIP,AIN,RollYear,AssessorID,UseType,UseCodeDescChar1,UseCodeDescChar2,YearBuilt,SQFTmain,Units,Roll_LandValue,Roll_ImpValue,Roll_totLandImp,Roll_HomeOwnersExemp,Roll_RealEstateExemp,Roll_FixtureValue,Roll_FixtureExemp,Roll_PersPropValue,Roll_PersPropExemp,Roll_TotalValue,Roll_TotalExemption,netTaxableValue,ParcelBoundaryDescription,SitusHouseNo,SitusFraction,SitusDirection,SitusStreet,SitusUnit,SitusCity,SitusZIP5,rowID,CENTER_LAT,CENTER_LON,OBJECTID';
const PAGE = 8000;

function selection(ids) {
  if (ids === undefined) return "RollYear='2026'";
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== 'string' || !/^\d{10}$/.test(id))) throw Error('Invalid verification AINs');
  return "RollYear='2026' AND AIN IN ('" + ids.join("','") + "')";
}

function pageQuery(base, last) {
  return { where: last ? base + ' AND OBJECTID > ' + last : base, outFields: FIELDS,
    returnGeometry: 'false', orderByFields: 'OBJECTID ASC', resultType: 'standard', resultRecordCount: String(PAGE) };
}

const HEADER = 'Zip Code,City Tax Rate Area,AIN,Roll Year,Tax Rate Area Code,Assessor ID,Property Location,Property Use Type,Property Use Code,Use Code 1st Digit,Use Code 2nd Digit,Use Code 3rd Digit,Use Code 4th Digit,Number of Buildings,Year Built,Effective Year,Square Footage,Number of Bedrooms,Number of Bathrooms,Number of Units,Recording Date,Land Value,Land Base Year,Improvement Value,Improvement Base Year,Total Value Land Improvement,Home Owners Exemption,Real Estate Exemption,Fixture Value,Fixture Exemption,Personal Property Value,Personal Property Exemption,Property taxable?,Total Value,Total Exemption,Taxable Value,Classification,Region Number,Cluster Code,Parcel Legal Description,Address House Number,Address House Number Fraction,Direction,Street,Unit Number,City,Zip Code,Row ID,Location Latitude,Location Longitude,OBJECTID';
const LEGACY = HEADER.replace('Total Value Land Improvement', '"Total Value, Land + Improvement"');
const UNIT = LEGACY.replace('Unit Number', 'Unit');
const MEMBER = 'Parcel_Data_0.csv';
// Independent annual feature counts from the four LA County Assessor tables.
const ROLLS = [
  { start: 2006, counts: [2338687, 2354415, 2366832, 2376360, 2380386], header: LEGACY },
  { start: 2011, counts: [2383988, 2385115, 2386270, 2387362, 2390516], header: UNIT.replace('Use Code 4th Digit', '"Use Code, 4th Digit"') },
  { start: 2016, counts: [2394065, 2397615, 2401448, 2405570, 2409426], header: UNIT.replace('Number of Bathrooms', 'Bathrooms') },
  { start: 2021, counts: [2412244, 2415879, 2419711, 2424770, 2427010], header: HEADER },
];

// The node supplies only frozen Tax AINs already present in its published CAR.
// These may carry pre-2006 history or later corrections absent from annual rolls.
// Frozen AINs are sorted and delta-encoded as unsigned VLQs so county settings
// stay compact. Count and final AIN guard against truncation. All 10 digits
// fit exactly into a safe integer; join keys always remain padded strings.
function retainedTax(value) {
  const kept = new Set();
  if (value === undefined) return kept;
  if (!Number.isSafeInteger(value?.count) || value.count < 1 || typeof value.last !== 'string' ||
      typeof value.deltas !== 'string' || Object.keys(value).length !== 3)
    throw Error('Invalid retained Tax list');
  // Base64url digits, low five bits first, high bit means "more".
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let current = 0, gap = 0, place = 1;
  for (const char of value.deltas) {
    const digit = alphabet.indexOf(char);
    if (digit < 0 || place > 32 ** 6) throw Error('Invalid retained Tax gap');
    gap += (digit % 32) * place;
    if (digit >= 32) { place *= 32; continue; }
    current += gap;
    if (!digit || current > 9999999999) throw Error('Invalid retained Tax AIN');
    kept.add(String(current).padStart(10, '0'));
    gap = 0;
    place = 1;
  }
  if (place !== 1) throw Error('Truncated retained Tax gap');
  if (kept.size !== value.count || String(current).padStart(10, '0') !== value.last)
    throw Error('Incomplete retained Tax list');
  return kept;
}

function readPage(cap, query, tools) {
  const req = cap?.request, q = req?.multiValueQueryString;
  const expected = { ...query, f: 'json' };
  if (req?.method !== 'GET' || req.url !== LAYER + '/query' || !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v))
    throw Error('Unexpected current roll request');
  const data = JSON.parse(tools.readText(cap));
  if (!data || data.error) throw Error('Current roll query error');
  return data;
}

// Preserve the original numeric cells, including identifiers, without copying
// obsolete situs and legal text into every historical Tax capture.
const TAX_HEADER = 'AIN,Roll Year,Land Value,Improvement Value,Total Value Land Improvement,Home Owners Exemption,Real Estate Exemption,Fixture Value,Fixture Exemption,Personal Property Value,Personal Property Exemption,Total Value,Total Exemption,Taxable Value,Row ID,OBJECTID';
function taxColumns(text, ain, year) {
  const cells = text.includes('"') ? text.match(/(?:"(?:[^"]|"")*"|[^",]*)(?:,|$)/g) : null;
  const r = cells ? cells.slice(0, -1).map(c => c.replace(/,$/, '')) : text.split(',');
  if (r.length !== 51 || (cells && cells.join('') !== text) ||
      r[5] !== ain.slice(0, 4) + '-' + ain.slice(4, 7) + '-' + ain.slice(7) ||
      r[47] !== year + ain || !/^\d+$/.test(r[50])) throw Error('Invalid historical parcel row ' + year + ain);
  const amounts = [r[21], r[23], ...r.slice(25, 32), ...r.slice(33, 36)];
  if (amounts.some(v => !/^-?\d*$/.test(v))) throw Error('Malformed amount for ' + year + ain);
  return [ain, year, ...amounts, r[47], r[50]].join(',');
}

export async function assemble({ sources, params, tools, emit }) {
  if (Object.keys(params ?? {}).some(k => !['verification_ids', 'retained_tax_ains'].includes(k)))
    throw Error('Unknown roll parameters');
  const ids = params?.verification_ids, where = selection(ids);
  const wanted = ids && new Set(ids), kept = retainedTax(params?.retained_tax_ains);
  const current = sources.roll_2026;
  if (current?.length !== 1 || !(current[0].captures?.length > 1)) throw Error('Missing current roll');
  const [countCap, ...pages] = current[0].captures;
  const count = readPage(countCap, { where, returnCountOnly: 'true' }, tools).count;
  if (countCap.name !== 'count' || count !== (ids?.length ?? 2428433)) throw Error('Unexpected roll count');
  const stats = { current: 0, retained: 0, emitted: 0, historicalOnly: 0, repeatedRows: 0, conflictingParcels: 0, annual: {} };
  // Rows are interleaved across years. Batch disk writes by the same AIN
  // suffix in all five sources, then materialize just one partition at a time.
  const store = tools.createSpillStore({ buckets: wanted ? 4 : 512 });
  const buffers = new Map();
  function add(ain, record) {
    const key = ain.slice(-4);
    if (!buffers.has(key)) buffers.set(key, []);
    const batch = buffers.get(key);
    batch.push(record);
    if (batch.length === 32) { store.put(key, batch); buffers.delete(key); }
  }
  try {
    let last = 0;
    for (const [index, page] of pages.entries()) {
      if (page.name !== 'page-' + String(index + 1).padStart(4, '0')) throw Error('Missing current page');
      const data = readPage(page, pageQuery(where, last), tools);
      if (!Array.isArray(data.features) || !data.features.length || data.features.length > PAGE ||
          (index === pages.length - 1 && data.exceededTransferLimit)) throw Error('Incomplete current page');
      for (const [row, feature] of data.features.entries()) {
        const a = feature?.attributes, ain = a?.AIN;
        if (typeof ain !== 'string' || !/^\d{10}$/.test(ain) || a.RollYear !== '2026' || a.rowID !== '2026' + ain ||
            !Number.isSafeInteger(a.OBJECTID) || a.OBJECTID <= last || (wanted && !wanted.has(ain)))
          throw Error('Invalid current AIN, roll year or OBJECTID order');
        last = a.OBJECTID;
        stats.current++;
        if (kept.has(ain)) { stats.retained++; continue; }
        add(ain, [ain, 2026, row, a, index]);
      }
    }
    if (stats.current !== count) throw Error('Missing current records');
    const originals = new Map();
    for (const { start, counts, header } of ROLLS) {
      const name = 'roll_' + start + '_' + (start + 4);
      const url = 'https://apps.gis.lacounty.gov/static/hub/Assessor/Assessor_Parcel_Roll_' + start + '_' + (start + 4) + '.zip';
      const inputs = sources[name], cap = inputs?.[0]?.captures?.[0];
      if (inputs?.length !== 1 || inputs[0].captures?.length !== 1 || cap?.name !== 'roll' ||
          cap.request?.method !== 'GET' || cap.request.url !== url || cap.request.multiValueQueryString)
        throw Error('Expected a single official download for ' + name);
      const files = tools.listZipMembers(cap);
      if (files.length !== 1 || files[0].name !== MEMBER || files[0].is_dir) throw Error('Unexpected roll ZIP');
      originals.set(start, cap);
      const reader = tools.openLines({ capture: cap, member: MEMBER });
      try {
        for (const { line, text } of reader) {
          if (line === 1) {
            if (text.replace(/^\uFEFF/, '') !== header) throw Error('Unexpected header for ' + name);
            continue;
          }
          const fields = /^[^",]*,[^",]*,(\d{10}),(\d{4}),/.exec(text);
          if (!fields || +fields[2] < start || +fields[2] > start + 4) throw Error('Bad roll key in ' + name + ' line ' + line);
          const [, ain, year] = fields;
          stats.annual[year] = (stats.annual[year] || 0) + 1;
          if ((!wanted || wanted.has(ain)) && !kept.has(ain)) add(ain, [ain, +year, line, taxColumns(text, ain, year)]);
        }
      } finally { reader.close(); }
      if (counts.some((n, i) => stats.annual[start + i] !== n)) throw Error('Incomplete historical roll ' + name);
    }
    for (const [key, batch] of buffers) store.put(key, batch);
    buffers.clear();
    for (let i = 0; i < store.bucketCount; i++) {
      const parcels = new Map(), conflicts = new Set();
      for (const { value } of store.readBucket(i)) {
        for (const [ain, year, line, data, page] of value) {
          if (!parcels.has(ain)) parcels.set(ain, new Map());
          const records = parcels.get(ain);
          // The 2007 edition repeats a parcel with identical assessments and
          // consecutive OBJECTIDs. Compare all extracted cells except OBJECTID.
          const prior = records.get(year);
          if (prior) {
            if (year === 2026) throw Error('Repeated current AIN ' + ain);
            if (prior.data.slice(0, prior.data.lastIndexOf(',')) === data.slice(0, data.lastIndexOf(',')))
              stats.repeatedRows++;
            else conflicts.add(ain);
            continue;
          }
          records.set(year, { line, data, page });
        }
      }
      for (const [ain, records] of parcels) {
        const now = records.get(2026);
        if (!now) { stats.historicalOnly++; continue; }
        if (conflicts.has(ain)) {
          if (wanted) throw Error('Conflicting historical assessments for ' + ain);
          stats.conflictingParcels++;
          continue;
        }
        const captures = [{ name: 'roll_2026', type: 'json', json: now.data,
          provenance: { from: pages[now.page], row: now.line, selector: 'AIN=' + ain } }];
        for (const { start } of ROLLS) {
          const lines = [1], text = [TAX_HEADER];
          for (let year = start; year <= start + 4; year++) {
            const record = records.get(year);
            if (record) { lines.push(record.line); text.push(record.data); }
          }
          if (lines.length > 1) captures.push({
            name: 'roll_' + start + '_' + (start + 4), type: 'csv', text: text.join('\r\n') + '\r\n',
            provenance: { from: originals.get(start), member: MEMBER, lines, selector: 'AIN=' + ain,
              note: 'Tax columns only, original row numbers and numeric cells' },
          });
        }
        await emit({ record_key: ain, parcel: { parcel_identifier: ain }, captures });
        stats.emitted++;
      }
    }
    if (!stats.emitted || stats.emitted + stats.retained + stats.conflictingParcels !== count) throw Error('Incomplete roll assembly');
    console.log(JSON.stringify(stats));
  } finally { store.close(); }
}
