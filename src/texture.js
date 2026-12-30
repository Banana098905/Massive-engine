import { uid, parseColor, MassiveEngineError } from './util.js';

/**
 * テクスチャ。source は HTMLImageElement / HTMLCanvasElement / ImageBitmap / {data:Uint8Array(RGBA), width, height}。
 * CPU側の source を保持するため、コンテキスト消失後も再アップロードできる。
 */
export class Texture {
  constructor(source = null, options = {}) {
    this.id = uid();
    this.name = options.name || '';
    this.source = null;
    this.width = 0; this.height = 0;
    this.wrapS = options.wrapS || 'repeat';
    this.wrapT = options.wrapT || 'repeat';
    this.minFilter = options.minFilter || 'mipmap'; // 'nearest' | 'linear' | 'mipmap'
    this.magFilter = options.magFilter || 'linear'; // 'nearest' | 'linear'
    this.flipY = options.flipY !== false;
    // R3: カラーテクスチャ（map / emissiveMap）の色空間。'srgb'（既定）か
    // 'linear'（すでにリニア値の色データ）。法線・roughness等のデータ
    // テクスチャは色ではないので変換対象外（この値は使われない）。
    if (options.colorSpace !== undefined && options.colorSpace !== 'srgb' && options.colorSpace !== 'linear')
      throw new RangeError(`Texture colorSpace は srgb / linear のいずれかです（受け取った値: ${String(options.colorSpace)}）`);
    this.colorSpace = options.colorSpace || 'srgb';
    this.version = 0;
    this.url = options.url || null;
    this.params = options.params || null; // 手続き型テクスチャの生成条件（シーンJSON用）
    // 事前計算ミップチェーン（GGX事前フィルタIBL等）。[{data:Uint8Array,width,height},...]
    // level0 は source と同寸法、以降は各辺が半分（1未満にしない）。renderer が
    // generateMipmap の代わりに各レベルを直接アップロードする。
    this.mipLevels = null;
    if (options.mipLevels) this.setMipLevels(options.mipLevels);
    // キューブマップIBL用ミップチェーン（任意・既定なし）。
    // [{faces:[{data,width,height}×6],width,height},...]、面順 +X,-X,+Y,-Y,+Z,-Z。
    // cubeFormat 'rgbe8'（Uint8 RGBE）/ 'rgba16f'（Uint16 半精度）。
    // 2D source（equirect）とは独立に保持し、renderer が target ごとに上げる。
    this.cubeMipLevels = null;
    this.cubeFormat = options.cubeFormat === 'rgba16f' ? 'rgba16f' : 'rgbe8';
    if (options.cubeMipLevels) this.setCubeMipLevels(options.cubeMipLevels, this.cubeFormat);
    this.error = null;
    this.ready = false;
    this.loaded = Promise.resolve(this);
    this._gpu = new Map();
    if (source) this.setSource(source);
  }
  setSource(source) {
    if (source && source.data) {
      if (!(source.data instanceof Uint8Array || source.data instanceof Uint8ClampedArray) || source.data.length !== source.width * source.height * 4) throw new RangeError('Texture: {data,width,height} は RGBA8 (width*height*4 バイト) が必要です。');
      this.width = source.width; this.height = source.height;
    } else if (source) {
      this.width = source.naturalWidth || source.videoWidth || source.width || 0; this.height = source.naturalHeight || source.videoHeight || source.height || 0;
      if (!this.width || !this.height) throw new RangeError('Texture: 画像サイズが 0 です（読み込み前の画像では Texture.fromURL を使用）。');
    }
    this.source = source; this.ready = !!source; this.version++;
    return this;
  }
  setMipLevels(levels) {
    if (!Array.isArray(levels) || levels.length < 2) throw new RangeError('Texture.setMipLevels: 2レベル以上の配列が必要です。');
    let pw = 0, ph = 0;
    this.mipLevels = levels.map((lv, i) => {
      if (!lv || !(lv.data instanceof Uint8Array) || !(lv.width > 0) || !(lv.height > 0) || lv.data.length !== lv.width * lv.height * 4)
        throw new RangeError(`Texture.setMipLevels: level ${i} は RGBA8 {data,width,height} が必要です。`);
      if (i > 0 && (lv.width > pw || lv.height > ph)) throw new RangeError('Texture.setMipLevels: レベルが進むほど小さくしてください。');
      pw = lv.width; ph = lv.height;
      return { data: lv.data, width: lv.width, height: lv.height };
    });
    this.minFilter = 'mipmap';
    this.version++;
    return this;
  }
  setCubeMipLevels(levels, format = 'rgbe8') {
    if (!Array.isArray(levels) || levels.length < 1) throw new RangeError('Texture.setCubeMipLevels: 1レベル以上の配列が必要です。');
    const fmt = format === 'rgba16f' ? 'rgba16f' : 'rgbe8';
    let pw = 0;
    this.cubeMipLevels = levels.map((lv, i) => {
      if (!lv || !Array.isArray(lv.faces) || lv.faces.length !== 6 || !(lv.width > 0) || lv.width !== lv.height)
        throw new RangeError(`Texture.setCubeMipLevels: level ${i} は正方形の6面が必要です。`);
      if (i > 0 && lv.width > pw) throw new RangeError('Texture.setCubeMipLevels: レベルが進むほど小さくしてください。');
      pw = lv.width;
      const faces = lv.faces.map((f, fi) => {
        const okType = fmt === 'rgba16f' ? f.data instanceof Uint16Array : f.data instanceof Uint8Array;
        if (!f || !okType || f.width !== lv.width || f.height !== lv.height || f.data.length !== lv.width * lv.height * 4)
          throw new RangeError(`Texture.setCubeMipLevels: level ${i} face ${fi} は ${fmt} の {data,width,height} が必要です。`);
        return { data: f.data, width: f.width, height: f.height };
      });
      return { faces, width: lv.width, height: lv.height };
    });
    this.cubeFormat = fmt;
    this.version++;
    return this;
  }
  needsUpdate() { this.version++; return this; }
  get byteSize() {
    let bytes = this.mipLevels ? this.mipLevels.reduce((a, l) => a + l.width * l.height * 4, 0)
      : this.width * this.height * 4 * (this.minFilter === 'mipmap' ? 4 / 3 : 1);
    if (this.cubeMipLevels) {
      const bpp = this.cubeFormat === 'rgba16f' ? 8 : 4;
      bytes += this.cubeMipLevels.reduce((a, l) => a + l.width * l.height * 6 * bpp, 0);
    }
    return bytes;
  }
  dispose() { for (const r of Array.from(this._gpu.keys())) r._freeTexture(this); this._gpu.clear(); }

