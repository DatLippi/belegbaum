/**
 * Does saving make the small business exemption (§ 19 UStG) apply without a start date where it did not before?
 * Reports and the DATEV export then leave out the input tax of all earlier years, so the settings ask first.
 * @param {{ small_business?: boolean, small_business_from?: string | null }} saved  company as stored
 * @param {{ small_business: boolean, small_business_from: string }} next  values of the form
 */
export function startsApplyingToPast(saved, next) {
  if (!next.small_business || next.small_business_from) return false;
  return !saved.small_business || Boolean(saved.small_business_from);
}
