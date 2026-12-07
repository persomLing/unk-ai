import { awaitWithTimeout } from '../../../utils/abortable.js';
import { stripAutoVisualFromConversation } from '../../../utils/attachments.js';

const persistTimeout = '等待保存超时，请核对原对话的同步状态。';

export async function saveConversationManually({ conversation, saver, getDirectoryInfo, promote, signal }) {
  if (!conversation || conversation.storage === 'local') return null;
  saver.flush();
  let waiting = true;
  try {
    return await awaitWithTimeout(saver.enqueue(async () => {
      if (!waiting || signal?.aborted || conversation.storage === 'local') return null;
      const directory = await awaitWithTimeout(getDirectoryInfo(), {
        signal, timeoutMs: 5000, message: '读取本地文件夹权限超时。',
      });
      if (!waiting || signal?.aborted) return null;
      if (!directory.granted) return { status: 'needs-permission', configured: directory.configured };
      const snapshot = stripAutoVisualFromConversation(conversation);
      snapshot.messages = (snapshot.messages || []).filter(message => !message.optimistic);
      const saved = await promote(snapshot);
      // A later render or save may already hold newer conversation content.
      const fields = {
        storage: saved.storage,
        syncStatus: saved.syncStatus,
        syncError: saved.syncError || '',
        syncDirectoryName: saved.syncDirectoryName || '',
        ...(saved.storageGeneration ? { storageGeneration: saved.storageGeneration } : {}),
        ...(saved.writeRevision != null ? { writeRevision: saved.writeRevision } : {}),
        ...(saved.writeTimelineRevision != null ? { writeTimelineRevision: saved.writeTimelineRevision } : {}),
      };
      Object.assign(conversation, fields);
      return { status: 'saved', saved };
    }), { signal, timeoutMs: 15000, message: persistTimeout });
  } finally {
    waiting = false;
  }
}
