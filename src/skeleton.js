import { Group } from './node.js';
import { mat4, quat } from './math.js';
import { CCDSolver, TwoBoneIK } from './ik.js';
import { MassiveEngineError } from './util.js';

/** Bone node in a hierarchical skeleton. */
export class Bone extends Group { constructor(name='bone'){super(name);this.type='Bone';this.index=-1;} }

/** Hierarchical pose container. Bone transforms update normally through the scene graph. */
export class Skeleton {
  constructor(root){if(!(root instanceof Bone))throw new TypeError('Skeleton root must be a Bone');this.root=root;this.bones=[];this.byName=new Map();this._skinBindings=new Set();this.updateHierarchy();}
  updateHierarchy(){this.bones.length=0;this.byName.clear();const walk=b=>{b.index=this.bones.length;this.bones.push(b);if(b.name)this.byName.set(b.name,b);for(const c of b.children)if(c instanceof Bone)walk(c);};walk(this.root);return this;}
  getBone(name){return this.byName.get(name)||null;}
  setPose(name,{position,rotation,scale}={}){const b=this.getBone(name);if(!b)return false;if(position)b.setPosition(...position);if(rotation)b.setQuaternion(...rotation);if(scale)b.setScale(...scale);return true;}
  /** Bind four-weight vertex influences and perform CPU skinning into a private geometry buffer. */
  bindMesh(mesh,{indices,weights}={}){if(!mesh?.geometry||!indices||!weights)throw new TypeError('bindMesh requires a Mesh and four indices/weights per vertex');const count=mesh.geometry.vertexCount;if(indices.length!==count*4||weights.length!==count*4)throw new RangeError('Skin index/weight arrays must contain four entries per vertex');for(let i=0;i<indices.length;i++)if(!Number.isInteger(indices[i])||indices[i]<0||indices[i]>=this.bones.length||!Number.isFinite(weights[i])||weights[i]<0)throw new RangeError('Skin influence references an invalid bone or weight');const ids=Uint32Array.from(indices),ws=Float32Array.from(weights),original=mesh.geometry,geometry=new original.constructor({name:original.name+'-skinned',mode:original.mode,positions:original.positions.slice(),normals:original.normals?.slice(),uvs:original.uvs?.slice(),colors:original.colors?.slice(),morph:original.morph?.slice(),indices:original.indices?.slice()});const meshInv=mat4.create(),boneInv=[];mesh.updateWorldMatrix();if(!mat4.invert(meshInv,mesh.worldMatrix)){geometry.dispose();throw new RangeError('Cannot skin under a singular mesh transform');}for(const bone of this.bones){bone.updateWorldMatrix();const rel=mat4.create();mat4.multiply(rel,meshInv,bone.worldMatrix);const inv=mat4.create();if(!mat4.invert(inv,rel)){geometry.dispose();throw new RangeError('Cannot bind a bone with a singular transform');}boneInv.push(inv);}
    // GPU Skinning の conservative bounds 用: ボーンごとの影響頂点 AABB（バインドポーズ・mesh ローカル）。
    const nb = this.bones.length;
    const boneBounds = new Float32Array(nb * 6), boneInfluence = new Uint8Array(nb);
    for (let i = 0; i < nb; i++) { boneBounds[i * 6] = boneBounds[i * 6 + 1] = boneBounds[i * 6 + 2] = Infinity; boneBounds[i * 6 + 3] = boneBounds[i * 6 + 4] = boneBounds[i * 6 + 5] = -Infinity; }
    const bp = geometry.positions;
    for (let v = 0; v < bp.length / 3; v++) for (let k = 0; k < 4; k++) {
      const j = ids[v * 4 + k], w = ws[v * 4 + k];
      if (!(w > 0) || j < 0 || j >= nb) continue;
      boneInfluence[j] = 1;
      const o = v * 3, b = j * 6;
      for (let c = 0; c < 3; c++) { const val = bp[o + c]; if (val < boneBounds[b + c]) boneBounds[b + c] = val; if (val > boneBounds[b + 3 + c]) boneBounds[b + 3 + c] = val; }
    }
    const binding={mesh,geometry,indices:ids,weights:ws,basePositions:geometry.positions.slice(),baseNormals:geometry.normals?.slice()||null,boneInv,boneBounds,boneInfluence,disposed:false,gpuSkinning:null};mesh.geometry=geometry;mesh.markDirty();this._skinBindings.add(binding);const dispose=()=>{if(binding.disposed)return;binding.disposed=true;this._skinBindings.delete(binding);if(mesh.geometry===geometry)mesh.geometry=original;geometry.dispose();mesh.markDirty();};return {dispose,binding};}
  /**
   * ボーン名のチェーンで IK を解く。solver: 'ccd'（汎用）| 'two-bone'（3 関節・poleTarget 対応）。
   * 解いた後、既定で CPU スキニングを更新する。
   */
  solveIK({ chain, target, poleTarget = null, solver = 'ccd', iterations = 10, tolerance = 0.01, maxAngle = Math.PI, weight = 1, limits = null, updateSkins = true } = {}) {
    if (!Array.isArray(chain) || chain.length < 2) throw new TypeError('Skeleton.solveIK: chain はボーン名（または Bone）2 個以上の配列が必要です。');
    const bones = chain.map(n => typeof n === 'string' ? this.getBone(n) : n);
    if (bones.some(b => !b)) throw new RangeError('Skeleton.solveIK: 未知のボーン: ' + chain.join(','));
    let s;
    if (solver === 'two-bone') { if (bones.length !== 3) throw new RangeError("Skeleton.solveIK: 'two-bone' は 3 ボーンが必要です。"); s = new TwoBoneIK({ root: bones[0], mid: bones[1], end: bones[2], target, poleTarget, weight, limits }); }
    else if (solver === 'ccd') s = new CCDSolver({ chain: bones, target, iterations, tolerance, maxAngle, weight, limits });
    else throw new RangeError("Skeleton.solveIK: solver は 'ccd' | 'two-bone' のいずれか。");
    const r = s.solve(); if (updateSkins) this.updateSkins(); return r;
  }
  /**
   * mesh ローカル空間の Joint Matrix を計算する（CPU スキニングと GPU スキニングで共通）。
   * skin = inverse(meshWorld) * boneWorld * inverseBind。
   * out を渡すと再利用する（ボーン数分の Float32Array が必要）。
   */
  computeJointMatrices(binding, out = null) {
    if (!binding || binding.disposed) throw new MassiveEngineError('Skeleton binding は破棄済みです。', 'E_DISPOSED');
    const mesh = binding.mesh;
    mesh.updateWorldMatrix();
    const invMesh = mat4.create();
    if (!mat4.invert(invMesh, mesh.worldMatrix)) throw new RangeError('Cannot skin under a singular mesh transform');
    const n = this.bones.length;
    const matrices = out && out.length >= n * 16 ? out : new Float32Array(n * 16);
    for (let i = 0; i < n; i++) {
      const bone = this.bones[i];
      bone.updateWorldMatrix();
      const rel = mat4.create(), skin = mat4.create();
      mat4.multiply(rel, invMesh, bone.worldMatrix);
      mat4.multiply(skin, rel, binding.boneInv[i]);
      matrices.set(skin, i * 16);
    }
    return { matrices, jointCount: n };
  }
  /**
   * GPU Skinning 用の保守的な mesh ローカル境界。ボーンごとの影響 AABB を Joint Matrix で変換して合成する。
   * 頂点の readback をせず O(bones) で計算でき、LBS の凸結合を必ず含む（取りこぼさない）。
   * matrices を省略すると現在のポーズから計算する。
   */
  computeSkinnedBounds(binding, matrices = null) {
    if (!binding || binding.disposed) throw new MassiveEngineError('Skeleton binding は破棄済みです。', 'E_DISPOSED');
    const m = matrices || this.computeJointMatrices(binding).matrices;
    const bb = binding.boneBounds, inf = binding.boneInfluence;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.bones.length; i++) {
      if (!inf[i]) continue;
      const o = i * 16, bx = bb[i * 6], by = bb[i * 6 + 1], bz = bb[i * 6 + 2], ex = bb[i * 6 + 3], ey = bb[i * 6 + 4], ez = bb[i * 6 + 5];
      for (let k = 0; k < 8; k++) {
        const x = k & 1 ? ex : bx, y = k & 2 ? ey : by, z = k & 4 ? ez : bz;
        const wx = m[o] * x + m[o + 4] * y + m[o + 8] * z + m[o + 12];
        const wy = m[o + 1] * x + m[o + 5] * y + m[o + 9] * z + m[o + 13];
        const wz = m[o + 2] * x + m[o + 6] * y + m[o + 10] * z + m[o + 14];
        if (wx < min[0]) min[0] = wx; if (wx > max[0]) max[0] = wx;
        if (wy < min[1]) min[1] = wy; if (wy > max[1]) max[1] = wy;
        if (wz < min[2]) min[2] = wz; if (wz > max[2]) max[2] = wz;
      }
    }
    if (!(max[0] >= min[0])) return null;
    const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    return { min, max, center, radius: Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2 };
  }
  updateSkins() {
    for (const b of this._skinBindings) {
      if (b.disposed || b.mesh.geometry !== b.geometry) continue;
      if (b.gpuSkinning) continue; // GPU が頂点を変形する（CPU は触らない）
      const mesh = b.mesh;
      let matrices;
      try { matrices = this.computeJointMatrices(b).matrices; } catch (_) { continue; }
      const p = b.geometry.positions, n = b.geometry.normals, base = b.basePositions, bn = b.baseNormals;
      for (let v = 0; v < p.length / 3; v++) {
        let sum = 0, px = 0, py = 0, pz = 0, nx = 0, ny = 0, nz = 0;
        for (let k = 0; k < 4; k++) {
          const j = v * 4 + k, w = b.weights[j];
          if (w <= 0) continue;
          const m = matrices.subarray(b.indices[j] * 16, b.indices[j] * 16 + 16), o = v * 3, x = base[o], y = base[o + 1], z = base[o + 2];
          sum += w;
          px += (m[0] * x + m[4] * y + m[8] * z + m[12]) * w; py += (m[1] * x + m[5] * y + m[9] * z + m[13]) * w; pz += (m[2] * x + m[6] * y + m[10] * z + m[14]) * w;
          if (bn) { const ax = bn[o], ay = bn[o + 1], az = bn[o + 2]; nx += (m[0] * ax + m[4] * ay + m[8] * az) * w; ny += (m[1] * ax + m[5] * ay + m[9] * az) * w; nz += (m[2] * ax + m[6] * ay + m[10] * az) * w; }
        }
        const o = v * 3;
        if (sum <= 1e-8) {
          p[o] = base[o]; p[o + 1] = base[o + 1]; p[o + 2] = base[o + 2];
          if (n && bn) { n[o] = bn[o]; n[o + 1] = bn[o + 1]; n[o + 2] = bn[o + 2]; }
        } else {
          p[o] = px / sum; p[o + 1] = py / sum; p[o + 2] = pz / sum;
          if (n && bn) { const l = Math.hypot(nx, ny, nz) || 1; n[o] = nx / l; n[o + 1] = ny / l; n[o + 2] = nz / l; }
        }
      }
      b.geometry.needsUpdate(); mesh.markDirty();
    }
    return this;
  }
  serialize(){return {version:1,bones:this.bones.map(b=>({name:b.name,parent:b.parent instanceof Bone?b.parent.name:null,position:Array.from(b.position),rotation:Array.from(b.quaternion),scale:Array.from(b.scale)}))};}
  static restore(data){if(!data||data.version!==1||!Array.isArray(data.bones))throw new TypeError('Invalid skeleton data');const map=new Map();for(const d of data.bones){const b=new Bone(d.name);b.position.set(d.position);b.quaternion.set(d.rotation);b.scale.set(d.scale);map.set(d.name,b);}for(const d of data.bones)if(d.parent&&map.has(d.parent))map.get(d.parent).add(map.get(d.name));return new Skeleton(map.get(data.bones[0]?.name));}
}

