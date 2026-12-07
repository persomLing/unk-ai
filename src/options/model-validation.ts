import type { ModelProfile } from '../types/domain.ts';
type GenerationField = 'temperature' | 'contextLength' | 'maxTokens';
type EditableNumbers = Partial<Record<GenerationField, number | string | null>>;
interface ValidationInput extends EditableNumbers {
  models?: readonly ModelProfile[];
  selectedModelId?: string;
  selectedModelName?: string;
}

const isDefault = (value: unknown): value is null | undefined => value === undefined || value === null;

function invalid(modelId: string, modelName: string, field: GenerationField, message: string) {
  const error = new Error(`模型“${modelName}”的${message}`);
  (error as Error & { modelId: string }).modelId = modelId;
  (error as Error & { field: GenerationField }).field = field;
  return error;
}

function validateValues({ temperature, contextLength, maxTokens }: EditableNumbers, modelId: string, modelName: string): void {
  if (!isDefault(temperature)
    && (!Number.isFinite(temperature) || (temperature as number) < 0 || (temperature as number) > 2)) {
    throw invalid(modelId, modelName, 'temperature', ' Temperature 需为 0 到 2 之间的数值。');
  }
  for (const [field, value, label] of [
    ['maxTokens', maxTokens, '最大输出'],
    ['contextLength', contextLength, '上下文长度'],
  ] as const) {
    if (!isDefault(value) && (!Number.isSafeInteger(value) || (value as number) < 1)) {
      throw invalid(modelId, modelName, field, `${label}需为正整数。`);
    }
  }
  if (!isDefault(contextLength) && !isDefault(maxTokens) && (maxTokens as number) >= (contextLength as number)) {
    throw invalid(modelId, modelName, 'maxTokens', '最大输出需要小于上下文长度。');
  }
}

/** Validate editable numeric values before profile normalization can discard them. */
export function validateModelGeneration(config: ValidationInput): void {
  const models: readonly ModelProfile[] = Array.isArray(config.models) ? config.models : [];
  const selected = models.find(model => model.id === config.selectedModelId) || models[0];
  const selectedId = selected?.id || config.selectedModelId || '';
  const selectedName = selected?.name || config.selectedModelName || selectedId || '当前模型';
  if (selected?.kind !== 'image') validateValues(config, selectedId, selectedName);
  for (const model of models) {
    if (model.kind === 'image') continue;
    validateValues({
      temperature: model.temperature,
      contextLength: model.contextLength,
      maxTokens: model.maxOutputTokens,
    }, model.id || '', model.name || model.id || '未命名模型');
  }
}
