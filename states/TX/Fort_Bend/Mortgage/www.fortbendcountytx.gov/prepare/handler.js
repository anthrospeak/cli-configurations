// Fort Bend CAD's Quick Ref ID is distinct from its geographic account number.
async function appraisal(input, tools) {
  const ids = [input.parcel_id, input.parcel_identifier, input.parcel?.parcel_identifier,
    input.source_identifier, input.request_identifier].filter(x => x != null)
  if (!ids.length || ids.some(x => typeof x !== 'string' || !/^R\d+$/.test(x) || x !== ids[0]))
    throw Error('Expected one unambiguous Fort Bend real property Quick Ref ID')
  const url = 'https://esearch.fbcad.org/Property-Detail/PropertyQuickRefID/' + ids[0]
  const response = await tools.http.get(url)
  if (response.status !== 200) throw Error('Fort Bend CAD HTTP ' + response.status)
  const $ = tools.cheerio.load(response.text())
  const field = key => $('[id$="_View_td' + key + '"]').text().trim().replace(/\s+/g, ' ')
  if (field('PropertyID') !== ids[0] || !field('PropertyAddress') || !field('GILegalDescription'))
    throw Error('Missing or conflicting CAD parcel, situs or legal description')
  await tools.capture.save('appraisal', response)
}

// Specify the sale month for archived packets. OCR reads the requested prefix,
// so this does not purport to search every notice or determine lien status.
export async function fetch({ input, params, tools }) {
  await appraisal(input, tools)
  const month = params.sale_month ?? input.sale_month ?? new Date().toISOString().slice(0, 7)
  if (!/^20\d\d-(0[1-9]|1[012])$/.test(month)) throw Error('Expected sale_month YYYY-MM')
  const months = 'January February March April May June July August September October November December'.split(' ')
  const file = months[Number(month.slice(5)) - 1] + '-' + month.slice(0, 4) + '.pdf'
  const url = 'https://www.fortbendcountytx.gov/sites/default/files/document-central/document-central/county-clerk-documents/home-page-county-clerk/research-foreclosures/' + file
  const packet = await tools.http.get(url)
  if (packet.status !== 200 || packet.type !== 'application/pdf') throw Error('Missing clerk notice PDF, HTTP ' + packet.status)
  await tools.capture.save('notices', packet)
}
