import type { CapabilityLifetime } from '../../app/capability-host.ts';
import type { AgentSlot, ReadingOptions, ReadingSlot, VisualSlot } from '../../types/slots.ts';
import type { SidepanelSlots } from './slots.ts';

type SlotName = keyof SidepanelSlots;
type SlotImplementations = SidepanelSlots[SlotName];
type SlotDependencies = {
  reading: Parameters<typeof createPageReaderSlot>[0];
  visual: Parameters<typeof createAutoVisualSlot>[0];
  agent: Parameters<typeof createAgentSlot>[0];
};
type SlotFactory<Instance extends SlotImplementations, Dependencies> = (dependencies: Dependencies & CapabilityLifetime) => Instance | PromiseLike<Instance>;
type SlotFactories = { [Name in SlotName]?: SlotFactory<SidepanelSlots[Name], SlotDependencies[Name]> };
interface CompositionOptions {
  factories?: SlotFactories;
  enabled?: Partial<Record<SlotName, boolean>>;
  signal?: AbortSignal;
  initializationTimeoutMs?: number;
  cleanupTimeoutMs?: number;
}
type DispatchOptions = Pick<ReadingOptions, 'signal' | 'deadlineAt'>;
type SlotMethod<Name extends SlotName, Method extends keyof SidepanelSlots[Name]> = Extract<SidepanelSlots[Name][Method], (...args: never[]) => unknown>;
type AgentMethod<Method extends keyof AgentSlot> = (...args: Parameters<AgentSlot[Method]>) => ReturnType<AgentSlot[Method]>;

/**
 * Composition root.
 *
 * This module selects the concrete side-panel feature implementations. The
 * entry supplies their dependencies; some legacy modules still access chrome
 * directly. Contracts are checked and registration is sealed before consumers
 * receive references, so the registry and those references cannot diverge.
 *
 * Slot ownership:
 * - reading      -> features/page-reading/page-reader-slot.js
 * - visual       -> features/visual-context/auto-visual-slot.js
 * - agent        -> features/agent/agent-slot.js
 * Attachments and context currently remain helper modules outside the registry.
 */
import { createAgentSlot } from '../features/agent/agent-slot.ts';
import type { createAutoVisualSlot } from '../features/visual-context/auto-visual-slot.ts';
import type { createPageReaderSlot } from '../features/page-reading/page-reader-slot.ts';
import { createSlotRegistry, SLOT_NAMES, SLOT_CONTRACTS } from './slots.ts';
import { createCapabilityHost } from '../../app/capability-host.ts';
import { awaitWithAbort } from '../../utils/abortable.ts';

const DEFAULT_FACTORIES = Object.freeze({
  reading: async (dependencies: SlotDependencies['reading'] & CapabilityLifetime) => {
    const { createPageReaderSlot } = await import('../features/page-reading/page-reader-slot.ts');
    dependencies.signal.throwIfAborted();
    return createPageReaderSlot(dependencies);
  },
  visual: async (dependencies: SlotDependencies['visual'] & CapabilityLifetime) => {
    const { createAutoVisualSlot } = await import('../features/visual-context/auto-visual-slot.ts');
    dependencies.signal.throwIfAborted();
    return createAutoVisualSlot(dependencies);
  },
  agent: createAgentSlot,
});
const LABELS = Object.freeze({ reading: '网页读取', visual: '自动视觉', agent: '页面操作' });

