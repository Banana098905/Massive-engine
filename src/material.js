import { uid, parseColor } from './util.js';
import { normalizeAnisotropySettings } from './anisotropy.js';
import { normalizeWindSettings } from './vegetation.js';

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
    // R3: color/emissive の色空間。'srgb'（既定、作者指定の表示色）か
    // 'linear'（すでにリニア値。金属プリセットの測定F0はこちら）。
    // engine の colorSpace:'linear' のときだけ変換に使われ、legacy では無視される。
    if (o.colorSpace !== undefined && o.colorSpace !== 'srgb' && o.colorSpace !== 'linear')
      throw new RangeError(`Material colorSpace は srgb / linear のいずれかです（受け取った値: ${String(o.colorSpace)}）`);
    this.colorSpace = o.colorSpace || 'srgb';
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
    // 2026-12-29: 材質マップ各スロット（PBR時のみ有効。glTF metallicRoughness は
    // roughnessMap= G / metallicMap= B として同じテクスチャを両方に渡せる）
    this.roughnessMap = o.roughnessMap || null;   // Gチャンネル × roughness
    this.metallicMap = o.metallicMap || null;     // Bチャンネル × metallic
    this.aoMap = o.aoMap || null;                 // Rチャンネル。間接光（IBL/ambient）のみに掛かる
    this.emissiveMap = o.emissiveMap || null;     // RGB × emissive
    /** 環境光（IBL）の強さ倍率 0..4。既定1。 */
    this.envMapIntensity = (typeof o.envMapIntensity === 'number' && Number.isFinite(o.envMapIntensity)) ? Math.max(0, Math.min(4, o.envMapIntensity)) : 1;
    /** クリアコート（塗装・車体等の透明な艶層）0..1 と、その粗さ 0..1。既定0=無効。 */
    this.clearcoat = num01(o.clearcoat, 0);
    this.clearcoatRoughness = num01(o.clearcoatRoughness, 0.08);
    /**
     * R5: 画面空間反射（SSR）の反射マスク 0..1。既定0=反射を受けない。
     * postProcessing の 'ssr' を有効化したときだけ効く。濡れた地面・
     * 磨いた床など、実景を映したい面に付ける（applyWetness でも上がる）。
     */
    this.ssr = num01(o.ssr, 0);
    /**
     * R13: 異方性反射（ブラッシュドメタル、PBR時のみ）と UV 変換。
     * anisotropy 0..1（既定0=等方で従来と完全同一）、
     * anisotropyRotation は筋の向きを法線周りに回す角度（ラジアン）。
     * 筋は接線方向、ハイライトは筋に直交する方向へ伸びる。
     * mapRepeat / mapOffset / mapRotation は全マップ共通の UV 変換
     * uv' = mapOffset + R(mapRotation) * (mapRepeat * uv)（既定は恒等）。
     * 正規化・制限は src/anisotropy.js を参照（IBLは近似でPARTIAL）。
     */
    const aniso = normalizeAnisotropySettings(o);
    this.anisotropy = aniso.anisotropy;
    this.anisotropyRotation = aniso.anisotropyRotation;
    this.mapRepeat = aniso.mapRepeat;
    this.mapOffset = aniso.mapOffset;
    this.mapRotation = aniso.mapRotation;
    this.normalScale = typeof o.normalScale === 'number' && Number.isFinite(o.normalScale) ? o.normalScale : 1;
    /**
     * 植物の風揺れ（2026-12-30）。windStrength 既定0=OFFで従来と完全同一。
     * >0 で頂点シェーダが幹を根元固定で曲げ、葉（uv.x=葉ウェイト）を
     * 位相差で揺らす。式と制限は src/vegetation.js を参照。
     */
    const wind = normalizeWindSettings(o);
    this.windStrength = wind.windStrength;
    this.windDirection = wind.windDirection;
    this.windGust = wind.windGust;
    this.windFrequency = wind.windFrequency;
    this.windHeight = wind.windHeight;
    this.windLeafFlutter = wind.windLeafFlutter;
    this.doubleSided = !!o.doubleSided;
    this.depthTest = o.depthTest !== false;
    this.depthWrite = o.depthWrite === undefined ? !this.transparent : !!o.depthWrite;
    this.alphaTest = o.alphaTest || 0;
    /** 'normal' | 'additive'（透明描画のときの合成方法。additive は光の粒・発光エフェクト向け） */
    this.blending = o.blending === 'additive' ? 'additive' : 'normal';
    /** Material.metal 経由のときのプリセット名。それ以外は null。 */
    this.metalPreset = typeof o.metalPreset === 'string' && METAL_PRESETS[o.metalPreset] ? o.metalPreset : null;
    /** R11: createMaterialPreset 経由のときの材質プリセット名。それ以外は null。 */
    this.materialPreset = typeof o.materialPreset === 'string' ? o.materialPreset : null;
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
      // プリセット色は測定F0（リニア値）。color を上書きした場合は
      // 作者指定の表示色として sRGB 扱いにする（明示指定があればそちら）。
      ...opts,
      colorSpace: opts.colorSpace || (opts.color !== undefined ? 'srgb' : 'linear'),
      pbr: true,
      metalPreset: name,
    });
  }
  clone() { const m = new Material(this); m.color = this.color.slice(); m.emissive = this.emissive.slice(); m.mapRepeat = m.mapRepeat.slice(); m.mapOffset = m.mapOffset.slice(); m.windDirection = m.windDirection.slice(); return m; }
  /** 濡れた表面の近似: 色を暗くし粗さを下げ、環境反射を上げる（元の値は wetness=0 で戻せるよう保持しない単純版）。 */
  applyWetness(wetness = 0.7) {
    const w = Math.max(0, Math.min(1, wetness));
    if (!this._dry) this._dry = { color: this.color.slice(), roughness: this.roughness, envMapIntensity: this.envMapIntensity, ssr: this.ssr };
    const d = this._dry;
    this.color = d.color.map(c => c * (1 - 0.45 * w));
    this.roughness = d.roughness * (1 - 0.75 * w);
    this.envMapIntensity = d.envMapIntensity * (1 + 0.8 * w);
    // R5: 濡れた面は画面空間反射も受ける（SSR有効時のみ効く。既定OFF互換）
    this.ssr = Math.max(d.ssr, Math.min(1, w * 0.95));
    return this;
  }
  dispose() { /* マテリアル自体はGPUリソースを持たない。テクスチャは別途 dispose。 */ }
}
