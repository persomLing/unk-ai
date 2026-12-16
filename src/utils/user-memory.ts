import { withPreferenceLock } from './preference-lock.ts';
import type { Attachment } from '../types/domain.ts';
import { CONVERSATION_ORGANIZATION_KEY, normalizeConversationOrganization } from './conversation-organization.ts';
import { awaitWithTimeout } from './abortable.ts';
export interface Memory {id:string; group:string; text:string; source?:string; message?:string}
export interface Library {version:1; enabled:boolean; items:Memory[]}
const KEY='userMemories';
const invalid = () => new Error('记忆库格式或容量异常，最多 200 条、256 KB，每条 3000 字。');
function identifier(value:unknown, empty=false, maximum=160):value is string {
  return typeof value==='string' && (empty || Boolean(value.trim())) && value.length<=maximum && !/[\u0000-\u001f\u007f]/.test(value);
}
export function library(value:unknown):Library{
  if(value===undefined)return {version:1,enabled:false,items:[]};
  const data=value as Library;
  if(!data || Array.isArray(data) || data.version!==1||typeof data.enabled!=='boolean'||!Array.isArray(data.items)||data.items.length>200)
    throw invalid();
  const items=data.items.map(item=>{
    if(!item || Array.isArray(item) || !identifier(item.id) || !identifier(item.group,true,128)
      || typeof item.text!=='string' || !item.text.trim() || item.text.length>3000
      || (item.source!==undefined&&!identifier(item.source)) || (item.message!==undefined&&!identifier(item.message))) throw invalid();
    return {id:item.id,group:item.group,text:item.text,...(item.source!==undefined?{source:item.source}:{}),
      ...(item.message!==undefined?{message:item.message}:{})};
  });
  const result:Library={version:1,enabled:data.enabled,items};
  if(new Set(items.map(item=>item.id)).size!==items.length || new TextEncoder().encode(JSON.stringify(result)).length>262144)throw invalid();
  return result;
}
export async function readMemories(){
  return library((await awaitWithTimeout(chrome.storage.local.get(KEY),{timeoutMs:4000}))[KEY]);
}
export function updateMemories(change:(data:Library)=>void){
  return withPreferenceLock(KEY,async signal=>{
    const data=await readMemories();
    signal.throwIfAborted();
    change(data);
    await chrome.storage.local.set({[KEY]:library(data)});
  });
}
export function availableMemories(data:Library,group?:string) {
  return data.enabled?data.items.filter(item=>!item.group||item.group===group):[];
}

export function assertMemoryReferences(attachments: Attachment[], data: Library, group?: string) {
  const available = availableMemories(data,group);
  for (const item of attachments) {
    if (item.type !== 'document' || !item.memoryRef) continue;
    const ref = item.memoryRef;
    if (ref.version !== 1 || !available.some(m => m.id === ref.id && m.group === ref.group)) {
      throw new Error('记忆已关闭、移除或不属于当前分组，请移除引用后重试。');
    }
  }
}

export async function validateMemory(attachments: Attachment[], conversationId: string | undefined, signal: AbortSignal,
  storage = chrome.storage.local) {
  signal.throwIfAborted();
  const raw = await awaitWithTimeout(storage.get([KEY,CONVERSATION_ORGANIZATION_KEY]), {signal, timeoutMs:4000});
  signal.throwIfAborted();
  const group = normalizeConversationOrganization(raw[CONVERSATION_ORGANIZATION_KEY]).assignments[conversationId || ''];
  assertMemoryReferences(attachments, library(raw[KEY]), group);
}
