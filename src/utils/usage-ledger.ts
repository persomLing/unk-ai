import { withPreferenceLock } from './preference-lock.ts';
export interface Price { currency:string; input?:number; output?:number; cached?:number; image?:number }
export interface UsageRow {
  runId:string; requestId:string; at:number; purpose:string; model:string; status:string;
  turnId?:string;conversationId?:string;input?:number;output?:number;cached?:number;
  source:'provider'|'estimated'|'unknown';price?:Price;
}
export const LEDGER='requestUsageV1', RATES='modelRatesV1';
const currencies = new Set(['CNY', 'USD', 'EUR', 'HKD']);
const priceFields = ['input', 'output', 'cached', 'image'] as const;
const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
export function normalizePrice(value: unknown): Price | undefined {
  if (!value || typeof value !== 'object') return;
  const data = value as Record<string, unknown>;
  if (typeof data.currency !== 'string' || !currencies.has(data.currency)) return;
  const price: Price = { currency:data.currency };
  for (const key of priceFields) {
    if (data[key] === undefined) continue;
    if (!nonnegative(data[key]) || data[key] > 100000000) return;
    price[key] = data[key];
  }
  return price;
}
export function normalizeUsageRows(value: unknown): UsageRow[] {
  if (!Array.isArray(value)) return [];
  return value.filter((row: unknown): row is UsageRow => {
    if (!row || typeof row !== 'object') return false;
    const r = row as Record<string, unknown>;
    return ['runId','requestId','purpose','model'].every(key=>typeof r[key] === 'string')
      && nonnegative(r.at) && r.at < 8640000000000000
      && ['provider','estimated','unknown'].includes(String(r.source))
      && ['completed','failed','cancelled'].includes(String(r.status))
      && ['input','output','cached'].every(key=>r[key] === undefined || nonnegative(r[key]));
  }).slice(0,1500);
}
export function charge(row:UsageRow) {
  const p=normalizePrice(row.price);
  if(!p || row.status!=='completed')return;
  if(row.purpose==='image-generation')return p.image;
  if(!nonnegative(row.input) || !nonnegative(row.output) || p.input===undefined || p.output===undefined)return;
  const cached=Math.min(row.input,row.cached||0);
  return ((row.input-cached)*p.input+cached*(p.cached??p.input)+row.output*p.output)/1e6;
}
export function addUsage(rows:UsageRow[],row:UsageRow){
  return rows.some(old=>old.runId===row.runId&&old.requestId===row.requestId)?rows:[row,...rows].slice(0,1500);
}
export function groupUsage(rows:UsageRow[],mode:'day'|'turn'|'model'){
  const groups=new Map<string,{count:number;input:number;output:number;estimates:number;unknown:number;fees:Map<string,number>}>();
  for(const row of rows){
    const key=mode==='day'?new Date(row.at+8*3600000).toISOString().slice(0,10):mode==='model'?row.model:
      row.turnId?[row.conversationId,row.turnId].join(' / '):row.runId;
    const group=groups.get(key)??{count:0,input:0,output:0,estimates:0,unknown:0,fees:new Map<string,number>()};
    group.count++;
    group.input+=row.input??0;
    group.output+=row.output??0;
    if(row.source==='estimated')group.estimates++;
    const fee=charge(row),currency=row.price?.currency;
    if(fee!==undefined&&currency)group.fees.set(currency,(group.fees.get(currency)||0)+fee);
    else group.unknown++;
    groups.set(key,group);
  }
  return groups;
}
export function recordUsage(row:UsageRow){
  return withPreferenceLock(LEDGER,async signal=>{
    const raw=await chrome.storage.local.get([LEDGER,RATES]);
    const rows=normalizeUsageRows(raw[LEDGER]);
    const price=normalizePrice((raw[RATES] as Record<string,Price>|undefined)?.[row.model]);
    signal.throwIfAborted();
    const result=addUsage(rows,{...row,...(price?{price}:{})});
    if(result!==rows)await chrome.storage.local.set({[LEDGER]:result});
  });
}
