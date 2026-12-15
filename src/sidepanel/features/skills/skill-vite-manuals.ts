import { isValidRelativeManualPath } from '../../core/manual-preview.ts';

const bundledManuals = import.meta.glob<string>('./manuals/*.md', { query: '?raw', import: 'default' });

/** Resolve a bundled local Markdown manual for built-in skills via lazy Vite raw imports. */
export function resolveBundledSkillManual(relativePath: string): { localPath: string; load(): Promise<string> } | null {
  if (!isValidRelativeManualPath(relativePath)) return null;
  const loader = bundledManuals[`./${relativePath}`];
  if (!loader) return null;
  return {
    localPath: `src/sidepanel/features/skills/${relativePath}`,
    load: loader,
  };
}
