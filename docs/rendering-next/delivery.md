# 納品文書（PHASE E）— MASSIVE ENGINE 次世代レンダリング R1〜R12

最終更新: 2026-12-30（R1〜R12完了＋水の質改善）
場所: 実験場 `Banana098905/Massive-engine` のみ。Studio（`Banana098905/3D`）は
凍結のまま未変更。昇格は本人が実画面で「良し」と言ったものだけを別途行う。

## 実装済み（段階ごと。詳細は status.md / phase-b-design.md）

| 段階 | 内容 | 状態 |
|---|---|---|
| R1 | GGX事前フィルタIBL、split-sum BRDF LUT、材質マップ、クリアコート、濡れ近似 | IMPLEMENTED（equirect極の歪みはPARTIAL） |
| R2 | 反射プローブ（箱投影、最大2個ブレンド） | PARTIAL（LDR捕捉） |
| R3 | リニア色空間（切替付き、既定legacy） | PARTIAL（補助ターゲットLDR等） |
| R4 | Gerstner波、シーンデプス水深、Beer-Lambert吸収、海/湖/川/池 | PARTIAL（屈折は画面内、Caustics代替） |
| R5 | SSR（深度レイマーチ、濡れた地面） | PARTIAL（画面外は映らない） |
| R6 | PCSS（遮蔽距離で変わる影のぼけ、CSM対応） | PARTIAL（方向光のみ） |
| R7 | TAA（ジッタ+履歴+再投影、分散クリッピング） | PARTIAL（物体速度なし） |
| R8 | ボリュメトリクス（高度霧・雲スラブ・水中、影遮蔽の光の筋） | PARTIAL（単一散乱） |
| R9 | プローブ格子GI、SSAO間接光化 | PARTIAL（静的近似） |
| R10 | 物理大気（Rayleigh/Mie+透過率LUT、月光、季節・天候） | PARTIAL（単一散乱） |
| R11 | 材質プリセット9種（手続き生成、R1マップ接続） | PARTIAL（写真素材でない） |
| R12 | 品質段の一括制御、自動最適化、fps計測、端末推奨 | PARTIAL（実GPU fpsは端末依存） |
| 追加 | 実験場スマホ対応（下シート・44px・軽い既定） | 実機表示はNOT VERIFIED |
| 追加 | 水の質改善（方向性細波・反射ぼかし・GGX太陽反射・岸際フェード） | PARTIAL（屈折は画面内、Caustics代替） |

## 未実装（正直な一覧）

- WebGPUバックエンドへの R1〜R12 の移植（全段階 WebGL2 のみ）。
- キューブマップ直接サンプルのIBL/プローブ（equirect焼きの極の歪みが残る）。
- HDRプローブ捕捉（現在LDR読み戻しで明点が潰れる）。
- 物体速度バッファ（TAA/モーションブラーの動く物の残像は近似）。
- 動的GI（プローブ格子は静的近似、再捕捉まで追従しない）。
- 多重散乱（大気・ボリュメトリクスとも単一散乱+一様項）。
- 本物のCaustics（光輸送でなく代替模様、EXPERIMENTAL）。
- 点光源・スポットの体積光とPCSS。
- 異方性反射、UVタイリング倍率（材質の模様の細かさは生成時scale）。
- dist/配布物の再生成（srcのみ更新。labはsrc直読みで影響なし）。
- 実GPU・実ブラウザ・スマホ実機での見た目とfpsの検証（NOT VERIFIED）。
  最終確認は本人の実画面。

## 制約・既知の問題

- 色空間は既定 legacy（非リニア）。linear は切替時のみ有効で、
  既定化は本人の見た目評価後に判断する。
- 品質段は「上限」として効く。手動設定は書き換えず、段より重い側だけ
  抑える。AOだけは low と自動最適化の深い段階で無効化される。
- 自動最適化はフレーム間隔とCPU時間で判断する。GPUタイマー拡張が
  無い環境ではGPU負荷を完全には検知できない（gpuMs は null で公開）。
- 既存の代替（局所霧シェル・加算シャフト・距離霧）は残っており、
  R8レイマーチと同時有効化すると霧が二重になる。
- テクスチャユニット9〜13は状態キャッシュ対象外（毎回bind）。

## API（R12で追加・拡張したもの）

- `new Engine({ quality: 'low'|'medium'|'high'|'ultra', adaptiveQuality })`
  既定 high。品質段を明示したときだけ段の maxPixelRatio が効く
  （medium=1.5 でスマホ既定と一致、明示 maxPixelRatio が優先）。
- `engine.setQuality(nameOrObject)` / `engine.getQuality()` /
  `engine.getEffectiveQuality()`（自動最適化の段階まで合成した実効品質）。
- `engine.applyQualityToSystems({ cloud, rain, fog, fogVolume })`
  雲・雨・霧システムへ品質段を配る。
- `engine.getPerformanceStats()` fps・frameMs・p50/p95・cpu/描画/GPU時間・
  drawCalls・三角形数。`engine.getStats()` にも quality / frameP50Ms 等を追加。
- 純粋関数: `normalizeQualitySettings` / `effectiveQualitySettings` /
  `capPostEffectSettings` / `recommendedQualityForDevice` /
  `summarizeFrameStats`、定数 `QUALITY_PRESETS` / `QUALITY_NAMES` /
  `ADAPTIVE_STEPS` / `QUALITY_STATUS`。
- 品質段の項目: renderScale / shadows / shadowMapSize / lodBias（既存4項目、
  値は従来どおり）+ maxPixelRatio / reflectionResolution / probeResolution /
  probeCapturesPerFrame / cloudQuality / rainQuality / fogQuality /
  postResolutionScale / ssrSteps / ssrResolutionScale / volumetricQuality /
  bloomIterations / aoEnabled / motionBlurSamples / antialiasSamples。
  `setOptions` でも個別に指定できる。

## 動作確認方法（本人用、個別の枠）

- 品質だけ: https://banana098905.github.io/Massive-engine/lab/quality.html?v=20261230f
  品質段を low→ultra と切り替えて fps と解像度・影・SSR上限が変わるか。
  負荷（球の数）を上げて自動最適化を入れると、段階が下がって fps が
  目標へ寄るか。スマホでは最初から medium か。
- 他の枠は status.md の「動作確認方法」一覧（金属・水・ガラス・鏡・
  濡れた地面・影・ギザギザ・霧と光・間接光・空・材質・色・プローブ）。

## 検証（R12時点）

- `npm test` 全件: 768 pass / 1 skip / 0 fail（769件、R11時点759+新規9）。
- 起動スモーク: 品質ページ相当のシーン（球120個+濡れた地面+雲+雨）を
  Nodeで構築し、品質段ごとにシステムへ配って5フレーム実行。
  全labページ使用API機械走査: 欠落0。
- シェーダは無変更のため実コンパイル再実行はしていない
  （未宣言uniform回帰テストは全件に含まれ合格）。
- 実描画・実GPU・スマホ実機は未確認（NOT VERIFIED）。