export function createSidepanelComposition(deps: Partial<SlotDependencies>, {
  factories = {}, enabled = {}, signal, initializationTimeoutMs = 3000, cleanupTimeoutMs = 1000,
}: CompositionOptions = {}) {
  const host = createCapabilityHost<SlotImplementations>({ signal, initializationTimeoutMs, cleanupTimeoutMs });
  for (const name of Object.keys(DEFAULT_FACTORIES) as SlotName[]) {
    host.add({
      id: name,
      label: LABELS[name],
      enabled: enabled[name] !== false,
      // Agent owns synchronous mode controls and startup restore; only async slots defer.
      lazy: name !== 'agent' && !factories[name],
      create: lifetime => ((factories[name] || DEFAULT_FACTORIES[name]) as SlotFactory<SlotImplementations, Partial<SlotDependencies[SlotName]>>)({ ...deps[name], ...lifetime }),
      validate: implementation => {
        const missing = SLOT_CONTRACTS[name].filter(method => typeof (implementation as unknown as Record<string, unknown>)[method] !== 'function');
        if (missing.length) throw new TypeError(`${LABELS[name]}缺少方法：${missing.join(', ')}`);
      },
    });
  }
  async function invoke<Name extends SlotName, Method extends keyof SidepanelSlots[Name]>(name: Name, method: Method, args: Parameters<SlotMethod<Name, Method>>, options: DispatchOptions | undefined): Promise<Awaited<ReturnType<SlotMethod<Name, Method>>>> {
    if (!['idle', 'initializing', 'ready'].includes(host.status(name).status)) host.get(name);
    const controller = new AbortController();
    const callerSignal = options?.signal;
    const lifetimeSignal = host.signal(name);
    const cancelCaller = () => controller.abort(callerSignal!.reason);
    const cancelLifetime = () => controller.abort(lifetimeSignal.reason);
    callerSignal?.addEventListener('abort', cancelCaller, { once: true });
    lifetimeSignal.addEventListener('abort', cancelLifetime, { once: true });
    if (callerSignal?.aborted) cancelCaller();
    if (lifetimeSignal.aborted) cancelLifetime();
    try {
      const implementation = await host.require(name, { signal: controller.signal, deadlineAt: options?.deadlineAt });
      controller.signal.throwIfAborted();
      const parameters: unknown[] = [...args];
      const optionsIndex = name === 'reading' || method === 'resume' ? 0 : name === 'visual' ? 2 : 1;
      parameters[optionsIndex] = { ...options, signal: controller.signal };
      const result = await awaitWithAbort(Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return (implementation as unknown as Record<Method, (...args: unknown[]) => ReturnType<SlotMethod<Name, Method>>>)[method](...parameters);
      }), controller.signal);
      controller.signal.throwIfAborted();
      return result;
    } finally {
      callerSignal?.removeEventListener('abort', cancelCaller);
      lifetimeSignal.removeEventListener('abort', cancelLifetime);
    }
  }
  function optionalState<Method extends keyof AgentSlot>(method: Method, fallback: ReturnType<AgentSlot[Method]>, args: Parameters<AgentSlot[Method]> = [] as Parameters<AgentSlot[Method]>): ReturnType<AgentSlot[Method]> {
    if (host.status(SLOT_NAMES.agent).status !== 'ready') return fallback;
    return (host.get(SLOT_NAMES.agent) as unknown as Record<Method, AgentMethod<Method>>)[method](...args);
  }
  const reading = Object.freeze<ReadingSlot>({ read: options => invoke('reading', 'read', [options], options) });
  const visual = Object.freeze<VisualSlot>({
    decide: (question, page, options) => invoke('visual', 'decide', [question, page, options], options),
    resolve: (question, page, options) => invoke('visual', 'resolve', [question, page, options], options),
  });
  const agent = Object.freeze<AgentSlot>({
    isMode: () => optionalState('isMode', false),
    isBusy: () => optionalState('isBusy', false),
    getTask: () => optionalState('getTask', null),
    toggleMode: (...args) => (host.get('agent') as AgentSlot).toggleMode(...args),
    setMode: (mode, ...args) => mode ? (host.get('agent') as AgentSlot).setMode(mode, ...args) : optionalState('setMode', false, [mode, ...args]),
    start: (goal, options) => invoke('agent', 'start', [goal, options], options),
    resume: options => invoke('agent', 'resume', [options], options),
    stop: (...args) => optionalState('stop', Promise.resolve(), args),
    closePanel: (...args) => optionalState('closePanel', undefined, args),
    async restore(...args) {
      try { return (await host.require('agent') as AgentSlot).restore(...args); }
      catch (error) { if (host.status('agent').status === 'ready') throw error; return null; }
    },
  });
  const registry = createSlotRegistry({
    [SLOT_NAMES.reading]: reading,
    [SLOT_NAMES.visual]: visual,
    [SLOT_NAMES.agent]: agent,
  }).seal();
  return Object.freeze({
    registry,
    reading: registry.get(SLOT_NAMES.reading),
    visual: registry.get(SLOT_NAMES.visual),
    agent: registry.get(SLOT_NAMES.agent),
    status: host.status,
    ready: host.ready(),
    dispose: host.dispose,
  });
}
