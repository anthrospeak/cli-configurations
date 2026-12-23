// Public CSV form on https://www.pcpao.gov/tools-data/data-downloads/raw-database-files
export async function fetch({ input, params, tools }) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(k => !['request_identifier', 'run'].includes(k)) ||
      (Object.keys(input).length && input.request_identifier !== 'catalog') ||
      ('run' in input && !/^bulk-[a-f0-9]{40}$/.test(input.run)) || Object.keys(params || {}).length)
    throw Error('Expected the Pinellas catalog selector without parameters')
  const url = 'https://www.pcpao.gov/dal/databasefile/downloadDatabaseFile'
  for (const name of ['RP_PROPERTY_INFO', 'RP_PERMITS', 'RP_MILLAGE_RATES']) {
    // Respect the appraiser's 10-second crawl delay between requests.
    if (name !== 'RP_PROPERTY_INFO') await new Promise(resolve => setTimeout(resolve, 11000))
    await tools.capture.download(name.toLowerCase().replace(/_/g, '-'), {
      url, form: { fields: { hdn_tbl_name: name, hdn_ftype: 'csv' }, filename: name + '_csv.zip' }
    })
  }
}
