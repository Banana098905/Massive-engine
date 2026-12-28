import { uid, MassiveEngineError } from './util.js';
import { mat4 } from './math.js';

/**
 * ジオメトリ（頂点バッファ + インデックス）。CPU側にデータを保持するため、
 * WebGLコンテキスト消失後も再アップロードできる。
 * mode: 'triangles' | 'lines'
 */
export class Geometry {
  constructor(data = {}) {
    this.id = uid();
    this.name = data.name || '';
    this.mode = data.mode === 'lines' ? 'lines' : 'triangles';
    this.positions = toF32(data.positions, 'positions');
    if (!this.positions || this.positions.length < 3 || this.positions.length % 3) throw new TypeError('Geometry: positions は 3 の倍数長の配列が必要です。');
    const vc = this.positions.length / 3;
    this.uvs = data.uvs ? toF32(data.uvs, 'uvs') : null;
    this.colors = data.colors ? toF32(data.colors, 'colors') : null;
    this.normals = data.normals ? toF32(data.normals, 'normals') : null;
    this.morph = data.morph ? toF32(data.morph, 'morph') : null; // 1.5: ジオモーフィング用（頂点ごとの「粗い LOD での高さ - 現在の高さ」）
    this.tangents = data.tangents ? toF32(data.tangents, 'tangents') : null; // P3: 法線マップ用 vec4（xyz=接線、w=従法線の向き）
    if (this.morph && this.morph.length !== vc) throw new RangeError('Geometry: morph の長さが頂点数と一致しません。');
    if (this.tangents && this.tangents.length !== vc * 4) throw new RangeError('Geometry: tangents の長さが頂点数×4と一致しません。');
    if (this.uvs && this.uvs.length !== vc * 2) throw new RangeError('Geometry: uvs の長さが頂点数×2と一致しません。');
    if (this.colors && this.colors.length !== vc * 3) throw new RangeError('Geometry: colors の長さが頂点数×3と一致しません。');
    if (this.normals && this.normals.length !== vc * 3) throw new RangeError('Geometry: normals の長さが頂点数×3と一致しません。');
    if (data.indices) {
      const ind = data.indices;
      this.indices = (ind instanceof Uint16Array || ind instanceof Uint32Array) ? ind : (vc > 65535 ? Uint32Array.from(ind) : Uint16Array.from(ind));
      const per = this.mode === 'lines' ? 2 : 3;
      if (this.indices.length % per) throw new RangeError('Geometry: indices の長さが ' + per + ' の倍数ではありません。');
      for (let i = 0; i < this.indices.length; i++) if (this.indices[i] >= vc) throw new RangeError('Geometry: indices[' + i + '] が頂点数 ' + vc + ' を超えています。');
    } else {
      this.indices = null;
      if (vc % (this.mode === 'lines' ? 2 : 3)) throw new RangeError('Geometry: 非インデックス描画では頂点数が ' + (this.mode === 'lines' ? 2 : 3) + ' の倍数である必要があります。');
    }
    if (!this.normals && this.mode === 'triangles') this.computeNormals();
    this.params = data.params || null; // プリミティブ生成パラメータ（シーンJSONで使用）
    this.version = 1;
    this._gpu = new Map();
    this.bounds = { min: [0, 0, 0], max: [0, 0, 0], center: [0, 0, 0], radius: 0 };
    this.computeBounds();
  }
  get vertexCount() { return this.positions.length / 3; }
  get indexCount() { return this.indices ? this.indices.length : this.positions.length / 3; }
  get triangleCount() { return this.mode === 'triangles' ? Math.floor(this.indexCount / 3) : 0; }
  computeBounds() {
    const p = this.positions; let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    const b = this.bounds; b.min = [x0, y0, z0]; b.max = [x1, y1, z1];
    b.center = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
    let r2 = 0;
    for (let i = 0; i < p.length; i += 3) { const dx = p[i] - b.center[0], dy = p[i + 1] - b.center[1], dz = p[i + 2] - b.center[2]; const d = dx * dx + dy * dy + dz * dz; if (d > r2) r2 = d; }
    b.radius = Math.sqrt(r2);
    return b;
  }
  /** 頂点を共有するメッシュ向けの面積加重スムース法線 */
  computeNormals() {
    const p = this.positions, n = new Float32Array(p.length), ind = this.indices;
    const tri = ind ? ind.length / 3 : p.length / 9;
    for (let t = 0; t < tri; t++) {
      const a = (ind ? ind[t * 3] : t * 3) * 3, b = (ind ? ind[t * 3 + 1] : t * 3 + 1) * 3, c = (ind ? ind[t * 3 + 2] : t * 3 + 2) * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const k of [a, b, c]) { n[k] += nx; n[k + 1] += ny; n[k + 2] += nz; }
    }
    for (let i = 0; i < n.length; i += 3) { const l = Math.hypot(n[i], n[i + 1], n[i + 2]); if (l > 0) { n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; } else { n[i + 1] = 1; } }
    this.normals = n;
    return n;
  }
  /** 頂点データを書き換えた後に呼ぶ。次回描画時にGPUへ再アップロードされる。 */
  needsUpdate({ bounds = true } = {}) { this.version++; if (bounds) this.computeBounds(); return this; }
  /**
   * P3: UV・法線から接線（vec4: xyz=接線、w=従法線の向き ±1）を計算して this.tangents に設定する。
   * 退化三角形（UV 面積がほぼ 0）は寄与しない。接線が法線と平行になった頂点は任意の直交ベクトルで補う。
   * UV が無い・lines モードの場合は TypeError。
   */
  computeTangents() {
    if (this.mode !== 'triangles') throw new TypeError('Geometry.computeTangents: triangles モードのみ対応します。');
    if (!this.uvs) throw new TypeError('Geometry.computeTangents: UV が必要です。');
    const p = this.positions, u = this.uvs, vc = this.vertexCount;
    const n = this.normals || this.computeNormals();
    const tan = new Float32Array(vc * 3), bit = new Float32Array(vc * 3);
    const ind = this.indices, tri = ind ? ind.length / 3 : vc / 3;
    for (let t = 0; t < tri; t++) {
      const a = ind ? ind[t * 3] : t * 3, b = ind ? ind[t * 3 + 1] : t * 3 + 1, c = ind ? ind[t * 3 + 2] : t * 3 + 2;
      const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2], bx = p[b * 3], by = p[b * 3 + 1], bz = p[b * 3 + 2], cx = p[c * 3], cy = p[c * 3 + 1], cz = p[c * 3 + 2];
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az, e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const du1 = u[b * 2] - u[a * 2], dv1 = u[b * 2 + 1] - u[a * 2 + 1], du2 = u[c * 2] - u[a * 2], dv2 = u[c * 2 + 1] - u[a * 2 + 1];
      const den = du1 * dv2 - du2 * dv1;
      if (!Number.isFinite(den) || Math.abs(den) < 1e-12) continue; // 退化: UV 面積ゼロ
      const r = 1 / den;
      const sx = (e1x * dv2 - e2x * dv1) * r, sy = (e1y * dv2 - e2y * dv1) * r, sz = (e1z * dv2 - e2z * dv1) * r;
      const tx = (e2x * du1 - e1x * du2) * r, ty = (e2y * du1 - e1y * du2) * r, tz = (e2z * du1 - e1z * du2) * r;
      for (const k of [a, b, c]) { tan[k * 3] += sx; tan[k * 3 + 1] += sy; tan[k * 3 + 2] += sz; bit[k * 3] += tx; bit[k * 3 + 1] += ty; bit[k * 3 + 2] += tz; }
    }
    const out = new Float32Array(vc * 4);
    for (let i = 0; i < vc; i++) {
      const nx = n[i * 3], ny = n[i * 3 + 1], nz = n[i * 3 + 2];
      let tx = tan[i * 3], ty = tan[i * 3 + 1], tz = tan[i * 3 + 2];
      const d = tx * nx + ty * ny + tz * nz; tx -= nx * d; ty -= ny * d; tz -= nz * d;
      let l = Math.hypot(tx, ty, tz);
      if (!(l > 1e-8)) { // 退化 or 法線と平行: 法線に直交する任意のベクトル
        if (Math.abs(nx) < 0.9) { tx = -nz; ty = 0; tz = nx; } else { tx = 0; ty = -nz; tz = ny; }
        l = Math.hypot(tx, ty, tz) || 1;
      }
      tx /= l; ty /= l; tz /= l;
      const bx = bit[i * 3], by = bit[i * 3 + 1], bz = bit[i * 3 + 2];
      const h = ((ny * tz - nz * ty) * bx + (nz * tx - nx * tz) * by + (nx * ty - ny * tx) * bz) < 0 ? -1 : 1;
      out[i * 4] = tx; out[i * 4 + 1] = ty; out[i * 4 + 2] = tz; out[i * 4 + 3] = h;
    }
    this.tangents = out;
    return this.needsUpdate();
  }
  /** 4x4 行列を頂点へ適用（位置は m、法線は逆転置 3x3 で変換し正規化）。 */
  applyMatrix(m) {
    if (!m || m.length !== 16) throw new TypeError('Geometry.applyMatrix: 4x4 行列が必要です。');
    const p = this.positions, n = this.normals, nm = new Float64Array(9);
    mat4.normalMatrix(nm, m);
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      p[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
      p[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      p[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
    if (n) for (let i = 0; i < n.length; i += 3) {
      const x = n[i], y = n[i + 1], z = n[i + 2];
      const a = nm[0] * x + nm[3] * y + nm[6] * z, b = nm[1] * x + nm[4] * y + nm[7] * z, c = nm[2] * x + nm[5] * y + nm[8] * z, l = Math.hypot(a, b, c) || 1;
      n[i] = a / l; n[i + 1] = b / l; n[i + 2] = c / l;
    }
    const ta = this.tangents;
    if (ta) for (let i = 0; i < ta.length; i += 4) {
      const x = ta[i], y = ta[i + 1], z = ta[i + 2];
      const a = nm[0] * x + nm[3] * y + nm[6] * z, b = nm[1] * x + nm[4] * y + nm[7] * z, c = nm[2] * x + nm[5] * y + nm[8] * z, l = Math.hypot(a, b, c) || 1;
      ta[i] = a / l; ta[i + 1] = b / l; ta[i + 2] = c / l;
    }
    return this.needsUpdate();
  }
  /**
   * 完全一致（既定は小数 6 桁で丸め）する頂点を統合した新しい Geometry を返す。
   * 位置・法線・UV・色・モーフをキーに含めるため、見た目は変わらない。元は変更しない。
   */
  weldVertices({ precision = 6 } = {}) {
    const p = this.positions, n = this.normals, u = this.uvs, c = this.colors, mo = this.morph, ta = this.tangents, sz = Math.pow(10, precision);
    const map = new Map(), remap = new Uint32Array(this.vertexCount);
    const P = [], N = [], U = [], C = [], MO = [], TA = [];
    const rnd = v => Math.round(v * sz) | 0;
    for (let i = 0; i < this.vertexCount; i++) {
      const key = [rnd(p[i * 3]), rnd(p[i * 3 + 1]), rnd(p[i * 3 + 2])];
      if (n) key.push(rnd(n[i * 3]), rnd(n[i * 3 + 1]), rnd(n[i * 3 + 2]));
      if (u) key.push(rnd(u[i * 2]), rnd(u[i * 2 + 1]));
      if (c) key.push(rnd(c[i * 3]), rnd(c[i * 3 + 1]), rnd(c[i * 3 + 2]));
      if (mo) key.push(rnd(mo[i]));
      if (ta) key.push(rnd(ta[i * 4]), rnd(ta[i * 4 + 1]), rnd(ta[i * 4 + 2]), rnd(ta[i * 4 + 3]));
      const k = key.join(',');
      let id = map.get(k);
      if (id === undefined) {
        id = P.length / 3; map.set(k, id);
        P.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
        if (n) N.push(n[i * 3], n[i * 3 + 1], n[i * 3 + 2]);
        if (u) U.push(u[i * 2], u[i * 2 + 1]);
        if (c) C.push(c[i * 3], c[i * 3 + 1], c[i * 3 + 2]);
        if (mo) MO.push(mo[i]);
        if (ta) TA.push(ta[i * 4], ta[i * 4 + 1], ta[i * 4 + 2], ta[i * 4 + 3]);
      }
      remap[i] = id;
    }
    let indices;
    if (this.indices) { indices = new Uint32Array(this.indices.length); for (let i = 0; i < indices.length; i++) indices[i] = remap[this.indices[i]]; }
    else indices = Uint32Array.from(remap);
    return new Geometry({ name: this.name ? this.name + '-welded' : '', mode: this.mode, positions: P, normals: n ? N : null, uvs: u ? U : null, colors: c ? C : null, morph: mo ? MO : null, tangents: ta ? TA : null, indices });
  }
  /** インデックスを展開した非インデックス Geometry（属性は三角形/線ごとに複製）。 */
  toNonIndexed() {
    if (!this.indices) return this;
    const cnt = this.indices.length, ind = this.indices;
    const mapAttr = (arr, per) => { if (!arr) return null; const o = new arr.constructor(cnt * per); for (let i = 0; i < cnt; i++) for (let k = 0; k < per; k++) o[i * per + k] = arr[ind[i] * per + k]; return o; };
    return new Geometry({ name: this.name ? this.name + '-nonindexed' : '', mode: this.mode, positions: mapAttr(this.positions, 3), normals: mapAttr(this.normals, 3), uvs: mapAttr(this.uvs, 2), colors: mapAttr(this.colors, 3), morph: mapAttr(this.morph, 1), tangents: mapAttr(this.tangents, 4) });
  }
  /** 面の表裏を反転する（インデックス順を逆にし、既定では法線も反転）。 */
  flipWinding({ normals = true } = {}) {
    if (!this.indices) this.indices = Uint32Array.from({ length: this.vertexCount }, (_, i) => i);
    const ind = this.indices;
    if (this.mode === 'triangles') for (let i = 0; i + 2 < ind.length; i += 3) { const t = ind[i + 1]; ind[i + 1] = ind[i + 2]; ind[i + 2] = t; }
    if (normals && this.normals) for (let i = 0; i < this.normals.length; i++) this.normals[i] = -this.normals[i];
    return this.needsUpdate();
  }
  /** 使用中のすべてのエンジン上のGPUバッファを解放（再度描画に使えば自動で再作成される）。 */
  dispose() {
    for (const r of Array.from(this._gpu.keys())) r._freeGeometry(this);
    this._gpu.clear();
  }
  get byteSize() {
    return this.positions.byteLength + (this.normals ? this.normals.byteLength : 0) + (this.uvs ? this.uvs.byteLength : 0) + (this.colors ? this.colors.byteLength : 0) + (this.indices ? this.indices.byteLength : 0) + (this.morph ? this.morph.byteLength : 0) + (this.tangents ? this.tangents.byteLength : 0);
  }

  static fromParams(p) {
    switch (p && p.type) {
      case 'box': return Geometry.box(p.width, p.height, p.depth);
      case 'sphere': return Geometry.sphere(p.radius, p.widthSegments, p.heightSegments);
      case 'plane': return Geometry.plane(p.width, p.depth, p.widthSegments, p.depthSegments);
      case 'cylinder': return Geometry.cylinder(p.radiusTop, p.radiusBottom, p.height, p.radialSegments, p.caps);
      case 'grid': return Geometry.grid(p.size, p.divisions);
      case 'torus': return Geometry.torus(p.radius, p.tube, p.radialSegments, p.tubularSegments);
      case 'cone': return Geometry.cone(p.radius, p.height, p.radialSegments, p.caps);
      case 'capsule': return Geometry.capsule(p.radius, p.height, p.capSegments, p.radialSegments);
      case 'circle': return Geometry.circle(p.radius, p.segments);
      case 'ring': return Geometry.ring(p.innerRadius, p.outerRadius, p.segments);
      default: throw new MassiveEngineError('未知のプリミティブ: ' + (p && p.type), 'E_SCENE_FORMAT');
    }
  }

  static box(width = 1, height = 1, depth = 1) {
    const faces = [
      { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] }, { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
      { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] }, { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
      { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] }, { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] }
    ];
    const pos = [], nor = [], uv = [], idx = [], s = [width, height, depth];
    const corners = [[-1, -1, 0, 0], [1, -1, 1, 0], [1, 1, 1, 1], [-1, 1, 0, 1]];
    faces.forEach((f, fi) => {
      for (const [cu, cv, tu, tv] of corners) {
        for (let k = 0; k < 3; k++) pos.push((f.n[k] * 0.5 + f.u[k] * 0.5 * cu + f.v[k] * 0.5 * cv) * s[k]);
        nor.push(f.n[0], f.n[1], f.n[2]); uv.push(tu, tv);
      }
      const o = fi * 4; idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
    });
    return new Geometry({ positions: pos, normals: nor, uvs: uv, indices: idx, name: 'box', params: { type: 'box', width, height, depth } });
  }

  static sphere(radius = 0.5, widthSegments = 24, heightSegments = 16) {
    widthSegments = Math.max(3, Math.floor(widthSegments)); heightSegments = Math.max(2, Math.floor(heightSegments));
    const pos = [], nor = [], uv = [], idx = [], grid = [];
    for (let y = 0; y <= heightSegments; y++) {
      const row = [], v = y / heightSegments, th = v * Math.PI;
      for (let x = 0; x <= widthSegments; x++) {
        const u = x / widthSegments, ph = u * Math.PI * 2;
        const nx = -Math.cos(ph) * Math.sin(th), ny = Math.cos(th), nz = Math.sin(ph) * Math.sin(th);
        pos.push(nx * radius, ny * radius, nz * radius); nor.push(nx, ny, nz); uv.push(u, 1 - v);
        row.push(pos.length / 3 - 1);
      }
      grid.push(row);
    }
    for (let y = 0; y < heightSegments; y++) for (let x = 0; x < widthSegments; x++) {
      const a = grid[y][x + 1], b = grid[y][x], c = grid[y + 1][x], d = grid[y + 1][x + 1];
      if (y !== 0) idx.push(a, b, d);
      if (y !== heightSegments - 1) idx.push(b, c, d);
    }
    return new Geometry({ positions: pos, normals: nor, uvs: uv, indices: idx, name: 'sphere', params: { type: 'sphere', radius, widthSegments, heightSegments } });
  }

  /** XZ 平面上の板（法線 +Y）。 */
  static plane(width = 1, depth = 1, widthSegments = 1, depthSegments = 1) {
    widthSegments = Math.max(1, Math.floor(widthSegments)); depthSegments = Math.max(1, Math.floor(depthSegments));
    const pos = [], nor = [], uv = [], idx = [];
    for (let iz = 0; iz <= depthSegments; iz++) for (let ix = 0; ix <= widthSegments; ix++) {
      pos.push((ix / widthSegments - 0.5) * width, 0, (iz / depthSegments - 0.5) * depth); nor.push(0, 1, 0); uv.push(ix / widthSegments, 1 - iz / depthSegments);
    }
    const w1 = widthSegments + 1;
    for (let iz = 0; iz < depthSegments; iz++) for (let ix = 0; ix < widthSegments; ix++) {
      const i00 = iz * w1 + ix, i10 = i00 + 1, i01 = i00 + w1, i11 = i01 + 1;
      idx.push(i00, i01, i11, i00, i11, i10);
    }
    return new Geometry({ positions: pos, normals: nor, uvs: uv, indices: idx, name: 'plane', params: { type: 'plane', width, depth, widthSegments, depthSegments } });
  }

  static cylinder(radiusTop = 0.5, radiusBottom = 0.5, height = 1, radialSegments = 24, caps = true) {
    radialSegments = Math.max(3, Math.floor(radialSegments));
    const pos = [], nor = [], uv = [], idx = [], h2 = height / 2, slope = height ? (radiusBottom - radiusTop) / height : 0;
    for (let i = 0; i <= radialSegments; i++) {
      const u = i / radialSegments, th = u * Math.PI * 2, sx = Math.sin(th), cz = Math.cos(th);
      const l = Math.hypot(1, slope);
      pos.push(sx * radiusTop, h2, cz * radiusTop); nor.push(sx / l, slope / l, cz / l); uv.push(u, 1);
      pos.push(sx * radiusBottom, -h2, cz * radiusBottom); nor.push(sx / l, slope / l, cz / l); uv.push(u, 0);
    }
    for (let i = 0; i < radialSegments; i++) { const t = i * 2, b = t + 1, t2 = t + 2, b2 = t + 3; idx.push(t, b, t2, b, b2, t2); }
    const cap = (top) => {
      const r = top ? radiusTop : radiusBottom; if (!(r > 0)) return;
      const y = top ? h2 : -h2, ny = top ? 1 : -1, c = pos.length / 3;
      pos.push(0, y, 0); nor.push(0, ny, 0); uv.push(0.5, 0.5);
      for (let i = 0; i <= radialSegments; i++) { const th = i / radialSegments * Math.PI * 2; pos.push(Math.sin(th) * r, y, Math.cos(th) * r); nor.push(0, ny, 0); uv.push(0.5 + Math.sin(th) * 0.5, 0.5 + Math.cos(th) * 0.5); }
      for (let i = 0; i < radialSegments; i++) top ? idx.push(c, c + 1 + i, c + 2 + i) : idx.push(c, c + 2 + i, c + 1 + i);
    };
    if (caps) { cap(true); cap(false); }
    return new Geometry({ positions: pos, normals: nor, uvs: uv, indices: idx, name: 'cylinder', params: { type: 'cylinder', radiusTop, radiusBottom, height, radialSegments, caps } });
  }

  /** XZ 平面のグリッド線 (mode:'lines')。 */
  static grid(size = 10, divisions = 10) {
    divisions = Math.max(1, Math.floor(divisions));
    const pos = [], h = size / 2;
    for (let i = 0; i <= divisions; i++) { const t = -h + (i / divisions) * size; pos.push(t, 0, -h, t, 0, h, -h, 0, t, h, 0, t); }
    return new Geometry({ positions: pos, mode: 'lines', name: 'grid', params: { type: 'grid', size, divisions } });
  }

  /** トーラス（ドーナツ）。radialSegments は管の断面、tubularSegments はリング方向。 */
  static torus(radius = 0.5, tube = 0.2, radialSegments = 16, tubularSegments = 32) {
    if (!(radius > 0 && tube > 0)) throw new RangeError('Geometry.torus: radius/tube は正の数が必要です。');
    radialSegments = Math.max(3, Math.floor(radialSegments)); tubularSegments = Math.max(3, Math.floor(tubularSegments));
    const pos = [], nor = [], uv = [], idx = [];
    for (let j = 0; j <= radialSegments; j++) {
      const v = j / radialSegments * Math.PI * 2;
      for (let i = 0; i <= tubularSegments; i++) {
        const u = i / tubularSegments * Math.PI * 2;
        const x = (radius + tube * Math.cos(v)) * Math.cos(u), y = tube * Math.sin(v), z = (radius + tube * Math.cos(v)) * Math.sin(u);
        pos.push(x, y, z); nor.push(Math.cos(v) * Math.cos(u), Math.sin(v), Math.cos(v) * Math.sin(u)); uv.push(i / tubularSegments, j / radialSegments);
      }
    }
    const w = tubularSegments + 1;
    for (let j = 1; j <= radialSegments; j++) for (let i = 1; i <= tubularSegments; i++) {
      const a = (j - 1) * w + (i - 1), b = (j - 1) * w + i, c = j * w + (i - 1), d = j * w + i;
      idx.push(a, c, b, b, c, d);
    }
    return new Geometry({ positions: pos, normals: nor, uvs: uv, indices: idx, name: 'torus', params: { type: 'torus', radius, tube, radialSegments, tubularSegments } });
  }

  /** 円錐（頂点は 1 つ・底面キャップ付き）。 */
  static cone(radius = 0.5, height = 1, radialSegments = 24, caps = true) {
    if (!(radius > 0 && height > 0)) throw new RangeError('Geometry.cone: radius/height は正の数が必要です。');
    radialSegments = Math.max(3, Math.floor(radialSegments));
    const pos = [0, height / 2, 0], nor = [0, 1, 0], uv = [0.5, 1], idx = [], h2 = height / 2, nl = Math.hypot(radius, height);
    for (let i = 0; i <= radialSegments; i++) {
      const th = i / radialSegments * Math.PI * 2, s = Math.sin(th), c = Math.cos(th);
      pos.push(s * radius, -h2, c * radius); nor.push(s * height / nl, radius / nl, c * height / nl); uv.push(i / radialSegments, 0);
    }
    for (let i = 0; i < radialSegments; i++) idx.push(0, i + 1, i + 2);
    if (caps) {
      const c0 = pos.length / 3;
      pos.push(0, -h2, 0); nor.push(0, -1, 0); uv.push(0.5, 0.5);
      for (let i = 0; i <= radialSegments; i++) { const th = i / radialSegments * Math.PI * 2; pos.push(Math.sin(th) * radius, -h2, Math.cos(th) * radius); nor.push(0, -1, 0); uv.push(0.5 + Math.sin(th) * 0.5, 0.5 - Math.cos(th) * 0.5); }
      for (let i = 0; i < radialSegments; i++) idx.push(c0, c0 + i + 2, c0 + i + 1);
    }
    return new Geometry({ positions: pos, normals: nor, uvs: uv, indices: idx, name: 'cone', params: { type: 'cone', radius, height, radialSegments, caps } });
  }

  /** カプセル。height は円柱部分の長さ（半球は半径ぶん外側に付く）。 */
  static capsule(radius = 0.5, height = 1, capSegments = 8, radialSegments = 16) {
    if (!(radius > 0)) throw new RangeError('Geometry.capsule: radius は正の数が必要です。');
    if (!(height >= 0)) throw new RangeError('Geometry.capsule: height は 0 以上が必要です。');
    capSegments = Math.max(1, Math.floor(capSegments)); radialSegments = Math.max(3, Math.floor(radialSegments));
    const h2 = height / 2, rows = [];
    for (let k = 0; k <= capSegments; k++) { const phi = -Math.PI / 2 + (k / capSegments) * (Math.PI / 2); rows.push({ y: -h2 + Math.sin(phi) * radius, r: Math.cos(phi) * radius, ny: Math.sin(phi), cyl: false }); }
    if (height > 0) rows.push({ y: h2, r: radius, ny: 0, cyl: true });
    for (let k = 1; k <= capSegments; k++) { const phi = (k / capSegments) * (Math.PI / 2); rows.push({ y: h2 + Math.sin(phi) * radius, r: Math.cos(phi) * radius, ny: Math.sin(phi), cyl: false }); }
    const pos = [], nor = [], uv = [], idx = [], grid = [];
    rows.forEach((row, ri) => {
      const ring = [];
      for (let x = 0; x <= radialSegments; x++) {
        const u = x / radialSegments, th = u * Math.PI * 2, sx = Math.sin(th), cz = Math.cos(th);
        pos.push(sx * row.r, row.y, cz * row.r);
        const nr = row.cyl ? 1 : row.r / radius; nor.push(sx * nr, row.ny, cz * nr);
        uv.push(u, ri / (rows.length - 1)); ring.push(pos.length / 3 - 1);
      }
      grid.push(ring);
    });
    for (let r = 0; r + 1 < rows.length; r++) for (let x = 0; x < radialSegments; x++) {
      const a = grid[r][x + 1], b = grid[r][x], c = grid[r + 1][x], d = grid[r + 1][x + 1];
      if (rows[r].r > 1e-9) idx.push(a, d, b);
      if (rows[r + 1].r > 1e-9) idx.push(b, d, c);
    }
    return new Geometry({ positions: pos, normals: nor, uvs: uv, indices: idx, name: 'capsule', params: { type: 'capsule', radius, height, capSegments, radialSegments } });
  }

  /** XZ 平面上の円板（法線 +Y）。 */
  static circle(radius = 0.5, segments = 32) {
    if (!(radius > 0)) throw new RangeError('Geometry.circle: radius は正の数が必要です。');
    segments = Math.max(3, Math.floor(segments));
    const pos = [0, 0, 0], nor = [0, 1, 0], uv = [0.5, 0.5], idx = [];
    for (let i = 0; i <= segments; i++) { const th = i / segments * Math.PI * 2; pos.push(Math.cos(th) * radius, 0, Math.sin(th) * radius); nor.push(0, 1, 0); uv.push(0.5 + Math.cos(th) * 0.5, 0.5 + Math.sin(th) * 0.5); }
    for (let i = 0; i < segments; i++) idx.push(0, i + 2, i + 1);
    return new Geometry({ positions: pos, normals: nor, uvs: uv, indices: idx, name: 'circle', params: { type: 'circle', radius, segments } });
  }

  /** XZ 平面上のリング（穴あき円板、法線 +Y）。 */
  static ring(innerRadius = 0.3, outerRadius = 0.5, segments = 32) {
    if (!(innerRadius >= 0 && outerRadius > innerRadius)) throw new RangeError('Geometry.ring: 0 <= innerRadius < outerRadius が必要です。');
    segments = Math.max(3, Math.floor(segments));
    const pos = [], nor = [], uv = [], idx = [];
    for (let i = 0; i <= segments; i++) {
      const th = i / segments * Math.PI * 2, c = Math.cos(th), s = Math.sin(th);
      pos.push(c * innerRadius, 0, s * innerRadius, c * outerRadius, 0, s * outerRadius); nor.push(0, 1, 0, 0, 1, 0);
      uv.push(0.5 + c * 0.5 * (innerRadius / outerRadius), 0.5 + s * 0.5 * (innerRadius / outerRadius), 0.5 + c * 0.5, 0.5 + s * 0.5);
    }
    for (let i = 0; i < segments; i++) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; idx.push(a, c, b, b, c, d); }
    return new Geometry({ positions: pos, normals: nor, uvs: uv, indices: idx, name: 'ring', params: { type: 'ring', innerRadius, outerRadius, segments } });
  }
}

function toF32(a, name) {
  if (!a) return null;
  if (a instanceof Float32Array) return a;
  if (Array.isArray(a) || ArrayBuffer.isView(a)) return Float32Array.from(a);
  throw new TypeError('Geometry: ' + name + ' は配列または TypedArray が必要です。');
}
