export type MermaidRuntime = Pick<typeof import('beautiful-mermaid'), 'renderMermaidSVG'>;

export interface MermaidRuntimeLoader {
  current(): MermaidRuntime | null;
  load(): Promise<MermaidRuntime>;
}

/** Share one in-flight renderer load, and allow a later retry after rejection. */
export function createMermaidRuntimeLoader(loadRuntime: () => Promise<MermaidRuntime>): MermaidRuntimeLoader {
  let runtime: MermaidRuntime | null = null;
  let pending: Promise<MermaidRuntime> | null = null;

  return {
    current: () => runtime,
    load() {
      if (runtime) return Promise.resolve(runtime);
      if (pending) return pending;

      pending = Promise.resolve().then(loadRuntime).then(loaded => {
        if (typeof loaded?.renderMermaidSVG !== 'function') throw new Error('Mermaid 运行库不可用。');
        runtime = loaded;
        return loaded;
      }).finally(() => { pending = null; });
      return pending;
    },
  };
}
