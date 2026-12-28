// P6: index.d.ts の型チェック用サンプル。tsc で検証する（実行はしない）。
import {
  create, Engine, Geometry, Material, Mesh, Texture, Group, Scene, Node,
  RigidBodyWorld, FluidWorld, EnvironmentMap, PostProcessPipeline, toneMapRGB,
  parseGLB, parseGLTF, gltfMaterialToOptions, GLTFAnimationPlayer, inverseInertiaWorld,
  type GLTFDocument, type Vec3Array
} from '../../index.js';

const canvas = document.createElement('canvas');
const engine: Engine = create({ canvas, background: 0x102030, hdr: true, controls: false });
engine.addDefaultLights();

const geo: Geometry = Geometry.sphere(1, 24, 16);
geo.computeTangents();
const normalTex: Texture = Texture.checker(64, 8, '#ffffff', '#8080ff');
const mat: Material = new Material({ color: 0xff8855, pbr: true, metallic: 0.6, roughness: 0.3, normalMap: normalTex });
const mesh: Mesh = new Mesh(geo, mat);
mesh.setPosition(0, 1, 0);
mesh.position.set(0, 2, 0);            // P6: 3引数形
mesh.position.set([0, 3, 0], 0);      // TypedArray 互換
const pos: Vec3Array = mesh.position;
engine.add(mesh);

const group: Group = new Group('g');
group.add(mesh);
const scene: Scene = engine.scene;
scene.add(group);

const post: PostProcessPipeline = engine.postProcessing;
post.setEffect('toneMapping', { enabled: true, mode: 'aces', exposure: 1.2 });
post.setEffect('bloom', { enabled: true, threshold: 0.8, intensity: 0.5, iterations: 3 });
engine.renderOnce();
const mapped: number[] = toneMapRGB([2, 1, 0.5], 'aces', 1);

const rigid = new RigidBodyWorld({ enableSleeping: true });
const handle: number = rigid.addBody({ shape: 'box', halfExtents: [0.5, 0.5, 0.5], position: [0, 1, 0] });
rigid.applyImpulse(handle, 1, 0, 0);
rigid.step(1 / 60);
const p: number[] | null = rigid.getPosition(handle);
rigid.forEachContact((a, b, info) => { const n: number = info.count + info.nx + a + b; void n; });
rigid.dispose();

const fluid = new FluidWorld(null, { maxParticles: 128, smoothingRadius: 0.5 });
for (let i = 0; i < 64; i++) fluid.addParticle({ position: [i * 0.1, 1, 0] });
fluid.step(1 / 60);
const mode: 'cpu' | 'gpu' = await fluid.enableGPU({ bucketCount: 4096, bucketCapacity: 64 });
void mode;
fluid.dispose();

const env: EnvironmentMap = new EnvironmentMap({ width: 4, height: 2, data: new Float32Array(24).fill(1) });
engine.setEnvironment(env);

const glb = parseGLB(new Uint8Array(12));
const doc: GLTFDocument = parseGLTF(glb.json, glb.bin);
const matOptions = gltfMaterialToOptions(doc.materials[0], { pbr: true, textureResolver: () => normalTex });
void matOptions.textureRefs;
const player = new GLTFAnimationPlayer(doc, { resolveNode: (idx: number) => (idx === 0 ? mesh : null) });
player.play(doc.animationClips[0]?.name ?? '0').update(0.1);

const iw: number[] = inverseInertiaWorld([0, 0, 0, 1], [1, 2, 3], [1, 0, 0]);
const node: Node = mesh;
void [mapped, p, iw, node, pos];
