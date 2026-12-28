# カメラの仕上げ（段階5: AA / 被写界深度 / モーションブラー / ビネット / 色調整）

分類は FEATURE_MATRIX.md の6区分。すべて既定 OFF で、OFF のときは従来経路
（追加サンプルなし）。実描画・実GPUでの見た目は NOT VERIFIED（数値テストのみ）。

## 設定（PostProcessPipeline.setEffect）

検証は既存効果と同じ流儀: 列挙値の不正は RangeError、非有限は TypeError、
範囲外はクランプ。コンストラクタ経由の未検証値も描画時に正規化される。

| 効果 | 設定 | 既定値 |
|---|---|---|
| `antialias` | `enabled`, `mode: 'fxaa'\|'msaa'\|'both'`, `samples: 2-8`, `strength: 0-1` | `false, 'fxaa', 4, 1` |
| `depthOfField` | `enabled`, `focusDistance: 0.1-500`, `focusRange: 0.1-200`, `aperture: 0.7-22`, `focalLength: 8-200`, `maxBlur: 0-32` (px) | `false, 10, 6, 2.8, 35, 12` |
| `motionBlur` | `enabled`, `strength: 0-2`, `shutter: 0-1`, `samples: 4-24` | `false, 0.5, 0.5, 12` |
| `vignette` | `enabled`, `strength: 0-1`, `radius: 0-1.5`, `softness: 0.01-1` | `false, 0.35, 0.75, 0.45` |
| `colorGrade` | `enabled`, `preset: 'custom'\|'natural'\|'warm'\|'cool'\|'vivid'\|'mono'`, `saturation: 0-2`, `contrast: 0-2`, `temperature: -1..1`, `tint: -1..1` | `false, 'custom', 1, 1, 0, 0` |
| `bloom`（追加分） | `softKnee: 0-1`, `radius: 0.25-4` | `0, 1`（従来と同一） |

色調整プリセットの実効値（preset が custom 以外のときはこちらが優先。
手で数値を変えたいときは preset を custom にする）:

| preset | saturation | contrast | temperature | tint |
|---|---|---|---|---|
| natural | 1.05 | 1.03 | 0.05 | 0 |
| warm | 1.08 | 1.02 | 0.35 | 0.05 |
| cool | 0.95 | 1.04 | -0.35 | -0.05 |
| vivid | 1.35 | 1.12 | 0.1 | 0 |
| mono | 0 | 1.08 | 0 | 0 |

## 適用順序（renderer の _postPass）

DOF / モーションブラー / FXAA のサンプリング段 → AO → ブルーム加算 →
トーンマップ → 色調整 → ビネット → 既存の味付け
（posterize / dithering / outline / カスタムシェーダ）。

テクスチャユニット（ポストパス内）: source 0、深度 1、bloom 3、AO 6。
既存の割当（AO unit6・bloom unit3）は維持し、深度は unit1 を使う。

## 各効果の仕組みと制限（偽装しない）

- **FXAA (PARTIAL)**: 輝度エッジの方向に沿ってぼかす近似。トーンマップ前の
  HDR 輝度で判定する。完全な FXAA 3.11 ではない。strength で混ぜ具合を調整。
- **MSAA (PARTIAL)**: マルチサンプル描画先へ描いて解決する。antialias が
  msaa/both のときは HDR でなくても使う（RGBA8）。HDR 時は RGBA16F。
  既存の「HDR 時 MSAA4」は antialias OFF でも従来どおり。実際のサンプル数は
  環境の MAX_SAMPLES で頭打ちになり、Engine の antialias オプションが
  false のときは使わない。結果は `stats.msaa` / `stats.antialias` に出る。
- **被写界深度 (PARTIAL)**: 深度テクスチャから錯乱円半径を求め、16サンプルの
  深度考慮ギャザーでぼかす。focusRange はピントが合う範囲の全幅
  （focusDistance ± focusRange/2 でぼけ 0）。絞りが小さいほど・焦点距離が
  長いほど強い。前景のにじみは近似で、ボケの形（玉ボケ等）は無い。
  透視投影カメラのみ（平行投影では無効になり stats.dof に理由が出る）。
- **モーションブラー (PARTIAL)**: 前フレームの viewProjection と現在の逆VP・
  深度から画面速度を再構成し、速度方向に samples 回サンプルする。
  **カメラの動きだけ**で、物体ごとの速度バッファは無い（動く物体自体は
  ぼけない）。初回フレームは速度 0。ぼけ幅は strength × shutter 倍、
  最大 64px で頭打ち。透視投影カメラのみ。
- **ビネット (IMPLEMENTED)**: 中心 1、四隅 1-strength。距離は四隅が
  sqrt(2) になるよう aspect で正規化した画面相対の楕円形。
- **色調整 (IMPLEMENTED)**: トーンマップ後に適用。色温度/色被りのゲイン →
  コントラスト（0.5 中心）→ 彩度（輝度中心）の順。temperature 正 = 暖色、
  tint 正 = マゼンタ寄り。
- **ブルーム softKnee / radius (IMPLEMENTED)**: softKnee は明部抽出の膝
  （閾値の前後 softKnee × threshold の幅でなめらかに立ち上げる）、
  radius はぼかし半径の倍率。softKnee 0 / radius 1 で従来と同一。
  段階1のブルーム本体（抽出・ぼかし・合成）は変えていない。

## CPU 参照 API（src/camera-finish.js、GLSL と同じ式）

- `normalizeAntialiasSettings` / `normalizeDepthOfFieldSettings` /
  `normalizeMotionBlurSettings` / `normalizeVignetteSettings` /
  `normalizeColorGradeSettings` / `normalizeBloomFinishSettings` /
  `normalizeCameraFinishSettings`（範囲外クランプ、不正値は既定値）
- `COLOR_GRADE_PRESETS`, `resolveColorGrade(settings)`
- `circleOfConfusionPx(depth, settings)` 錯乱円半径 px（焦点で 0）
- `colorGradeRGB(rgb, settings)`, `vignetteFactor(uv, settings, aspect)`
- `motionBlurVelocity(uv, depth, prevVP, invVP, settings?)` UV 単位/フレーム
- `CAMERA_FINISH_STATUS` 分類の明示

## stats

`renderer.stats.antialias` / `stats.dof` / `stats.motionBlur` に
`'off'` / `'fxaa'` / `'msaa4'` / `'fxaa+msaa4'` / `'on'` /
`'on (camera only)'` / `'unsupported (perspective camera only)'` 等が出る。

## サンプル

`examples/camera-finish.html?scene=aa|dof|motion|grade`
（付箋ロボット風の近景＋施設風の背景。motion はカメラが自動で左右に動く）
