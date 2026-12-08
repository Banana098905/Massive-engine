/* 地形生成 Web Worker のエントリ（ビルド時に IIFE 化して文字列として埋め込む）。 */
import { TerrainGenerator } from './terrain.js';
import { runTerrainJob, packJobResult } from './terrain-job.js';

let gen = null;
self.onmessage = e => {
  const m = e.data;
  try {
    switch (m.type) {
      case 'init': gen = new TerrainGenerator(m.terrain || {}); self.postMessage({ type: 'ready' }); break;
      case 'gen': {
        if (!gen) gen = new TerrainGenerator(m.terrain || {});
        const r = runTerrainJob(gen, m.job), p = packJobResult(m.id, r); self.postMessage(p.msg, p.buffers); break;
      }
      case '__test_crash': queueMicrotask(() => { throw new Error('テスト用の異常終了'); }); break; // 未捕捉例外 → onerror（復旧テスト用）
      case '__test_hang': for (;;) { /* テスト用: 応答しないワーカー（タイムアウト検出のテスト） */ } // eslint-disable-line no-constant-condition
    }
  } catch (err) { self.postMessage({ type: 'fail', id: m.id, message: String(err && err.message || err) }); }
};
