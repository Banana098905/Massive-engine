> **歴史的記録。現在の状態は FEATURE_MATRIX.md を参照。**（この文書は作成時点の内容で、その後更新されていません）

# PARTICLE PRESETS（P3-B）

6 つのプリセットは `src/gpu-particle-presets.js` の**設定データ**です。
描画側にプリセット固有のハードコード演出はなく、emitter / simulation / material の値として
`GPUParticleConfiguration` にマージされます。

```js
MassiveEngine.PARTICLE_PRESET_NAMES;        // ['fire','smoke','sparks','magic','dust','rain']
MassiveEngine.PARTICLE_PRESETS.fire;        // frozen（変更不可）
MassiveEngine.getParticlePreset('fire');    // 複製（変更可）
await engine.particles.create({ maxParticles: 4096, preset: 'fire' });
```

ユーザー指定はプリセットより優先されます:

```js
await engine.particles.create({
  maxParticles: 8192,
  preset: 'fire',
  emitter: { emissionRate: 800, color: [0.4, 0.7, 1, 1] },
  material: { blending: 'additive' }
});
```

## 一覧

| preset | shape | 主な設定 | blending | 印象 |
|---|---|---|---|---|
| `fire` | sphere r=0.18 | rate 320, speed 0.6–1.6, life 0.5–1.2, size 0.05–0.12, color 橙, gravity +1.2, accel +1.5, drag 0.4 | additive | 上に立ち昇る炎 |
| `smoke` | sphere r=0.3 | rate 120, speed 0.2–0.6, life 2–4, size 0.18–0.45, color 灰 alpha 0.35, gravity +0.35, drag 0.55 | alpha | ゆっくり広がる煙 |
| `sparks` | point | rate 420, speed 3–7, life 0.3–0.9, size 0.02–0.05, color 黄, angle 1.2, gravity −9.81, drag 0.15 | additive | 弾ける火花 |
| `magic` | sphere r=0.45 | rate 260, speed 0.3–1.2, life 1–2.5, size 0.04–0.1, color 紫, gravity +0.2, accel +0.6, drag 0.2 | additive | 漂う魔法の粒 |
| `dust` | box [2,0.2,2] | rate 80, speed 0.05–0.3, life 3–6, size 0.02–0.06, color 薄茶 alpha 0.5, gravity −0.05, drag 0.3 | alpha | 浮遊する埃 |
| `rain` | box [3,0.2,3] y=3 | rate 800, speed 6–10, life 1–2, size 0.02–0.04, color 青 alpha 0.6, direction −Y, angle 0.05, gravity −12 | alpha | 降る雨 |

値は `src/gpu-particle-presets.js` が単一の真実です。この表は目安で、正確な数値はコードを参照してください。

## カスタマイズのコツ

- **炎**: `material.blending: 'additive'` のまま、`size` を上げるとボリューム感が出る。
  `gravity` を正にすると上昇、負にすると落ちる。
- **煙**: `color[3]`（alpha）と `size` を調整。`drag` を上げると動きが鈍くなる。
- **火花**: `angle` を大きくすると広がる。`lifetime` を短くすると鋭い。
- **魔法**: `rotationSpeed` と `size` の幅を広げると多様になる。
- **埃**: `emissionRate` を下げ、`lifetime` を長くすると静か。
- **雨**: `emitter.position` をカメラ上方へ。`speed` と `gravity` を揃えると自然。

すべて `particles.updateConfiguration(getParticlePreset(name))` で実行中に切り替えられます
（`maxParticles` と `workgroupSize` は除く）。
