const URL = 'https://apps.gis.lacounty.gov/static/hub/Assessor/Assessor_Parcel_Roll_2021_2025.zip';
const MEMBER = 'Parcel_Data_0.csv';
const HEADER = 'Zip Code,City Tax Rate Area,AIN,Roll Year,Tax Rate Area Code,Assessor ID,Property Location,Property Use Type,Property Use Code,Use Code 1st Digit,Use Code 2nd Digit,Use Code 3rd Digit,Use Code 4th Digit,Number of Buildings,Year Built,Effective Year,Square Footage,Number of Bedrooms,Number of Bathrooms,Number of Units,Recording Date,Land Value,Land Base Year,Improvement Value,Improvement Base Year,Total Value Land Improvement,Home Owners Exemption,Real Estate Exemption,Fixture Value,Fixture Exemption,Personal Property Value,Personal Property Exemption,Property taxable?,Total Value,Total Exemption,Taxable Value,Classification,Region Number,Cluster Code,Parcel Legal Description,Address House Number,Address House Number Fraction,Direction,Street,Unit Number,City,Zip Code,Row ID,Location Latitude,Location Longitude,OBJECTID';
// Independently reported OBJECTID counts grouped by RollYear, Parcel_Data_2021_Table/FeatureServer/0.
// Require a new check if the published historical edition changes.
const EXPECTED = [2412244, 2415879, 2419711, 2424770, 2427010];


// The node supplies only frozen County AINs already present in its published CAR.
// Preserve zoning, lot details and utilities already collected from the portal.
// Frozen AINs are sorted and delta-encoded as unsigned VLQs so county settings
// stay compact. Count and final AIN guard against truncation. All 10 digits
// fit exactly into a safe integer; join keys always remain padded strings.
function retainedCounty(value) {
  const kept = new Set();
  if (value === undefined) return kept;
  if (!Number.isSafeInteger(value?.count) || value.count < 1 || typeof value.last !== 'string' ||
      typeof value.deltas !== 'string' || Object.keys(value).length !== 3)
    throw Error('Invalid retained County list');
  // Base64url digits, low five bits first, high bit means "more".
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let current = 0, gap = 0, place = 1;
  for (const char of value.deltas) {
    const digit = alphabet.indexOf(char);
    if (digit < 0 || place > 32 ** 6) throw Error('Invalid retained County gap');
    gap += (digit % 32) * place;
    if (digit >= 32) { place *= 32; continue; }
    current += gap;
    if (!digit || current > 9999999999) throw Error('Invalid retained County AIN');
    kept.add(String(current).padStart(10, '0'));
    gap = 0;
    place = 1;
  }
  if (place !== 1) throw Error('Truncated retained County gap');
  if (kept.size !== value.count || String(current).padStart(10, '0') !== value.last)
    throw Error('Incomplete retained County list');
  return kept;
}

export async function assemble({ sources, params, tools, emit }) {
  const inputs = sources.roll_2021_2025;
  const cap = inputs?.[0]?.captures?.[0];
  if (inputs?.length !== 1 || inputs[0].captures.length !== 1 || cap?.name !== 'roll' ||
      cap.request?.method !== 'GET' || cap.request.url !== URL || cap.request.multiValueQueryString)
    throw Error('Expected one official Los Angeles roll download');
  const files = tools.listZipMembers(cap);
  if (files.length !== 1 || files[0].name !== MEMBER || files[0].is_dir) throw Error('Unexpected roll ZIP');
  const ids = params?.verification_ids;
  if (Object.keys(params ?? {}).some(key => key !== 'verification_ids' && key !== 'retained_county_ains') ||
      (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > 100 ||
        ids.some(id => typeof id !== 'string' || !/^\d{10}$/.test(id)) || new Set(ids).size !== ids.length)))
    throw Error('Expected up to 100 distinct verification AINs');
  const wanted = ids && new Set(ids);
  const kept = retainedCounty(params?.retained_county_ains);
  const counts = EXPECTED.map(() => 0);
  // Emit the last year of the official consolidated CSV only. Earlier years
  // remain Tax evidence, never a substitute for a missing current parcel.
  const stats = { counts, emitted: 0, retained: 0 };
  const seen = new Set();
  const reader = tools.openLines({ capture: cap, member: MEMBER });
  try {
    for (const { line, text } of reader) {
      if (line === 1) {
        if (text.replace(/^\uFEFF/, '') !== HEADER) throw Error('Unexpected roll fields');
        continue;
      }
      const fields = /^[^",]*,[^",]*,(\d{10}),(202[1-5]),/.exec(text);
      if (!fields) throw Error('Invalid AIN or year at line ' + line);
      const [, ain, year] = fields;
      counts[Number(year) - 2021]++;
      if (year !== '2025' || (wanted && !wanted.has(ain))) continue;
      if (seen.has(ain)) throw Error('Duplicate current AIN ' + ain);
      seen.add(ain);
      if (kept.has(ain)) { stats.retained++; continue; }
      await emit({
        record_key: ain, parcel: { parcel_identifier: ain },
        captures: [{
          name: 'annual_roll', type: 'csv', text: HEADER + '\r\n' + text + '\r\n',
          provenance: { from: cap, member: MEMBER, lines: [1, line], selector: 'AIN=' + ain },
        }],
      });
      stats.emitted++;
    }
  } finally { reader.close(); }
  if (counts.some((n, i) => n !== EXPECTED[i])) throw Error('Incomplete or changed roll edition');
  if (!stats.emitted || (wanted && wanted.size !== seen.size)) throw Error('Missing current Los Angeles parcel');
  console.log(JSON.stringify(stats));
}
