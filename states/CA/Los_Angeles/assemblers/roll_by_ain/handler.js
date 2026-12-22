const URL = 'https://apps.gis.lacounty.gov/static/hub/Assessor/Assessor_Parcel_Roll_2021_2025.zip';
const MEMBER = 'Parcel_Data_0.csv';
const HEADER = 'Zip Code,City Tax Rate Area,AIN,Roll Year,Tax Rate Area Code,Assessor ID,Property Location,Property Use Type,Property Use Code,Use Code 1st Digit,Use Code 2nd Digit,Use Code 3rd Digit,Use Code 4th Digit,Number of Buildings,Year Built,Effective Year,Square Footage,Number of Bedrooms,Number of Bathrooms,Number of Units,Recording Date,Land Value,Land Base Year,Improvement Value,Improvement Base Year,Total Value Land Improvement,Home Owners Exemption,Real Estate Exemption,Fixture Value,Fixture Exemption,Personal Property Value,Personal Property Exemption,Property taxable?,Total Value,Total Exemption,Taxable Value,Classification,Region Number,Cluster Code,Parcel Legal Description,Address House Number,Address House Number Fraction,Direction,Street,Unit Number,City,Zip Code,Row ID,Location Latitude,Location Longitude,OBJECTID';
// Independently reported OBJECTID counts grouped by RollYear, Parcel_Data_2021_Table/FeatureServer/0.
// Require a new check if the published historical edition changes.
const EXPECTED = [2412244, 2415879, 2419711, 2424770, 2427010];

export async function assemble({ sources, params, tools, emit }) {
  const inputs = sources.roll_2021_2025;
  const cap = inputs?.[0]?.captures?.[0];
  if (inputs?.length !== 1 || inputs[0].captures.length !== 1 || cap?.name !== 'roll' ||
      cap.request?.method !== 'GET' || cap.request.url !== URL || cap.request.multiValueQueryString)
    throw Error('Expected one official Los Angeles roll download');
  const files = tools.listZipMembers(cap);
  if (files.length !== 1 || files[0].name !== MEMBER || files[0].is_dir) throw Error('Unexpected roll ZIP');
  const ids = params?.verification_ids;
  if (Object.keys(params ?? {}).some(key => key !== 'verification_ids') ||
      (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > 100 ||
        ids.some(id => typeof id !== 'string' || !/^\d{10}$/.test(id)) || new Set(ids).size !== ids.length)))
    throw Error('Expected up to 100 distinct verification AINs');
  const wanted = ids && new Set(ids);
  const counts = EXPECTED.map(() => 0);
  const stats = { counts, emitted: 0, repeated_year: 0, no_2025: 0 };
  // The five rolls are interleaved and not sorted by AIN. Use disk partitions
  // to join years without ever buffering the full multi-gigabyte CSV in JS.
  const store = tools.createSpillStore({ buckets: wanted ? 4 : 256 });
  try {
    const reader = tools.openLines({ capture: cap, member: MEMBER });
    try {
      for (const { line, text } of reader) {
        if (line === 1) {
          if (text.replace(/^\uFEFF/, '') !== HEADER) throw Error('Unexpected roll fields');
          continue;
        }
        // These four specific columns have no CSV quoting in this edition.
        const fields = /^[^",]*,[^",]*,(\d{10}),(202[1-5]),/.exec(text);
        if (!fields) throw Error('Invalid AIN or year at line ' + line);
        const [, ain, year] = fields;
        counts[Number(year) - 2021]++;
        if (!wanted || wanted.has(ain)) store.put(ain, { year, line, text });
      }
    } finally { reader.close(); }
    if (counts.some((n, i) => n !== EXPECTED[i])) throw Error('Incomplete or changed roll edition');
    for (let i = 0; i < store.bucketCount; i++) {
      const groups = new Map();
      for (const { key, value } of store.readBucket(i)) {
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(value);
      }
      for (const [ain, rows] of groups) {
        if (new Set(rows.map(row => row.year)).size !== rows.length) { stats.repeated_year++; continue; }
        rows.sort((a, b) => Number(b.year) - Number(a.year));
        if (rows[0].year !== '2025') { stats.no_2025++; continue; }
        await emit({
          record_key: ain, parcel: { parcel_identifier: ain },
          captures: [{
            name: 'annual_roll', type: 'csv',
            text: [HEADER, ...rows.map(r => r.text)].join('\r\n') + '\r\n',
            provenance: { from: cap, member: MEMBER, lines: [1, ...rows.map(r => r.line)], selector: 'AIN=' + ain },
          }],
        });
        stats.emitted++;
      }
    }
    if (!stats.emitted || (wanted && wanted.size !== stats.emitted)) throw Error('No unique current roll for one or more AINs');
    console.log(JSON.stringify(stats));
  } finally { store.close(); }
}
