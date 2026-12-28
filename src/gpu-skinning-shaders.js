/*
 * GPU Skinning の WGSL（P3-D）。
 *
 * Linear Blend Skinning:
 *   P' = normalize(Σ w_i * (M_i * P))
 *   N' = normalize(Σ w_i * (M_i * vec4(N, 0)).xyz)
 *
 * - Joint Matrix は Skeleton が mesh ローカル空間で計算したものをそのまま使う
 *   （CPU の Skeleton.updateSkins と同じ行列）。Renderer の obj.model がメッシュのワールド変換を適用する。
 * - joint index は範囲外を安全に無視し、weight は合計で正規化する。
 * - weight 合計が 0 の頂点は入力をそのまま出力する。
 */

export const SKIN_WORKGROUP_SIZE = 64;

export function skinningShader(workgroupSize = SKIN_WORKGROUP_SIZE) {
  return `
struct Params {
  counts: vec4u,   // x=vertexCount, y=jointCount, z=hasNormals, w=reserved
};
@group(0) @binding(0) var<storage, read> jointMatrices: array<mat4x4f>;
@group(0) @binding(1) var<storage, read> jointIndices: array<u32>;
@group(0) @binding(2) var<storage, read> jointWeights: array<f32>;
@group(0) @binding(3) var<storage, read> srcPositions: array<f32>;
@group(0) @binding(4) var<storage, read> srcNormals: array<f32>;
@group(0) @binding(5) var<storage, read_write> dstPositions: array<f32>;
@group(0) @binding(6) var<storage, read_write> dstNormals: array<f32>;
@group(0) @binding(7) var<uniform> params: Params;

@compute @workgroup_size(${workgroupSize})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let v = gid.x;
  if (v >= params.counts.x) { return; }
  let o = v * 3u;
  let pos = vec3f(srcPositions[o], srcPositions[o + 1u], srcPositions[o + 2u]);
  let nrm = vec3f(srcNormals[o], srcNormals[o + 1u], srcNormals[o + 2u]);
  var sp = vec3f(0.0);
  var l0 = vec3f(0.0);
  var l1 = vec3f(0.0);
  var l2 = vec3f(0.0);
  var wsum = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let w = jointWeights[v * 4u + k];
    if (w <= 0.0) { continue; }
    let j = jointIndices[v * 4u + k];
    if (j >= params.counts.y) { continue; }
    let m = jointMatrices[j];
    sp += w * (m * vec4f(pos, 1.0)).xyz;
    l0 += w * m[0].xyz;
    l1 += w * m[1].xyz;
    l2 += w * m[2].xyz;
    wsum += w;
  }
  if (wsum > 1e-8) {
    dstPositions[o] = sp.x / wsum;
    dstPositions[o + 1u] = sp.y / wsum;
    dstPositions[o + 2u] = sp.z / wsum;
    let iw = 1.0 / wsum;
    let a = l0 * iw;
    let b = l1 * iw;
    let c = l2 * iw;
    // 法線は逆転置（cofactor / det）で変換する。特異行列は線形変換へフォールバック。
    let cf0 = cross(b, c);
    let cf1 = cross(c, a);
    let cf2 = cross(a, b);
    let det = dot(a, cf0);
    var nn: vec3f;
    if (abs(det) > 1e-12) {
      nn = (cf0 * nrm.x + cf1 * nrm.y + cf2 * nrm.z) / det;
    } else {
      nn = a * nrm.x + b * nrm.y + c * nrm.z;
    }
    let len = length(nn);
    if (len > 1e-8) {
      dstNormals[o] = nn.x / len;
      dstNormals[o + 1u] = nn.y / len;
      dstNormals[o + 2u] = nn.z / len;
    } else {
      dstNormals[o] = nrm.x; dstNormals[o + 1u] = nrm.y; dstNormals[o + 2u] = nrm.z;
    }
  } else {
    dstPositions[o] = pos.x; dstPositions[o + 1u] = pos.y; dstPositions[o + 2u] = pos.z;
    dstNormals[o] = nrm.x; dstNormals[o + 1u] = nrm.y; dstNormals[o + 2u] = nrm.z;
  }
}
`;
}
