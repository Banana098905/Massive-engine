# 光の土台（太陽・露出・ブルーム・影・AO）

分類は FEATURE_MATRIX.md を参照。描画の確認は Chromium + SwiftShader（ソフトウェア描画）のみ。実GPU・他ブラウザは NOT VERIFIED。

## 方位と高度
Y が上。方位 0 度 = -Z（北）、+90 度 = +X（東）、±180 度 = +Z（南）、-90 度 = -X（西）。上から見て時計回りが正。
高度 0 度 = 地平線、90 度 = 真上。指定範囲は方位 -180〜180、高度 -10〜90。

## API
- `sunVector(az, el)` 太陽のある向き / `sunAnglesFromVector(x,y,z)` / `sunAnglesFromTime(hours)`
- `sunLighting(el, az)` 高度に応じた空・霧・環境光・方向光の値（純粋関数）。高度 -2 度未満の方向光は月明かり（反対方位・高度35度）
- `DayNightCycle.setSunAngles(az, el)` / `clearSunAngles()`
- `SkySystem.setSunAngles(az, el)` / `setSunDisc({enabled,sizeDeg,glow,intensity,color})` / `setColors(...)`
  - sizeDeg は直径（既定 3 度。実際の太陽は約 0.53 度）、glow 0〜4
- `scene.shadowSettings = { softness: 0..4, darkness: 0..1 }`（softness は影テクセル単位の半径。1 は従来の 3x3 PCF と同一）
- `new SpotLight(color, intensity, range, { angle, penumbra, direction, castShadow })` angle は外側の半角（度）
- `PointLight.castShadow = true`
- `postProcessing.setEffect('ao', { enabled, strength: 0..3, radius: 0.05..5 })`
- toneMapping / bloom が有効なときは自動で HDR（RGBA16F）描画先を使う。非対応環境では LDR に落ち `stats.hdrReason` に理由

## 上限
点光源 8 灯（影 2 灯）、スポット 4 灯（影 2 灯）、方向光 2 灯（影は先頭 1 灯）。超過は `stats.lightWarnings` と console.warn。

## 制限
- ライティングはリニア色空間ではない（従来どおり）。ACES は中間調が暗めになるので露出 1.1〜1.6 が目安。
- AO は深度のみの画面空間近似。半透明の後ろや画面外は考慮しない。
- 太陽の円盤は Sky が有効なときだけ描く。
