// EPC Parcel Data is one tab-delimited export with embedded LF and CRLF
// inside some fields. A physical line is not necessarily a new parcel.
const columns = (
  'LastUpdate PARCEL LOCATION LOCATIONZIP PLATNUM PARTIALLEGAL SchoolDist ZONING ' +
  'MARKETVALUE ASSESSEDVALUE_NONSCHOOL ASSESSEDVALUE_SCHOOL LANDCODE LANDCODEDESCR ' +
  'Acreage IMPCOUNT IMPSTATECODE IMPSTATEDESCR IMPLOCALCODE IMPLOCALDESCR YearBlt UNITS ' +
  'RESSTYLE Rooms Beds Baths TotalFinishedArea TotalBSMT FinishedBSMT IMPSQFT SALEDATE ' +
  'SALEPRICE AsrSaleCmnt OWNER1 OWNER2 OWNER3 MAILADR MAILCITY MAILSTATE MAILZIPCODE ' +
  'MAILINTLPROBADR assignedto'
).split(' ');

function indexSales(inputs) {
  const index = new Map();
  for (const input of inputs) {
    const [capture] = input.captures;
    const id = capture?.request?.url?.match(/^https:\/\/api\.spatialest\.com\/v1\/co\/elpaso\/sales-history\/(\d{10})$/)?.[1];
    if (!id || input.captures.length !== 1 || capture.name !== 'sales' ||
        capture.request.method !== 'GET' || index.has(id) ||
        (input.request_identifier != null && input.request_identifier !== id) ||
        (input.parcel != null && input.parcel.parcel_identifier !== id))
      throw Error('Invalid or duplicate Spatialest sales request');
    index.set(id, capture);
  }
  return index;
}

export async function assemble({ sources, params, tools, emit }) {
  const capture = sources.epc_roll?.[0]?.captures?.[0];
  const date = capture?.request?.url?.match(/^https:\/\/epc-assets\.elpasoco\.com\/wp-content\/uploads\/sites\/4\/Data\/EPC-Parcel-Data-(\d{8})\.zip$/)?.[1];
  if (!date || capture.name !== 'epc' || capture.request.method !== 'GET' ||
      sources.epc_roll.length !== 1 || sources.epc_roll[0].captures.length !== 1)
    throw Error('Expected one dated El Paso assessor roll');
  const member = 'EPC Parcel Data.txt';
  const entries = tools.listZipMembers(capture);
  if (entries.length !== 1 || entries[0].name !== member || !entries[0].size)
    throw Error('Unexpected EPC ZIP members');
  const sales = sources.sales ? indexSales(sources.sales) : null;
  const { verification_ids: ids, ...unknown } = params ?? {};
  if (Object.keys(unknown).length || (ids !== undefined &&
      (!Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length ||
       !ids.every((id) => typeof id === 'string' && /^\d{10}$/.test(id)))))
    throw Error('Expected only an optional list of distinct verification_ids');
  const wanted = ids ? new Set(ids) : null;
  const seen = new Set();
  let pending = null;
  let rows = 0, short = 0, records = 0;

  async function consume() {
    const fields = pending.text.split('\t');
    rows++;
    if (fields.length !== columns.length) throw Error('Unexpected EPC column count at row ' + rows);
    const stamp = fields[0].match(/^(\d\d?)\/(\d\d?)\/(\d{4})$/);
    if (!stamp || stamp[3] + stamp[1].padStart(2, '0') + stamp[2].padStart(2, '0') !== date)
      throw Error('EPC row does not match its download date');
    const id = fields[1];
    // A right-aligned nine-digit schedule does not establish a leading zero.
    if (/^ \d{9}$/.test(id)) { short++; return; }
    if (!/^\d{10}$/.test(id) || seen.has(id)) throw Error('Invalid or repeated EPC schedule');
    seen.add(id);
    if ((wanted && !wanted.has(id)) || (sales && !sales.has(id))) return;
    // Forward only parcel and assessment columns. The last-sale summary
    // cannot replace the separate complete table, and no owner data is needed.
    const json = {};
    for (let i = 0; i < columns.indexOf('SALEDATE'); ++i) json[columns[i]] = fields[i];
    const captures = [{
      name: 'roll', type: 'json', json,
      provenance: { from: capture, member, row: rows, line: pending.line },
    }];
    if (sales) {
      captures.push({ from: sales.get(id), name: 'sales' });
      sales.delete(id);
    }
    await emit({ record_key: id, parcel: { parcel_identifier: id }, captures });
    records++;
  }

  for (const { text, line } of tools.openLines({ capture, member }, { encoding: 'latin1' })) {
    if (line === 1) {
      if (text !== columns.join('\t')) throw Error('Unexpected EPC header');
    } else if (/^\d\d?\/\d\d?\/\d{4}\t/.test(text)) {
      if (pending) await consume();
      pending = { text, line };
    } else {
      if (!pending || pending.text.length + text.length > 65536) throw Error('Invalid EPC continuation');
      pending.text += '\n' + text;
    }
  }
  if (pending) await consume();
  if (!records || sales?.size || (wanted && records !== wanted.size))
    throw Error('Missing or unmatched EPC schedules');
  console.log(JSON.stringify({ rows, records, short_schedules: short }));
}
