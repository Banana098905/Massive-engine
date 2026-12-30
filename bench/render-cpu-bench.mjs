/*
 * 描画 CPU 側ベンチ（Node モック GL / モック GPU）。
 * 実 GPU 性能ではない。状態変更・uniform 送信・GL 呼び出し回数と
 * CPU 側の描画リスト構築コストを測るためのもの。
 *
 *   node bench/render-cpu-bench.mjs
 *
 * 2026-12-30 実測（このベンチ、1000メッシュ・影あり・1フレーム平均）:
 *   同一PBR材質+全マップ: GL呼び出し 23049 -> 5067、uniform1f 10007 -> 17
 *   2材質交互          : GL呼び出し 16049 -> 5071
 *   素のBlinn-Phong    : GL呼び出し 11036 -> 5042
 * （左は材質uniformキャッシュ導入前の計測値）
 */
import { WebGL2Renderer } from '../src/renderer.js';
import { Scene, Mesh, PerspectiveCamera, AmbientLight, DirectionalLight } from '../src/node.js';
import { Geometry } from '../src/geometry.js';
import { Material } from '../src/material.js';
import { Texture } from '../src/texture.js';

function makeGL() {
  const counts = new Map(); let constId = 1; const consts = new Map();
  const special = {
    getExtension: () => null,
    getParameter: () => 8192,
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getShaderInfoLog: () => '', getProgramInfoLog: () => '',
    getUniformLocation: (p, n) => ({ p, n }),
    getAttribLocation: () => 0,
    checkFramebufferStatus: () => {
      if (!consts.has('FRAMEBUFFER_COMPLETE')) consts.set('FRAMEBUFFER_COMPLETE', constId++);
      return consts.get('FRAMEBUFFER_COMPLETE');
    },
    isContextLost: () => false,
    getError: () => 0,
    getQueryParameter: () => false
  };
  return new Proxy({}, {
    get(t, prop) {
      if (prop === '__counts') return counts;
      if (typeof prop !== 'string') return undefined;
      if (/^[A-Z][A-Z0-9_]*$/.test(prop)) {
        if (!consts.has(prop)) consts.set(prop, constId++);
        return consts.get(prop);
      }
      if (!t[prop]) {
        t[prop] = (...args) => {
          counts.set(prop, (counts.get(prop) || 0) + 1);
          if (special[prop]) return special[prop](...args);
          if (prop.startsWith('create')) return { kind: prop };
          return undefined;
        };
      }
      return t[prop];
    }
  });
}

function scenario(name, build, frames = 60) {
  const gl = makeGL();
  const canvas = { width: 640, height: 400, getContext: () => gl };
  const r = new WebGL2Renderer(canvas, {});
  const scene = new Scene();
  scene.background = [0.1, 0.1, 0.12];
  scene.add(new AmbientLight(0xffffff, 0.4));
  scene.add(new DirectionalLight(0xffffff, 1.5, { direction: [-0.5, -0.8, -0.3], castShadow: true }));
  build(scene);
  const cam = new PerspectiveCamera(50, 0.1, 500);
  cam.setPosition(0, 8, 34); cam.lookAt(0, 0, 0);
  r.render(scene, cam, { time: 0, shadows: true, shadowMapSize: 1024 }); // warmup
  gl.__counts.clear();
  const times = [];
  for (let f = 0; f < frames; f++) {
    const t0 = performance.now();
    r.render(scene, cam, { time: f / 60, shadows: true, shadowMapSize: 1024 });
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)];
  let total = 0;
  for (const v of gl.__counts.values()) total += v;
  const st = r.stats;
  console.log(`\n== ${name} ==`);
  console.log(`drawCalls=${st.drawCalls} shadowDrawCalls=${st.shadowDrawCalls} cpuMedianMs/frame(mock)=${median.toFixed(3)} glCalls/frame=${Math.round(total / frames)}`);
  console.log(`stateChanges=${st.stateChanges} programSwitches=${st.programSwitches} textureBinds=${st.textureBinds} uniformUploads=${st.uniformUploads} materialCacheHits=${st.materialCacheHits} materialCacheMisses=${st.materialCacheMisses}`);
  const top = [...gl.__counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([k, v]) => `${k}:${Math.round(v / frames)}`).join(' ');
  console.log(top);
}

const S = 8, data = new Uint8Array(S * S * 4).fill(200);
const tex = new Texture({ data, width: S, height: S }, { name: 'bench-tex' });
const geo = Geometry.box(0.5, 0.5, 0.5); geo.computeTangents();
const pbrMat = () => new Material({
  color: '#c0c8d0', pbr: true, metallic: 0.8, roughness: 0.4,
  map: tex, normalMap: tex, roughnessMap: tex, metallicMap: tex, aoMap: tex, emissiveMap: tex
});
const place = (scene, mat, i) => {
  const m = new Mesh(geo, mat);
  m.setPosition((i % 32) - 16, Math.floor(i / 32) - 16, 0);
  m.castShadow = true; m.receiveShadow = true;
  scene.add(m);
};

scenario('1000 meshes, same PBR material + all maps, shadow', scene => {
  const mat = pbrMat();
  for (let i = 0; i < 1000; i++) place(scene, mat, i);
});
scenario('1000 meshes, alternating 2 PBR materials, shadow', scene => {
  const a = pbrMat(), b = pbrMat(); b.color = [0.8, 0.4, 0.3];
  for (let i = 0; i < 1000; i++) place(scene, i % 2 ? a : b, i);
});
scenario('1000 meshes, plain Blinn-Phong, shadow', scene => {
  const mat = new Material({ color: '#c0c8d0' });
  for (let i = 0; i < 1000; i++) place(scene, mat, i);
});
scenario('1000 meshes, unique PBR material each (cache miss path)', scene => {
  for (let i = 0; i < 1000; i++) place(scene, pbrMat(), i);
});
