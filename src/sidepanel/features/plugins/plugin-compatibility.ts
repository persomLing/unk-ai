import type { PluginCompatibility } from '../../../types/plugin-sdk.ts';

export type ResolvedPluginCompatibility = Required<PluginCompatibility>;

const DEFAULT_COMPATIBILITY: ResolvedPluginCompatibility = Object.freeze({
  multiTabCompare: false,
  promptOptimize: true,
});
const COMPATIBILITY_KEYS = new Set(['multiTabCompare', 'promptOptimize']);

/** Missing fields preserve the behavior of API v1 plugins installed earlier. */
export function resolvePluginCompatibility(value: unknown): ResolvedPluginCompatibility {
  if (value === undefined) return Object.freeze({ ...DEFAULT_COMPATIBILITY });
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('工作台兼容声明无效。');
  }
  const input = value as Record<string, unknown>;
  for (const [key, item] of Object.entries(input)) {
    if (!COMPATIBILITY_KEYS.has(key) || typeof item !== 'boolean') {
      throw new Error('工作台兼容声明无效。');
    }
  }
  return Object.freeze({
    multiTabCompare: input.multiTabCompare === undefined ? DEFAULT_COMPATIBILITY.multiTabCompare : input.multiTabCompare as boolean,
    promptOptimize: input.promptOptimize === undefined ? DEFAULT_COMPATIBILITY.promptOptimize : input.promptOptimize as boolean,
  });
}
