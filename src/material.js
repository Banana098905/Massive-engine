import { uid, parseColor } from './util.js';

/**
 * 金属プリセット。color は PBR シェーダで F0（正面反射率）として使われる。
 * 値は測定 F0（鉄 ~0.56 / 金 ~[1,0.71,0.29] / 銅 ~[0.95,0.64,0.54]）を基準に、
 * このエンジンの非リニア色パイプラインで見分けが付くよう調整した「見た目用」。
 * 鉄を明るい灰色（#c9ccd1 ≒ 0.8）にすると空との明暗差が消えて鈍く見えるため、
 * 鉄は中灰、クロームは少し明るく冷たい色＋低い粗さで差を付ける。
 * roughness は既定値で、Material.metal(name, { roughness }) で上書きできる。
 */
export const METAL_PRESETS = Object.freeze({
  iron: Object.freeze({ label: '鉄', color: Object.freeze([0.50, 0.51, 0.53]), roughness: 0.35 }),
  chrome: Object.freeze({ label: 'クローム', color: Object.freeze([0.62, 0.65, 0.68]), roughness: 0.05 }),
  gold: Object.freeze({ label: '金', color: Object.freeze([1.00, 0.71, 0.29]), roughness: 0.22 }),
  copper: Object.freeze({ label: '銅', color: Object.freeze([0.95, 0.64, 0.54]), roughness: 0.28 }),
});

/**
 * マテリアル。Blinn-Phong 風の単純な照明モデル。
 * unlit: true にすると照明を無視して color(+emissive) をそのまま出力する。
 */
export class Material {
  constructor(o = {}) {
    this.id = uid();
    this.name = o.name || '';
    this.color = parseColor(o.color === undefined ? 0xffffff : o.color, [1, 1, 1]);
    this.emissive = parseColor(o.emissive === undefined ? 0x000000 : o.emissive, [0, 0, 0]);
    this.opacity = o.opacity === undefined ? 1 : o.opacity;
    this.transparent = o.transparent === undefined ? this.opacity < 1 : !!o.transparent;
    this.map = o.map || null;
    this.vertexColors = !!o.vertexColors;
    this.unlit = !!o.unlit;
    this.specular = o.specular === undefined ? 0.15 : o.specular;
    this.shininess = o.shininess === undefined ? 32 : o.shininess;
    // P3: PBR（任意プロパティ。既定は Blinn-Phong の互換モード）
    const num01 = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : d);
    /** true で PBR（metallic-roughness）シェーディング。既定 false = Blinn-Phong。 */
    this.pbr = !!o.pbr;
    this.metallic = num01(o.metallic, 0);
    this.roughness = num01(o.roughness, 0.5);
    /** P3: 法線マップ（Texture）。TANGENT 属性があれば TBN、無ければ画面微分から近似。 */
    this.normalMap = o.normalMap || null;
    this.normalScale = typeof o.normalScale === 'number' && Number.isFinite(o.normalScale) ? o.normalScale : 1;
    this.doubleSided = !!o.doubleSided;
    this.depthTest = o.depthTest !== false;
    this.depthWrite = o.depthWrite === undefined ? !this.transparent : !!o.depthWrite;
    this.alphaTest = o.alphaTest || 0;
    /** 'normal' | 'additive'（透明描画のときの合成方法。additive は光の粒・発光エフェクト向け） */
    this.blending = o.blending === 'additive' ? 'additive' : 'normal';
    /** Material.metal 経由のときのプリセット名。それ以外は null。 */
    this.metalPreset = typeof o.metalPreset === 'string' && METAL_PRESETS[o.metalPreset] ? o.metalPreset : null;
  }
  setColor(c) { parseColor(c, this.color); return this; }
  /**
   * 金属マテリアルを作る。name: 'iron' | 'chrome' | 'gold' | 'copper'。
   * opts で roughness / metallic / color 等を上書きできる（pbr は常に true）。
   * 映り込みには環境が要る: scene.environment（本格 IBL）か
   * scene.environmentAuto = true（解析環境の自動生成）を併用すること。
   */
  static metal(name, opts = {}) {
    const preset = METAL_PRESETS[name];
    if (!preset) throw new RangeError(`Material.metal: 不明な金属 "${name}"（使えるのは ${Object.keys(METAL_PRESETS).join(' / ')}）`);
    return new Material({
      color: preset.color.slice(),
      roughness: preset.roughness,
      metallic: 1,
      ...opts,
      pbr: true,
      metalPreset: name,
    });
  }
  clone() { const m = new Material(this); m.color = this.color.slice(); m.emissive = this.emissive.slice(); return m; }
  dispose() { /* マテリアル自体はGPUリソースを持たない。テクスチャは別途 dispose。 */ }
}
