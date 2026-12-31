import { prepareAttachment } from '../../../utils/attachments.ts';
import { isSourceDocument, readSourceDocument } from '../../../utils/source-document.ts';
import { previewBook } from './book-preview.ts';
import { previewSource } from './source-preview.ts';
import type { createVisualPreparation } from '../visual-context/manual-visual-capture.ts';

type Preparation = ReturnType<ReturnType<typeof createVisualPreparation>['start']>;

export function composerFileKind(file: File) {
  return file.type.startsWith('image/') || /\.(?:png|jpe?g|webp|gif)$/i.test(file.name) ? 'image' : 'document';
}

export async function prepareComposerFile(file: File, kind: string, operation: Preparation, isCurrent = () => true) {
  operation.check();
  if (!isCurrent()) return null;
  if (kind === 'document') {
    const dialogSignal = () => AbortSignal.any([operation.signal, AbortSignal.timeout(300_000)]);
    const book = /\.(xlsx|pptx|epub)$/i.exec(file.name)?.[1]?.toLowerCase();
    if (book) return previewBook(file, book, dialogSignal());
    if (isSourceDocument(file.name)) {
      const source = await readSourceDocument(file, operation.signal);
      operation.check();
      if (!isCurrent()) return null;
      return previewSource(source, dialogSignal());
    }
  }
  return operation.wait(prepareAttachment(file, kind));
}
