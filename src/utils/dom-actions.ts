type DomActionType = typeof DOM_ACTION_TYPES[number];

interface DomActionRequest<T extends object> {
  kind: 'dom-action';
  type: DomActionType;
  risk: typeof RISK[DomActionType];
  parameters: T;
  requiresConfirmation: boolean;
  supported: false;
}

/**
 * Reserved, deliberately inert DOM action contract.
 *
 * The reader currently only extracts and captures page content. Page-mutating
 * actions must go through a future reviewed executor; nothing in this module
 * can click, type, navigate, or change the DOM today.
 */
export const DOM_ACTION_TYPES = Object.freeze([
  'click',
  'type',
  'scroll',
  'select',
] as const);

const RISK = Object.freeze({
  click: 'medium',
  type: 'high',
  scroll: 'low',
  select: 'low',
});

export function createDomActionRequest<T extends object>(type: string, parameters: T | Record<string, never> = {}): DomActionRequest<T | Record<string, never>> {
  if (!(DOM_ACTION_TYPES as readonly string[]).includes(type)) {
    throw new Error(`不支持的 DOM 操作：${type}`);
  }
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
    throw new TypeError('DOM 操作参数必须是对象。');
  }
  return {
    kind: 'dom-action',
    type: type as DomActionType,
    risk: RISK[type as DomActionType],
    parameters,
    requiresConfirmation: RISK[type as DomActionType] !== 'low',
    supported: false,
  };
}

export async function executeDomAction(): Promise<never> {
  throw new Error('当前版本只读网页，不执行 DOM 操作。');
}
