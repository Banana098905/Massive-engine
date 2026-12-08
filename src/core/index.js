/* Core Foundation: バージョン・設定・ログ・モジュール/プラグイン管理。 */
export { ENGINE_VERSION, API_VERSION, parseVersion, isApiCompatible, formatVersion } from './version.js';
export { Config } from './config.js';
export { Logger, LOG_LEVELS } from './logger.js';
export { ModuleManager, MODULE_STATE } from './module-manager.js';