/** Node-hierarchy skeletal clip player. Tracks: {bone, position?, rotation?, scale?} with [{time,value}] keys. */
export class SkeletalAnimator {
  constructor(skeleton){if(!(skeleton instanceof Skeleton))throw new TypeError('SkeletalAnimator requires Skeleton');this.skeleton=skeleton;this.clips=new Map();this.current=null;this.time=0;this.speed=1;this.loop=true;this.playing=false;this.onEvent=null;this._fadeFrom=null;this._fadeDuration=0;this._fadeElapsed=0;}
  addClip(name,clip){if(!clip||!(clip.duration>0)||!Number.isFinite(clip.duration)||!Array.isArray(clip.tracks))throw new TypeError('Clip requires positive finite duration and tracks');for(const e of clip.events||[])if(!Number.isFinite(e.time)||e.time<0||e.time>clip.duration)throw new RangeError('Animation event time is outside its clip');this.clips.set(name,clip);return this;}
  play(name,{restart=true,loop=true,speed=1,fade=0}={}){const c=this.clips.get(name);if(!c)throw new RangeError('Unknown animation clip '+name);if(!Number.isFinite(speed)||speed<0||!Number.isFinite(fade)||fade<0)throw new RangeError('speed and fade must be finite and non-negative');if(fade>0){this._fadeFrom=new Map(this.skeleton.bones.map(b=>[b.name,{position:Array.from(b.position),rotation:Array.from(b.quaternion),scale:Array.from(b.scale)}]));this._fadeDuration=fade;this._fadeElapsed=0;}else{this._fadeFrom=null;this._fadeDuration=0;}this.current=c;this.name=name;this.loop=loop;this.speed=speed;if(restart){this.time=0;this._emitEventsAt(0);}this.playing=true;return this;}
  stop(){this.playing=false;this._fadeFrom=null;return this;}
  update(dt){if(!Number.isFinite(dt)||dt<0)throw new RangeError('SkeletalAnimator.update dt must be non-negative');if(this.playing&&this.current){this._advanceEvents(dt*this.speed);const d=this.current.duration;this._fadeElapsed+=dt;const blend=this._fadeFrom?Math.min(1,this._fadeElapsed/this._fadeDuration):1;for(const t of this.current.tracks){const bone=this.skeleton.getBone(t.bone);if(!bone)continue;const from=this._fadeFrom?.get(t.bone);for(const prop of ['position','rotation','scale'])if(t[prop]){const v=sampleKeys(t[prop],this.time,prop==='rotation');let result=v;if(from&&blend<1){if(prop==='rotation'){result=[0,0,0,1];quat.slerp(result,from.rotation,v,blend);}else result=v.map((x,i)=>from[prop][i]+(x-from[prop][i])*blend);}if(prop==='position')bone.setPosition(...result);else if(prop==='scale')bone.setScale(...result);else bone.setQuaternion(...result);}}if(blend>=1)this._fadeFrom=null;}this.skeleton.updateSkins();return this;}
  _advanceEvents(delta){const d=this.current.duration,events=this.current.events||[];if(!delta)return;if(!this.loop){const end=Math.min(d,this.time+delta);this._emitEventsBetween(this.time,end,events);this.time=end;if(end>=d)this.playing=false;return;}let left=delta,pos=this.time,guard=0;while(left>1e-10&&guard++<1000){const step=Math.min(left,d-pos),end=pos+step;this._emitEventsBetween(pos,end,events);left-=step;pos=end;if(pos>=d-1e-10){pos=0;this._emitEventsAt(0,events);}}this.time=pos;}
  _emitEventsBetween(from,to,events=this.current?.events||[]){if(!this.onEvent)return;for(const e of events)if(e.time>from&&e.time<=to)this.onEvent({name:e.name??e.event,payload:e.payload,clip:this.name,time:e.time});}
  _emitEventsAt(time,events=this.current?.events||[]){if(!this.onEvent)return;for(const e of events)if(e.time===time)this.onEvent({name:e.name??e.event,payload:e.payload,clip:this.name,time:e.time});}
}
function sampleKeys(keys,time,isQuat){if(!keys.length)return isQuat?[0,0,0,1]:[0,0,0];let a=keys[0],b=keys[keys.length-1];for(let i=1;i<keys.length;i++)if(keys[i].time>=time){a=keys[i-1];b=keys[i];break;}if(b.step)return a.value.slice();const t=b.time===a.time?0:Math.max(0,Math.min(1,(time-a.time)/(b.time-a.time)));if(isQuat){const q=[0,0,0,1];quat.slerp(q,a.value,b.value,t);return q;}return a.value.map((v,i)=>v+(b.value[i]-v)*t);}