  /** URL から非同期読み込み。返り値はすぐ使える（読み込み完了までは白）。完了は texture.loaded (Promise)。 */
  static fromURL(url, options = {}) {
    const tex = new Texture(null, Object.assign({ url }, options));
    if (typeof Image === 'undefined') { tex.error = new MassiveEngineError('Image が利用できない環境です。', 'E_TEXTURE_LOAD'); tex.loaded = Promise.reject(tex.error); tex.loaded.catch(() => {}); return tex; }
    tex.loaded = new Promise((resolve, reject) => {
      const img = new Image();
      if (options.crossOrigin !== null) img.crossOrigin = options.crossOrigin || 'anonymous';
      img.onload = () => { try { tex.setSource(img); resolve(tex); } catch (e) { tex.error = e; reject(e); } };
      img.onerror = () => { tex.error = new MassiveEngineError('テクスチャを読み込めません: ' + url, 'E_TEXTURE_LOAD'); reject(tex.error); };
      img.src = url;
    });
    tex.loaded.catch(() => {});
    return tex;
  }
  static fromCanvas(canvas, options) { return new Texture(canvas, options); }
  static solid(color = '#ffffff', options) {
    const c = parseColor(color); const data = new Uint8Array([Math.round(c[0] * 255), Math.round(c[1] * 255), Math.round(c[2] * 255), 255]);
    return new Texture({ data, width: 1, height: 1 }, Object.assign({ minFilter: 'nearest', magFilter: 'nearest' }, options));
  }
  /** 手続き型チェッカー。画像ファイル不要で動作確認できる。 */
  static checker(size = 64, cells = 8, colorA = '#ffffff', colorB = '#8890a0', options) {
    const a = parseColor(colorA), b = parseColor(colorB), data = new Uint8Array(size * size * 4), cs = size / cells;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const c = ((Math.floor(x / cs) + Math.floor(y / cs)) & 1) ? b : a, i = (y * size + x) * 4;
      data[i] = c[0] * 255; data[i + 1] = c[1] * 255; data[i + 2] = c[2] * 255; data[i + 3] = 255;
    }
    return new Texture({ data, width: size, height: size }, Object.assign({ name: 'checker', params: { type: 'checker', size, cells, colorA, colorB } }, options));
  }
}
