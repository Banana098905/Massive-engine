/* GGX事前フィルタIBL + BRDF LUT + 材質マップ/クリアコート（2026-12-29） */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EnvironmentMap, prefilterEnvironmentGGX, computeBrdfLut, decodeRGBE, hammersley, importanceSampleGGX } from '../../src/ibl.js';
import { Material } from '../../src/material.js';
import { Texture } from '../../src/texture.js';
import { fragmentSource } from '../../src/shaders.js';

function constEnv(w, h, rgb) { const d = new Float32Array(w*h*3); for (let i=0;i<w*h;i++){d[i*3]=rgb[0];d[i*3+1]=rgb[1];d[i*3+2]=rgb[2];} return {width:w,height:h,data:d}; }
const px = (lv,x,y) => decodeRGBE(lv.data[(y*lv.width+x)*4], lv.data[(y*lv.width+x)*4+1], lv.data[(y*lv.width+x)*4+2], lv.data[(y*lv.width+x)*4+3]);

test('GGX事前フィルタ: 一定環境はどの粗さでも同じ色（エネルギー保存の基準）', () => {
  const e = constEnv(64, 32, [0.8, 0.6, 0.4]);
  const levels = prefilterEnvironmentGGX(e.data, 64, 32, { levels: 6, samples: 128 });
  assert.equal(levels.length, 6);
  for (const lv of levels) for (const [x,y] of [[0,0],[lv.width>>1, lv.height>>1],[lv.width-1, lv.height-1]]) {
    const c = px(lv,x,y);
    assert.ok(Math.abs(c[0]-0.8) < 0.03 && Math.abs(c[1]-0.6) < 0.03 && Math.abs(c[2]-0.4) < 0.03, `level ${lv.width} ${c}`);
  }
});

test('GGX事前フィルタ: 明るい点は粗さが増すほど広がって薄まる', () => {
  const w=128,h=64,data=new Float32Array(w*h*3);
  for (let i=0;i<w*h;i++){data[i*3]=data[i*3+1]=data[i*3+2]=0.05;}
  // +X方向（u=0.5付近、赤道）に強い光
  const cx=w>>1, cy=h>>1; const o=(cy*w+cx)*3; data[o]=data[o+1]=data[o+2]=200;
  const levels = prefilterEnvironmentGGX(data,w,h,{levels:7,samples:256});
  const peak = levels.map(lv => Math.max(...Array.from({length:lv.width*lv.height},(_,i)=>px(lv,i%lv.width,(i/lv.width)|0)[0])));
  assert.ok(peak[0] > 100, 'level0 peak '+peak[0]);
  assert.ok(peak[3] < peak[1], `rough spreads: ${peak}`);
  assert.ok(peak[6] < peak[3], `rough spreads2: ${peak}`);
  assert.ok(peak[6] > 0.05, 'energy remains '+peak[6]);
});

test('BRDF LUT: A+B は 0..1、粗さと角度で単調性が妥当', () => {
  const { size, data } = computeBrdfLut(64, 256);
  const at=(nov,rough)=>{const x=Math.min(size-1,(nov*size)|0),y=Math.min(size-1,(rough*size)|0),o=(y*size+x)*2;return [data[o],data[o+1]];};
  for (let i=0;i<data.length;i+=2) assert.ok(data[i] >= -0.01 && data[i+1] >= -0.01 && data[i]+data[i+1] <= 1.05, `AB ${data[i]},${data[i+1]}`);
  const smooth = at(1, 0.05), rough = at(1, 0.9), grazing = at(0.05, 0.5);
  assert.ok(smooth[0] > 0.8, 'smooth frontal A~1: '+smooth);
  assert.ok(rough[0] < smooth[0], 'rough loses energy: '+rough+' vs '+smooth);
  assert.ok(grazing[1] > at(1,0.5)[1], 'grazing B larger: '+grazing);
});

test('EnvironmentMap prefilter: ミップチェーンとBRDF LUTを持ち、既定は従来互換', () => {
  const plain = new EnvironmentMap(constEnv(64,32,[1,1,1]));
  assert.equal(plain.prefiltered, false); assert.equal(plain.brdfLut, null); assert.equal(plain.texture.mipLevels, null);
  const env = new EnvironmentMap(constEnv(64,32,[1,1,1]), { prefilter: true, prefilterSamples: 64 });
  assert.equal(env.prefiltered, true); assert.ok(env.brdfLut); assert.ok(env.texture.mipLevels.length >= 2);
  assert.equal(env.texture.mipLevels[0].width, 64);
  assert.ok(env.prefilterMs >= 0);
});

test('Texture.setMipLevels: 検証とbyteSize', () => {
  const t = new Texture({data:new Uint8Array(4*4*4),width:4,height:4});
  t.setMipLevels([{data:new Uint8Array(4*4*4),width:4,height:4},{data:new Uint8Array(2*2*4),width:2,height:2},{data:new Uint8Array(4),width:1,height:1}]);
  assert.equal(t.byteSize, 64+16+4);
  assert.throws(()=>t.setMipLevels([{data:new Uint8Array(4),width:1,height:1}]), RangeError);
  assert.throws(()=>t.setMipLevels([{data:new Uint8Array(4),width:1,height:1},{data:new Uint8Array(16),width:2,height:2}]), RangeError);
});

test('Material: 材質マップ・envMapIntensity・clearcoat・濡れ', () => {
  const m = new Material({ pbr:true, roughness:0.8, clearcoat:0.9, clearcoatRoughness:0.1, envMapIntensity:2 });
  assert.equal(m.clearcoat, 0.9); assert.equal(m.envMapIntensity, 2);
  const c = m.clone(); assert.equal(c.clearcoat, 0.9); assert.equal(c.envMapIntensity, 2);
  const dry = m.color.slice(); m.applyWetness(1);
  assert.ok(m.color[0] < dry[0] && m.roughness < 0.8 && m.envMapIntensity > 2);
  m.applyWetness(0); assert.ok(Math.abs(m.roughness-0.8) < 1e-9);
  const d = new Material({}); assert.equal(d.clearcoat, 0); assert.equal(d.roughnessMap, null);
});

test('シェーダ: PBRMAPS/BRDFLUT 組み合わせが生成でき重複宣言なし', () => {
  for (const f of [{PBR:true,IBL:true,BRDFLUT:true,PBRMAPS:true},{PBR:true},{PBR:true,IBL:true},{PBR:true,PBRMAPS:true,SURFACE:true,SHADOW_RECV:true,CSM:true,SPOT:true,LSHADOW:true,FOG:true}]) {
    const src = fragmentSource(f);
    assert.equal((src.match(/uniform sampler2D u_envMap/g)||[]).length, f.IBL?1:0);
    assert.equal((src.match(/void main\(\)/g)||[]).length, 1);
    let depth=0; for (const ch of src) { if(ch==='{')depth++; if(ch==='}')depth--; assert.ok(depth>=0); } assert.equal(depth,0);
    if (f.BRDFLUT) assert.ok(src.includes('texture(u_brdfLut'));
    if (f.PBRMAPS) assert.ok(src.includes('u_roughnessMap'));
  }
});

test('Hammersley/GGXサンプルは単位範囲内', () => {
  for (let i=0;i<64;i++){const xi=hammersley(i,64);assert.ok(xi[0]>=0&&xi[0]<1&&xi[1]>=0&&xi[1]<1);
    const hv=importanceSampleGGX(xi,0.5);assert.ok(Math.abs(Math.hypot(...hv)-1)<1e-6);}
});
