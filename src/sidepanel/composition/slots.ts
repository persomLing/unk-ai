import type { AgentSlot, ReadingSlot, VisualSlot } from '../../types/slots.ts';

export interface SidepanelSlots {
  reading: ReadingSlot;
  visual: VisualSlot;
  agent: AgentSlot;
}

type MethodLists = Record<string, readonly string[]>;
type ContractMethods<T> = { [Name in keyof T]: readonly (keyof T[Name] & string)[] };
type AssertNoMissingMethods<T extends never> = T;

type ContractImplementations<T extends MethodLists> = {
  [Name in keyof T]: Record<T[Name][number], (...args: never[]) => unknown>;
};

// Use the implementation's signature when available. A list of method names alone
// can only describe the shape checked by validate().
type CustomSlots<Contracts extends MethodLists, Slots> =
  Required<Slots> & Omit<ContractImplementations<Contracts>, keyof Slots>;

export interface SlotRegistry<Slots> {
  register<Name extends keyof Slots & string, Instance extends Slots[Name]>(name: Name, implementation: Instance): Instance;
  replace<Name extends keyof Slots & string, Instance extends Slots[Name]>(name: Name, implementation: Instance): Instance;
  seal(): Readonly<SlotRegistry<Slots>>;
  isSealed(): boolean;
  has(name: string): boolean;
  get<Name extends keyof Slots & string>(name: Name): Slots[Name];
  names(): (keyof Slots & string)[];
}

/**
 * Canonical feature names. Attachments and context are still helper modules;
 * they do not have a registered runtime contract yet.
 */
export const SLOT_NAMES = Object.freeze({
  reading: 'reading',
  visual: 'visual',
  attachments: 'attachments',
  context: 'context',
  agent: 'agent',
});

/** Required methods of the implementations currently wired by the app. */
export const SLOT_CONTRACTS = Object.freeze({
  [SLOT_NAMES.reading]: Object.freeze(['read'] as const),
  [SLOT_NAMES.visual]: Object.freeze(['decide', 'resolve'] as const),
  [SLOT_NAMES.agent]: Object.freeze([
    'isMode', 'isBusy', 'toggleMode', 'setMode', 'start', 'stop',
    'resume', 'restore', 'closePanel', 'getTask',
  ] as const),
} satisfies ContractMethods<SidepanelSlots>);

type CompleteContracts = AssertNoMissingMethods<{
  [Name in keyof SidepanelSlots]: Exclude<keyof SidepanelSlots[Name], typeof SLOT_CONTRACTS[Name][number]>;
}[keyof SidepanelSlots]>;

/**
 * Register implementations during composition, then seal before publishing
 * references to consumers. Replacements are explicit and only allowed before
 * sealing: runtime replacement would leave existing consumers on old instances
 * and can leave the old instance's browser listeners running.
 *
 * New slot types must declare a contract through the `contracts` option.
 * This is a trusted in-process module boundary, not a plugin sandbox.
 */
export function createSlotRegistry(initial?: Partial<SidepanelSlots>, options?: { contracts?: undefined }): Readonly<SlotRegistry<SidepanelSlots>>;
export function createSlotRegistry<
  const Contracts extends MethodLists,
  Slots extends Partial<ContractImplementations<Contracts>> = ContractImplementations<Contracts>,
>(
  initial: Partial<Slots> & Record<Exclude<keyof Slots, keyof Contracts>, never>,
  options: { contracts: Contracts },
): Readonly<SlotRegistry<CustomSlots<Contracts, Slots>>>;
export function createSlotRegistry(initial: object = {}, { contracts = SLOT_CONTRACTS }: { contracts?: MethodLists } = {}): object {
  const requiredMethods = new Map(Object.entries(contracts).map(([name, methods]) => {
    if (!name.trim() || name !== name.trim() || !Array.isArray(methods) || !methods.length
      || methods.some(method => typeof method !== 'string' || !method.trim() || method !== method.trim())) {
      throw new TypeError(`Invalid feature slot contract: ${name}`);
    }
    return [name, [...new Set(methods)]];
  }));
  const slots = new Map<string, object>();
  let sealed = false;

  function assertMutable() {
    if (sealed) throw new Error('Feature slot registry is sealed. Change implementations in the composition root.');
  }

  function validate(name: string, implementation: object): void {
    if (typeof name !== 'string' || !name.trim() || name !== name.trim()) {
      throw new TypeError('A non-empty feature slot name is required.');
    }
    if (!requiredMethods.has(name)) throw new Error(`Unknown feature slot contract: ${name}`);
    if (!implementation || typeof implementation !== 'object' || Array.isArray(implementation)) {
      throw new TypeError(`Feature slot ${name} requires an implementation object.`);
    }
    const missing = requiredMethods.get(name)!.filter(method => typeof (implementation as Record<string, unknown>)[method] !== 'function');
    if (missing.length) throw new TypeError(`Feature slot ${name} is missing methods: ${missing.join(', ')}`);
  }

  const registry: Readonly<SlotRegistry<Record<string, object>>> = Object.freeze({
    register<Instance extends object>(name: string, implementation: Instance): Instance {
      assertMutable();
      if (slots.has(name)) throw new Error(`Feature slot already registered: ${name}. Use replace before sealing.`);
      validate(name, implementation);
      slots.set(name, implementation);
      return implementation;
    },
    replace<Instance extends object>(name: string, implementation: Instance): Instance {
      assertMutable();
      if (!slots.has(name)) throw new Error(`Unknown feature slot: ${name}`);
      validate(name, implementation);
      slots.set(name, implementation);
      return implementation;
    },
    seal() {
      if (sealed) return registry;
      // Recheck before freezing in case a factory changed its public methods.
      for (const [name, implementation] of slots) validate(name, implementation);
      for (const implementation of slots.values()) Object.freeze(implementation);
      sealed = true;
      return registry;
    },
    isSealed() {
      return sealed;
    },
    has(name: string) {
      return slots.has(name);
    },
    get(name: string) {
      if (!slots.has(name)) throw new Error(`Unknown feature slot: ${name}`);
      return slots.get(name)!;
    },
    names() {
      return [...slots.keys()];
    },
  });

  for (const [name, implementation] of Object.entries(initial as Record<string, object>)) registry.register(name, implementation);
  return registry;
}
