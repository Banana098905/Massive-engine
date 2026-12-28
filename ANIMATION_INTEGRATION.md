> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# ANIMATION INTEGRATION（P3-D）

対象: `src/animation.js`, `src/skeleton.js`, `src/gpu-skinning.js`。

## 1. 方針

Animation System 全体を GPU へ移植しない。P3-D で GPU へ移すのは**頂点の Skinning**だけ。

| 処理 | 実行場所 | 状態 |
|---|---|---|
| Clip 評価 / key 補間 | CPU（既存 `SkeletalAnimator`） | そのまま |
| Loop / Speed / Blend / Fade / Events | CPU（既存） | そのまま |
| Bone 階層 / ポーズ更新 | CPU（既存 scene graph） | そのまま |
| IK（`solveIK`） | CPU（既存） | そのまま |
| Inverse Bind / Joint Matrix | CPU（`Skeleton.computeJointMatrices`） | P3-D で共通化 |
| Joint Matrix upload | CPU → GPU（変更分のみ） | P3-D |
| 頂点 LBS（position / normal） | **GPU Compute** | P3-D |

将来、clip 評価や Joint Matrix を GPU へ移す場合は、JointMatrixBuffer を
「GPU が書く storage」に変える拡張点がある。現時点では未実装。

## 2. 1 フレームの順序

`Engine._step(dt)`:

1. `_updates`（ユーザーコールバック）
2. `_animators` → `SkeletalAnimator.update(dt)`
   - clip を評価して Bone の TRS を設定
   - `skeleton.updateSkins()`（GPU binding は skip）
3. `_systems` → `GPUSkinningSystem.update(dt)`
   - `computeJointMatrices()`
   - 変更された Joint Matrix を upload

`Engine._renderFrame()`:

4. `WebGPUBackend.render()`
   - `_prepareSkinning()` が ComputePass をエンコード
   - RenderPass が GPU 出力バッファを頂点入力として描画

Animation が停止している場合も `SkeletalAnimator.update()` は `updateSkins()` を呼ぶが、
GPU binding があるため頂点は変更されない。Joint Matrix が変化しなければ
`JointMatrixBuffer` の差分比較で upload も dispatch も行われない。

## 3. 使い方（デモ A）

```js
const anim = new MassiveEngine.SkeletalAnimator(skeleton);
anim.addClip('wave', clip);
anim.play('wave', { loop: true, speed: 1 });
engine.addAnimator(anim);

const skin = await engine.skinning.create({ mesh, skeleton, binding, mode: 'gpu' });
```

- `anim.speed` の変更はそのまま反映される。
- `pause` は `anim.stop()`、再開は `anim.play()`。
- `reset` は Bone の回転を初期化して `anim.time = 0`。
- IK は従来どおり `skeleton.solveIK()` で解き、その後 GPU が Joint Matrix を読む。

## 4. 既存機能の維持

P3-D は `SkeletalAnimator` の API・挙動を変更していない。
`Skeleton.updateSkins()` は GPU binding が無い場合、従来と同一の CPU パスを通る
（既存テスト `engine2-additions` / `ik` が通過）。

## 5. 制限

- glTF animation channel の自動変換は未実装。
- Animation Events / Blend は CPU 側のみ。
- GPU 上の clip 評価、GPU IK、GPU morph target は未実装。
