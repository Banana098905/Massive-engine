// 1.5 テスト用の補助関数
import { Game } from '../../src/index.js';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const mkGame = (o = {}) => new Game(Object.assign({ document: null, scheduler: { request() { return 1; }, cancel() { }, now: () => 0 }, onError: e => { throw e; } }, o));
/** cond() が true になるまで world.update() を回す（Worker は非同期なので実時間で待つ）。 */
export async function pump(world, cond = () => world.isIdle(), { ms = 15000, step = 2, minFrames = 2 } = {}) {
  const t0 = Date.now(); let n = 0;
  while (Date.now() - t0 < ms) { world.update({ force: true }); n++; if (n >= minFrames && cond()) return n; await sleep(step); }
  throw new Error('pump: タイムアウト（' + ms + 'ms）');
}
export const eqArr = (a, b) => a.length === b.length && a.every((v, i) => v === b[i] || (v !== v && b[i] !== b[i]));
