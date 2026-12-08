/** Configurable post-processing stack. Effects are evaluated in registration order. */
const EFFECT_DEFAULTS = {
  posterize: { enabled: false, levels: 6 },
  dithering: { enabled: false, strength: 0.12 },
  outline: { enabled: false, threshold: 0.12, color: [0, 0, 0] },
  pixelation: { enabled: false, pixelSize: 3 }
};

export class PostProcessPipeline {
  constructor(options = {}) {
    this.enabled = options.enabled !== false;
    this.resolutionScale = options.resolutionScale === undefined ? 1 : clamp(options.resolutionScale, 0.25, 1);
    this.effects = new Map(Object.entries(EFFECT_DEFAULTS).map(([name, defaults]) => [name, { ...defaults, ...(options.effects && options.effects[name]) }]));
    this.customShaders = new Map();
    this.revision = 0;
  }
  setEnabled(enabled) { this.enabled = !!enabled; return this; }
  setEffect(name, options = {}) {
    const effect = this.effects.get(name);
    if (!effect) throw new RangeError(`Unknown post-process effect: ${name}`);
    const next = { ...effect, ...options };
    if (name === 'posterize') next.levels = Math.max(2, Math.min(32, Math.round(finite(next.levels, 'levels'))));
    if (name === 'dithering') next.strength = clamp(finite(next.strength, 'strength'), 0, 1);
    if (name === 'outline') { next.threshold = clamp(finite(next.threshold, 'threshold'), 0, 1); if (!Array.isArray(next.color) || next.color.length !== 3 || next.color.some(v => !Number.isFinite(v))) throw new TypeError('outline.color must be three finite values'); }
    if (name === 'pixelation') next.pixelSize = Math.max(1, Math.min(64, Math.round(finite(next.pixelSize, 'pixelSize'))));
    this.effects.set(name, next); return this;
  }
  /** Register a fragment shader body that transforms vec4 color using uv and uniforms. */
  registerShader(name, fragmentBody, uniforms = {}) {
    if (!/^[A-Za-z][\w-]{0,63}$/.test(name) || typeof fragmentBody !== 'string' || !fragmentBody.trim()) throw new TypeError('Custom shader requires a valid name and GLSL fragment body');
    this.customShaders.set(name, { fragmentBody, uniforms: { ...uniforms }, enabled: true }); this.revision++; return this;
  }
  setShaderEnabled(name, enabled) { const s=this.customShaders.get(name);if(!s)throw new RangeError(`Unknown shader: ${name}`);s.enabled=!!enabled;this.revision++;return this; }
  setShaderUniform(name, uniform, value) { const s=this.customShaders.get(name);if(!s||!(uniform in s.uniforms))throw new RangeError(`Unknown shader uniform: ${name}.${uniform}`);s.uniforms[uniform]=value;return this; }
  removeShader(name) { const ok=this.customShaders.delete(name);if(ok)this.revision++;return ok; }
  get active() { return this.enabled && ([...this.effects.values()].some(e => e.enabled) || this.customShaders.size > 0); }
}
function finite(v, name) { if (!Number.isFinite(v)) throw new TypeError(`${name} must be finite`); return v; }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
