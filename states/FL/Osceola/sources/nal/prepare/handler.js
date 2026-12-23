// Osceola Property Appraiser, Data Downloads, 2026 Certified Data (ZIP).
export async function fetch({ params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters')
  await tools.capture.download('nal', {
    url: 'https://files.property-appraiser.org/web/client/pubshares/98FxL5Uqq3SVfbfVhRyost',
  })
}
