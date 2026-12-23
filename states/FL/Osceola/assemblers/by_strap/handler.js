const header = 'CountyNumber|Strap|FileType|AssessmentYear|DORCode|LandUseCode|SpcAsmntCd|TotalJust|SchoolAsd|NonSchoolAsd|SchoolTaxable|NonSchoolTaxable|HmstdJust|HmstdAsd|NonHmstdJust|NonHmstdAsd|NHXJust|NHXAsd|AgJust|AgAsd|HiWaterRcgJust|HiWaterRcgAsd|ConservationJust|ConservationAsd|HistoricComJust|HistoricComAsd|HistoricJust|HistoricAsd|WaterfrontJust|WaterfronAsd|NCon|Destr|SplitComb|DisasterCd|DisasterYr|LandValue|LandCd|LandUnits|LandSqFt|ImprQual|ConClass|EffYrBlt|ActYrBlt|LastInspct|TotLivArea|NumBldg|NumResUnits|XFob|Name|MailAddr1|MailAddr2|MailCity|MailState|MailZip|OwnDom|Blank|Blank2|Blank3|Blank4|Blank5|Blank6|Blank7|LegalDscr|HXAppStat|HxSSN|HXCoAppStat|HXCoSSN|Confidential|MktArea|NHCd|PubLndCd|TaxAuth|Twnshp|Range|Section|CensusBlk|SitusAddr1|SitusAddr2|SitusCity|SitusZip|AltKey|Port|PortPrevOwn|PortXferAsm|PortCounty|PortStrap|PortYear|Exemptions|OldStrap|SeqNum|Sub Id|Sub Dscr'
const columns = header.split('|')
// Project before creating per-parcel captures. Never embed the original roll.
const fields = ('CountyNumber Strap FileType AssessmentYear NumBldg ActYrBlt EffYrBlt NumResUnits ' +
  'Section Twnshp Range SitusAddr1 SitusCity SitusZip').split(' ')
const positions = fields.map(name => [name, columns.indexOf(name)])
const flag = columns.indexOf('Confidential')
const member = 'IT/NAL.csv'

export async function assemble({ sources, params, tools, emit }) {
  const capture = sources.nal?.[0]?.captures?.[0]
  if (sources.nal?.length !== 1 || sources.nal[0].captures?.length !== 1 ||
      capture?.name !== 'nal' || capture.request?.method !== 'GET' ||
      capture.request.url !== 'https://files.property-appraiser.org/web/client/pubshares/98FxL5Uqq3SVfbfVhRyost')
    throw Error('Expected one 2026 certified Osceola roll')
  const members = tools.listZipMembers(capture)
  if (members.length !== 1 || members[0].name !== member || !members[0].size)
    throw Error('Unexpected NAL ZIP contents')
  const validId = id => typeof id === 'string' && /^\d{6}[A-Z0-9]{12}$/.test(id) && !/^0+$/.test(id)
  const { verification_ids: ids, ...other } = params ?? {}
  if (Object.keys(other).length || (ids !== undefined && (!Array.isArray(ids) || !ids.length ||
      ids.length > 100 || !ids.every(validId) || new Set(ids).size !== ids.length)))
    throw Error('Expected only an optional list of distinct verification_ids')
  const wanted = ids ? new Set(ids) : null
  const seen = new Set()
  let rows = 0, confidential = 0, records = 0
  for (const { text, line } of tools.openLines({ capture, member }, { encoding: 'latin1' })) {
    if (line === 1) {
      if (text !== header) throw Error('Unexpected NAL schema')
      continue
    }
    rows++
    const values = text.split('|')
    if (values.length !== columns.length || values[0] !== '59' || values[2] !== 'R' || values[3] !== '2026')
      throw Error('Unexpected NAL record layout or roll at line ' + line)
    const id = values[1]
    if (!validId(id) || seen.has(id)) throw Error('Invalid or duplicate STRAP')
    seen.add(id)
    if (values[flag] === '1') { confidential++; continue }
    if (values[flag] !== '') throw Error('Unknown NAL confidentiality flag')
    if (values[columns.indexOf('SitusAddr2')].trim()) throw Error('Unsupported second situs line')
    if (wanted && !wanted.has(id)) continue
    const json = Object.fromEntries(positions.map(([key, i]) => [key, values[i].trim()]))
    await emit({
      record_key: id, parcel: { parcel_identifier: id },
      captures: [{ name: 'roll', type: 'json', json, provenance: { from: capture, member, line, row: rows } }],
    })
    records++
  }
  if (!records || (wanted && wanted.size !== records)) throw Error('Missing eligible NAL records')
  console.log(JSON.stringify({ rows, confidential, records }))
}
