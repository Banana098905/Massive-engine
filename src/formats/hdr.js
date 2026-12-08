/*
 * Radiance HDR（RGBE）読み込み。
 * parseHDR(data) → { width, height, rgbe: Uint8Array(w*h*4), data: Float32Array(w*h*3)（線形 RGB）, exposure, gamma }
 * 対応: ヘッダ（FORMAT=32-bit_rle_rgbe）、解像度行（-Y h +X w / +Y h -X w）、旧式フラット走査線、
 *       新式 RLE 走査線（RGBE 各チャンネルのランレングス）。未対応: XYZE。
 */
import { MassiveEngineError } from '../util.js';

function bytesOf(data) {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new MassiveEngineError('HDR: string / ArrayBuffer / TypedArray が必要です。', 'E_HDR');
}

export function parseHDR(data) {
  const bytes = bytesOf(data);
  let p = 0;
  const readLine = () => { let s = ''; while (p < bytes.length) { const c = bytes[p++]; if (c === 10) break; if (c !== 13) s += String.fromCharCode(c); } return s; };
  const first = readLine();
  if (!/^#\?(RADIANCE|RGBE|HDR)/.test(first)) throw new MassiveEngineError('HDR: Radiance 形式ではありません。', 'E_HDR');
  let exposure = 1, gamma = 1, format = '';
  for (let guard = 0; guard < 1000; guard++) {
    const line = readLine();
    if (line === '') break;
    if (line.startsWith('FORMAT=')) format = line.slice(7).trim();
    else if (line.startsWith('EXPOSURE=')) exposure *= parseFloat(line.slice(9));
    else if (line.startsWith('GAMMA=')) gamma = parseFloat(line.slice(6));
  }
  if (format && format !== '32-bit_rle_rgbe') throw new MassiveEngineError('HDR: 未対応の FORMAT: ' + format, 'E_HDR_UNSUPPORTED');
  const res = readLine().trim().match(/^([+-])([XY])\s+(\d+)\s+([+-])([XY])\s+(\d+)$/);
  if (!res) throw new MassiveEngineError('HDR: 解像度行が不正です。', 'E_HDR');
  const h = +res[3], w = +res[6];
  if (!(w > 0 && h > 0) || w * h > 1 << 28) throw new MassiveEngineError('HDR: 解像度が不正です。', 'E_HDR');
  const flipY = res[1] === '-' && res[2] === 'Y', flipX = res[4] === '-' && res[5] === 'X';
  const rgbe = new Uint8Array(w * h * 4);
  const put = (x, y, r, g, b, e) => { const xx = flipX ? w - 1 - x : x, yy = flipY ? h - 1 - y : y, o = (yy * w + xx) * 4; rgbe[o] = r; rgbe[o + 1] = g; rgbe[o + 2] = b; rgbe[o + 3] = e; };
  for (let y = 0; y < h; y++) {
    let x = 0;
    const isNewRLE = w >= 8 && w < 32768 && p + 4 <= bytes.length && bytes[p] === 2 && bytes[p + 1] === 2 && ((bytes[p + 2] << 8) | bytes[p + 3]) === w;
    if (isNewRLE) {
      p += 4;
      const scan = new Uint8Array(w * 4);
      for (let c = 0; c < 4; c++) {
        let i = 0;
        while (i < w) {
          if (p >= bytes.length) throw new MassiveEngineError('HDR: データが途中で終了しました。', 'E_HDR');
          const n = bytes[p++];
          if (n > 128) { const run = n - 128, v = bytes[p++]; for (let k = 0; k < run; k++) scan[(i + k) * 4 + c] = v; i += run; }
          else { for (let k = 0; k < n; k++) scan[(i + k) * 4 + c] = bytes[p++]; i += n; }
          if (i > w) throw new MassiveEngineError('HDR: 走査線の長さが不正です。', 'E_HDR');
        }
      }
      for (let i = 0; i < w; i++) put(i, y, scan[i * 4], scan[i * 4 + 1], scan[i * 4 + 2], scan[i * 4 + 3]);
    } else {
      // 旧式: フラットな RGBE（走査線ごとに RLE の可能性もあるが、ここではフラットとして読む）
      for (; x < w; x++) {
        if (p + 4 > bytes.length) throw new MassiveEngineError('HDR: データが途中で終了しました。', 'E_HDR');
        const r = bytes[p], g = bytes[p + 1], b = bytes[p + 2], e = bytes[p + 3]; p += 4;
        if (r === 1 && g === 1 && b === 1) { // 旧式 RLE: 直前画素を e 回繰り返す
          const prev = x > 0 ? ((y * w + x - 1) * 4) : -1;
          for (let k = 0; k < e && x < w; k++, x++) { if (prev >= 0) put(x, y, rgbe[prev], rgbe[prev + 1], rgbe[prev + 2], rgbe[prev + 3]); }
        } else put(x, y, r, g, b, e);
      }
    }
  }
  const out = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const e = rgbe[i * 4 + 3];
    if (e === 0) continue;
    const f = Math.pow(2, e - 136); // e - (128 + 8)
    out[i * 3] = rgbe[i * 4] * f; out[i * 3 + 1] = rgbe[i * 4 + 1] * f; out[i * 3 + 2] = rgbe[i * 4 + 2] * f;
  }
  return { width: w, height: h, rgbe, data: out, exposure, gamma };
}
