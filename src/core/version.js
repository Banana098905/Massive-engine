/*
 * API バージョン管理。
 * ENGINE_VERSION は実装のバージョン、API_VERSION は公開 API の互換性バージョン（major.minor）。
 * 同じ major の間は後方互換（追加のみ）という規約。
 */
export const ENGINE_VERSION = '3.0.0';
export const API_VERSION = '3.0';

/** '1.2.3' → [1,2,3]（数値以外は 0 扱い）。 */
export function parseVersion(v) {
  const m = String(v == null ? '' : v).trim().match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  return m ? [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)] : [0, 0, 0];
}

/** required が provided と互換か（major が一致し、provided が required 以上）。 */
export function isApiCompatible(required, provided = API_VERSION) {
  const [rMaj, rMin] = parseVersion(required), [pMaj, pMin] = parseVersion(provided);
  return pMaj === rMaj && pMin >= rMin;
}

export function formatVersion(v = ENGINE_VERSION) {
  const [a, b, c] = parseVersion(v);
  return a + '.' + b + '.' + c;
}
