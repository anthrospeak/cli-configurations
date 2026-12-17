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

export async function fetch({ input, tools }) {
  await appraisal(input, tools)
}
