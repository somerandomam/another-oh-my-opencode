// Current picker IDs are kept apart from unversioned IDs in the pre-receipt ring.
export const presetRequestPrefix = "picker:"
export const presetRequestID = () => presetRequestPrefix + crypto.randomUUID()
