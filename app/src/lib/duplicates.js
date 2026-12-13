// Confirmed duplicates: billHistory entries with duplicateOf (another notice
// of a record kept elsewhere, set by an owner-approved correction) stay in
// the record but are never counted. Loading moves them from billHistory to
// duplicateBills, so no total in the app adds them up; saving puts them
// back, so no save can drop them (api.js loadData / saveAllData / patchEvent).
export const splitDuplicates = e => {
  const all = e?.billHistory;
  if (!Array.isArray(all) || !all.some(b => b?.duplicateOf)) return e;
  return { ...e, billHistory: all.filter(b => !b?.duplicateOf), duplicateBills: all.filter(b => b?.duplicateOf) };
};
export const joinDuplicates = e => {
  if (!e?.duplicateBills?.length) return e;
  const { duplicateBills, ...rest } = e;
  const kept = new Set((rest.billHistory || []).map(b => b.id));
  return { ...rest, billHistory: [...(rest.billHistory || []), ...duplicateBills.filter(b => !kept.has(b.id))] };
};
