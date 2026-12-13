// Whether the server masked a value at this path of a record (masking.js
// lists what it masked as _masked: [{ path, kind }]).
export const isMasked = (rec, path) => (rec?._masked || []).some(m => m.path === path);
