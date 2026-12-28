/*
 * HZB（Hierarchical Z-Buffer）の WGSL（P4-A）。
 *
 * 既存 Renderer は標準深度（near=0, far=1, less-equal）なので、
 * 各階層は 2x2 テクセルの **最大深度**（最も遠い遮蔽物）を保存する。
 * 最大値を使うことで「遮蔽されている」と判定する条件が保守的になり、
 * 誤って表示物を落とすことを避ける。
 *
 * level 0 は深度テクスチャ（texture_depth_2d）から、level 1 以降は前の level から作る。
 */

export const HZB_WORKGROUP_SIZE = 8;

export function hzbBuildShader() {
  return `
@group(0) @binding(0) var depthTex: texture_depth_2d;
@group(0) @binding(1) var dst: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn depthToLevel(@builtin(global_invocation_id) gid: vec3u) {
  let dims = textureDimensions(dst);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }
  let srcDims = textureDimensions(depthTex);
  var m = 0.0;
  for (var y = 0u; y < 2u; y++) {
    for (var x = 0u; x < 2u; x++) {
      let c = gid.xy * 2u + vec2u(x, y);
      if (c.x < srcDims.x && c.y < srcDims.y) { m = max(m, textureLoad(depthTex, vec2i(c), 0)); }
    }
  }
  textureStore(dst, vec2i(gid.xy), vec4f(m, 0.0, 0.0, 1.0));
}

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst2: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn downsample(@builtin(global_invocation_id) gid: vec3u) {
  let dims = textureDimensions(dst2);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }
  let srcDims = textureDimensions(src);
  var m = 0.0;
  for (var y = 0u; y < 2u; y++) {
    for (var x = 0u; x < 2u; x++) {
      let c = gid.xy * 2u + vec2u(x, y);
      if (c.x < srcDims.x && c.y < srcDims.y) { m = max(m, textureLoad(src, vec2i(c), 0).r); }
    }
  }
  textureStore(dst2, vec2i(gid.xy), vec4f(m, 0.0, 0.0, 1.0));
}
`;
}
