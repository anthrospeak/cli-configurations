// County of Los Angeles, Office of the Assessor. Assessor Parcel Data (Rolls 2011 - 2015).
// https://www.arcgis.com/home/item.html?id=725b04e38dd349d585e137a2c6d24c73
export async function fetch({ input, params, tools }) {
  if (!input || input.request_identifier !== 'roll_2011_2015' ||
      Object.keys(input).some(key => !['request_identifier', 'run'].includes(key)) ||
      ('run' in input && (typeof input.run !== 'string' || !/^bulk-[a-f0-9]{40}$/.test(input.run))) ||
      Object.keys(params ?? {}).length) throw Error('Expected the Los Angeles bulk roll selector');
  await tools.capture.download('roll', {
    url: 'https://apps.gis.lacounty.gov/static/hub/Assessor/Assessor_Parcel_Roll_2011_2015.zip',
  });
}
