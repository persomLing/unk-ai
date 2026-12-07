interface ImageCommand {
  prompt: string;
  skip?: boolean;
}

interface ImageMessage {
  pageCommand?: unknown;
  agentTask?: boolean;
  displayContent?: string | null;
  content?: string;
}

interface ImageReference {
  type?: string;
  dataUrl?: string;
}

interface ImageProfile {
  imageProfile?: { model?: string } | null;
}

export const IMAGE_MODEL_REQUIRED = '未配置生图模型，请先在设置中选择默认生图模型。';
export const IMAGE_PROMPT_LIMIT = 4000;
export const IMAGE_TURN_TIMEOUT_MS = 20 * 60 * 1000;
export const IMAGE_DRAFT_PREFIX = '生成图片：\n';
const MAX_REFERENCE_BYTES = 8 * 1024 * 1024;

export function parseDirectImageCommand(question: unknown): ImageCommand | null {
  const source = String(question || '').trim();
  if (source.startsWith(IMAGE_DRAFT_PREFIX)) return { prompt: source.slice(IMAGE_DRAFT_PREFIX.length).trim() };
  if (source === IMAGE_DRAFT_PREFIX.trimEnd()) return { prompt: '' };
  return null;
}

export function directImageForMessage(message: ImageMessage | null | undefined): ImageCommand | null {
  if (message?.pageCommand || message?.agentTask) return null;
  const command = parseDirectImageCommand(message?.displayContent ?? message?.content);
  return command && !command.skip ? command : null;
}

export function imageReferenceData(value: unknown): { mime: string; encoded: string } {
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_REFERENCE_BYTES / 3) * 4 + 32) {
    throw new Error('参考图不可用或超过 8 MiB，请重新添加。');
  }
  const match = /^data:(image\/(?:png|jpe?g|webp));base64,([a-z0-9+/]+={0,2})$/i.exec(value);
  if (!match) throw new Error('参考图必须是可读取的 PNG、JPEG 或 WebP 图片。');
  const [, mediaType, encoded] = match as RegExpExecArray & { 1: string; 2: string };
  const bytes = Math.floor(encoded.length * 3 / 4) - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
  if (!bytes || bytes > MAX_REFERENCE_BYTES || encoded.length % 4 === 1 || (encoded.endsWith('=') && encoded.length % 4 !== 0)) {
    throw new Error('参考图不可用或超过 8 MiB，请重新添加。');
  }
  return { mime: mediaType.toLowerCase().replace('image/jpg', 'image/jpeg'), encoded };
}

export function imageReferenceForGeneration(attachments: readonly (ImageReference | null | undefined)[] = []): string | undefined {
  if (attachments.some(item => item?.type !== 'image')) throw new Error('生成图片只使用提示词和参考图，请先移除其他附件。');
  if (attachments.length > 1) throw new Error('每次生图最多使用一张参考图，请先移除多余图片。');
  if (!attachments.length) return undefined;
  const { dataUrl } = attachments[0]!;
  imageReferenceData(dataUrl);
  return dataUrl;
}

export function assertImageCommand(command: ImageCommand | null | undefined, attachments: Parameters<typeof imageReferenceForGeneration>[0], profile: ImageProfile | null | undefined): string | undefined {
  if (!profile?.imageProfile?.model) throw new Error(IMAGE_MODEL_REQUIRED);
  if (!command?.prompt) throw new Error('请填写想生成的画面，或添加参考图后描述要修改的地方。');
  if (command.prompt.length > IMAGE_PROMPT_LIMIT) throw new Error(`生图描述过长（上限 ${IMAGE_PROMPT_LIMIT} 字），请缩短后重新提交。`);
  return imageReferenceForGeneration(attachments);
}
