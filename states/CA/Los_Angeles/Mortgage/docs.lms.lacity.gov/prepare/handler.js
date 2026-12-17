// LADBS lien reports published by the City Clerk may include a title report.
// Supply candidate reports with their expected APNs, not a recorder date range.
function report(row) {
  const ain = String(row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier ?? '').replace(/-/g, '');
  const url = row.report_url ?? row.url;
  if (!/^\d{10}$/.test(ain) || !/^https:\/\/docs\.lms\.lacity\.gov\/OnlineDocs\/\d{4}\/[\w.-]+_rpt_dbs_[\w.-]+\.pdf$/i.test(url))
    throw Error('Expected an APN and a City Clerk LADBS report_url');
  return { request_identifier: ain, report_url: url };
}

export function list({ params }) {
  if (!Array.isArray(params.rows)) throw Error('Supply params.rows with APNs and report URLs');
  return params.rows.map(report);
}

export async function fetch({ input, tools }) {
  const { request_identifier, report_url } = report(input);
  const response = await tools.http.get(report_url);
  if (response.status !== 200 || response.body[0] !== 37 || response.body[1] !== 80 ||
      response.body[2] !== 68 || response.body[3] !== 70)
    throw Error('Expected a City Clerk PDF, HTTP ' + response.status);
  await tools.capture.save('report-' + request_identifier, response);
}
