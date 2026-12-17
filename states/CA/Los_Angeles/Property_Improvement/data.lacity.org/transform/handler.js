function address(street, city, zip) {
  const parts = String(street || '').trim().toUpperCase().replace(/\./g, '').split(/\s+/);
  let number = /^\d+[A-Z]?(?:-\d+[A-Z]?)?$/.test(parts[0]) ? parts.shift() : null;
  if (number && /^\d+\/\d+$/.test(parts[0])) number += ' ' + parts.shift();
  const unitAt = parts.findIndex(s => /^(?:(?:UNIT|APT|STE)$|#)/.test(s));
  const unit = unitAt >= 0 ? parts.splice(unitAt).join(' ').replace(/^(UNIT|APT|STE|#)\s*/, '') : null;
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = direction.test(parts[0]) ? parts.shift() : null;
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null;
  const suffix = ['Ave', 'St', 'Blvd', 'Dr', 'Rd', 'Ct', 'Way', 'Pl', 'Ln', 'Cir', 'Ter', 'Hwy', 'Pkwy', 'Trl']
    .find(s => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix) parts.pop();
  const postal = /^(\d{5})(?:-(\d{4}))?$/.exec(zip);
  return {
    street_number: number, street_pre_directional_text: pre, street_name: parts.join(' ') || null,
    street_suffix_type: suffix || null, street_post_directional_text: post,
    unit_identifier: unit || null, route_number: null,
    city_name: city?.toUpperCase().replace(/\s+CA$/, '').trim() || null,
    county_name: 'Los Angeles', state_code: 'CA', country_code: 'US',
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null,
  };
}

function category(row) {
  const type = row.permit_type || '';
  if (/solar/i.test(type) || row.solar === 'Y') return 'Solar';
  if (/re-?roof|roofing/i.test(row.work_desc)) return 'Roofing';
  if (/pool|spa\b/i.test(type)) return 'PoolSpaInstallation';
  if (/addition/i.test(type)) return 'BuildingAddition';
  if (/demolition/i.test(type)) return 'Demolition';
  if (/plumb/i.test(type)) return 'Plumbing';
  if (/electrical/i.test(type)) return 'Electrical';
  if (/mechanical|hvac/i.test(type)) return 'MechanicalHVAC';
  if (/fire sprinkler/i.test(type)) return 'FireProtectionSystem';
  if (/grading/i.test(type)) return 'SiteDevelopment';
  return row.permit_group === 'Building' ? 'GeneralBuilding' : null;
}

function action(row) {
  if (/new/i.test(row.permit_type)) return 'New';
  if (/addition/i.test(row.permit_type)) return 'Addition';
  if (/demolition/i.test(row.permit_type)) return 'Remove';
  if (/re-?plaster|repair/i.test(row.work_desc)) return 'Repair';
  if (/replace/i.test(row.work_desc)) return 'Replacement';
  if (/alteration|remodel/i.test(row.work_desc)) return 'Alteration';
  return null;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const capture = input.captures.captures.find(c => c.name === 'permits');
  const ain = capture.request.multiValueQueryString.apn[0];
  const rows = JSON.parse(await readCapture('permits'));
  if (!/^\d{10}$/.test(ain) || rows.some(row => row.apn !== ain) ||
      (input.parcel && input.parcel.parcel_identifier.replace(/-/g, '') !== ain))
    throw Error('LADBS parcel identity mismatch');

  // This group permits a single parcel-to-improvement relationship.
  const permits = rows.filter(r => r.permit_nbr && r.issue_date && r.primary_address);
  permits.sort((a, b) => b.issue_date.localeCompare(a.issue_date) || b.permit_nbr.localeCompare(a.permit_nbr));
  if (!permits.length) throw Error('No issued permits with an address');
  const row = permits[0];
  const finaled = row.status_desc === 'Permit Finaled';
  const completed = finaled || /^CofO (Issued|Corrected)$/.test(row.status_desc);
  const status = completed ? 'Completed' : /cancel|revok/i.test(row.status_desc) ? 'Cancelled' :
    row.status_desc === 'Issued' ? 'Permitted' : null;
  const permit = {
    permit_number: row.permit_nbr, permit_issue_date: row.issue_date.slice(0, 10),
    application_received_date: row.submitted_date?.slice(0, 10) || null,
    improvement_type: category(row), improvement_action: action(row), improvement_status: status,
    permit_close_date: finaled ? row.status_date?.slice(0, 10) || null : null,
    completion_date: null, contractor_type: null,
  };
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }
  if (!input.parcel) await writeJson('parcel', { parcel_identifier: ain });
  await writeJson('normalized_address', address(row.primary_address, 'Los Angeles', row.zip_code));
  await writeJson('property_improvement', permit);
  await writeJson('source_http_request', capture.request);
  if (input.capture_documents?.permits)
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permits);
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement');
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address');
  await link('property_improvement_has_source_http_request', 'property_improvement', 'source_http_request');
  await link('normalized_address_has_source_http_request', 'normalized_address', 'source_http_request');
}
