function propertyCard($) {
  const heading = $('h1');
  const parts = heading.text().trim().match(
    /^Property Record\s*-\s*(\d{2})-(\d{2})-(\d{2})-([A-Z0-9]{4})-([A-Z0-9]{2})-([A-Z0-9]{3})\b/i,
  );
  if (heading.length !== 1 || !parts) throw Error('Missing unique OCPA property heading');
  const id = parts[3] + parts[2] + parts[1] + parts.slice(4).join('');
  const physical = $('fieldset').filter((_, el) =>
    $(el).children('legend').text().trim() === 'Physical Address').clone();
  if (physical.length !== 1) throw Error('Missing unique physical address');
  physical.find('legend').remove();
  physical.find('br').replaceWith('\n');
  const lines = physical.text().split(/\n/).map(s => s.trim().replace(/\s+/g,' ')).filter(Boolean);
  const city = lines[1]?.match(/^([A-Z][A-Z .'-]*),\s*FL\s+(\d{5})(?:-(\d{4}))?$/i);
  if (lines.length !== 2 || !city || city[2] === '00000') throw Error('Incomplete OCPA physical address');
  const situs = address(lines[0],city[1],city[2],city[3]);
  if (/\b(?:condo|condominium)\b/i.test($('#PropertyUse').text()) && !situs.unit_identifier &&
      /\bUNIT\s+[A-Z0-9]/i.test($('#PropertyDescription').text())) throw Error('Missing condominium unit');
  return {id,situs,street:lines[0].toUpperCase()};
}
function address(line, city, zip = null, plus = null) {
  const parts = line.trim().toUpperCase().split(/\s+/);
  const num = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null;
  const unit = parts.findIndex((s) => /^(?:#|APT$|UNIT$|STE$|SUITE$)/.test(s));
  const unitId =
    unit < 0
      ? null
      : parts
          .splice(unit)
          .join(' ')
          .replace(/^(?:#|UNIT|APT|STE|SUITE)\s*/, '') || null;
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts[parts.length - 1]) ? parts.pop() : null;
  const suffixes =
    'Blvd Pike Ldg Cv Hwy Ave Row Cir Trl Way Aly Pkwy Dr Pt Lndg Rd Ter Bnd Plz St Ln Trce Gln Pl Path Run Xing Pass Mnr Sq Ct Loop Walk Grv'.split(
      ' ',
    );
  const suffix =
    parts.length > 1 && suffixes.find((s) => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix) parts.pop();
  if (!num || !/^[1-9]/.test(num) || !parts.length || !city ||
      !/[A-Z]/.test(parts.join(' ')) || /^(?:UNKNOWN|UNASSIGNED|TBD|NONE|N\/A|NO ADDRESS)$/.test(parts.join(' ')) ||
      (unit >= 0 && !/^[A-Z0-9][A-Z0-9.-]*$/.test(unitId || '')))
    throw Error('Incomplete street or unit');
  return {
    street_number: num,
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unitId,
    route_number: null,
    city_name: city.toUpperCase(),
    state_code: 'FL',
    country_code: 'US',
    county_name: 'Orange',
    postal_code: zip,
    plus_four_postal_code: plus,
  };
}


function permit(rows,id) {
  if (!Array.isArray(rows) || rows.length!==1 || !/^[A-Z0-9][A-Z0-9.-]+$/i.test(id) ||
      rows[0].permit_number!==id || typeof rows[0].parcel_number!=='string' ||
      !/^\d{6}[A-Z0-9]{9}$/.test(rows[0].parcel_number)) throw Error('No unique single-parcel permit');
  const row=rows[0];
  const date=row.issue_permit_date;
  if (!/^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?$/.test(date) ||
      !Number.isFinite(Date.parse(date+'Z')) || new Date(date+'Z').toISOString().slice(0,10)!==date.slice(0,10) ||
      !row.permit_address) throw Error('Missing or invalid issued permit evidence');
  return row;
}
function confirm(row,$) {
  const {id,street,situs}=propertyCard($);
  const line=row.permit_address.trim().replace(/\s+/g,' ').toUpperCase();
  if(row.parcel_number!==id || line!==street) throw Error('Permit and property card disagree on parcel or street/unit');
  return situs;
}
const endpoint = 'https://data.cityoforlando.net/resource/ryhf-m453.json';
const fields =
  'parcel_number,permit_number,permit_address,issue_permit_date,application_type,application_status,worktype';
const issued =
  "issue_permit_date IS NOT NULL AND permit_number IS NOT NULL AND permit_address IS NOT NULL AND application_type IN ('Building Permit','Demolition Permit','Mechanical Permit','Fire Permit','Electrical','Plumbing','GAS')";

async function search(tools, filter, limit, offset = 0, exact = {}) {
  const response = await tools.http.request({
    method: 'GET',
    url: endpoint,
    multiValueQueryString: {
      ...exact,
      $select: [fields],
      $where: [filter ? issued + ' AND ' + filter : issued],
      $order: ['issue_permit_date DESC,permit_number DESC,:id'],
      $limit: [String(limit)],
      $offset: [String(offset)],
    },
  });
  if (response.status !== 200) throw Error('Orlando permit query HTTP ' + response.status);
  return response;
}

export async function list({ from, to, tools }) {
  const filter = "issue_permit_date BETWEEN '" + from + "T00:00:00' AND '" + to + "T23:59:59.999'";
  const records = [];
  for (let offset = 0; ; offset += 1000) {
    const rows = (await search(tools, filter, 1000, offset)).json();
    for (const row of rows) {
      // Omit combined/multiple parcel references instead of guessing the parcel.
      if (!/^\d{6}[A-Z0-9]{9}$/.test(row.parcel_number)) continue;
      if (/^[A-Z0-9][A-Z0-9.-]+$/i.test(row.permit_number)) records.push({request_identifier:row.permit_number});
    }
    if (rows.length < 1000) return records;
    if (offset>=9000) throw Error('Narrow date range');
  }
}


export async function fetch({input,tools}) {
  const id=input.request_identifier;
  if(Object.keys(input).length!==1 || typeof id!=='string' || !/^[A-Z0-9][A-Z0-9.-]+$/i.test(id))
    throw Error('Use a permit identifier only');
  const response=await search(tools,null,2,0,{permit_number:[id]});
  const row=permit(response.json(),id);
  const card=await tools.http.get('https://prc.ocpafl.org/Searches/vabparcel.aspx/PDF/false/PID/'+row.parcel_number);
  if(card.status!==200) throw Error('OCPA card HTTP '+card.status);
  confirm(row,tools.cheerio.load(card.text()));
  await tools.capture.save('permit',response);
  await tools.capture.save('property-card',card);
}
