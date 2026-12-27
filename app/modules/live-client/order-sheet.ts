import { liveRequest } from "./client";

export type Product = {
  stockVisible?: boolean;
  id: number;
  name: string;
  category: string;
  unit: string;
  price: number;
  stock: number;
  image?: string;
  imageUrls?: string[];
  description: string;
  minQty: number;
  maxQty: number;
  facts?: { label: string; value: string }[];
};

export type Sheet = {
  revision?: number;
  openAt?: number;
  closeAt?: number;
  serverTime?: number;
  paused?: boolean;
  title: string;
  shopName: string;
  notice: string;
  paymentGuide: string;
  minOrderAmount: number;
  deliveryOptions: string[];
  paymentOptions: { value: string; label: string }[];
  options: { usePickupTime: boolean; pickupTimes: string[]; cashReceipt: boolean; present: boolean; pointEnabled: boolean };
  items: Product[];
};

export type Quote = { amount: number; fee: number; point_used: number; total: number; excluded?: string[]; waitOnly?: boolean };
export type Profile = { authenticated: boolean; mobileMasked: string; mobile?: string; customerName?: string; pointBalance?: number; prepayBalance?: number };

const path = (token: string) => `/api/live-public/form/${token}`;
export const recoverSheet = (token:string,idempotencyKey:string) => liveRequest<{key?:string,position?:number,error?:string,pending?:boolean}>(path(token)+"/recover",{idempotencyKey});
let previous: {token:string; sheet:Sheet; checked:number}|undefined;
export async function getSheet(token:string,signal?:AbortSignal){
  const last=previous?.token===token&&Date.now()-previous.checked<120000?previous:undefined;
  const reply=await readWithBackoff<Sheet|{inventory:[number,number][];serverTime:number}>(path(token)+(last?.sheet.revision?"?revision="+last.sheet.revision:""),undefined,signal);
  if("inventory" in reply){
    if(!last)throw Error("상품 정보를 다시 불러와 주세요.");
    const stock=new Map(reply.inventory);
    const next={...last.sheet,serverTime:reply.serverTime,items:last.sheet.items.map(item=>({...item,stock:stock.get(item.id)??0}))};
    if(!signal?.aborted)previous={...last,sheet:next};
    return next;
  }
  if(!signal?.aborted)previous={token,sheet:reply,checked:Date.now()};
  return reply;
}
const transient=(error:unknown)=>error instanceof TypeError || error instanceof SyntaxError ||
  (error instanceof Error && ('status' in error && Number(error.status)>=500 || /주문이 몰려/.test(error.message)));
async function readWithBackoff<T>(url:string,input:unknown,signal?:AbortSignal){
  for(let retry=0;;retry++) {
    signal?.throwIfAborted();
    try{return await liveRequest<T>(url,input,{signal});}
    catch(e){
      if(signal?.aborted||retry>=4||!transient(e))throw e;
      await new Promise(resolve=>setTimeout(resolve,(1200+Math.random()*2000)*2**retry));
    }
  }
}
export const getQuote=(token:string,input:unknown,signal:AbortSignal)=>readWithBackoff<Quote>(path(token)+"/quote",input,signal);
export async function submitSheet(token:string,input:unknown,onPosition?:(position:number)=>void){
  const id=(input as {idempotencyKey:string}).idempotencyKey;
  let delay=400;
  let accepted=false;
  let previousPosition=-1;
  let stalled=0;
  for(let turn=0;turn<160;turn++){
    try{
      const state=accepted ? await recoverSheet(token,id) : await liveRequest<{key?:string,pending?:boolean,error?:string,position?:number}>(path(token)+"/enqueue",input);
      if(state.key)return {key:state.key};
      if(state.error)throw new Error(state.error);
      if(state.pending){
        accepted=true;
        if(state.position){
          onPosition?.(state.position);
          // Space out the tail, then shorten the interval as the head approaches.
          stalled=state.position===previousPosition ? stalled+1 : 0;
          previousPosition=state.position;
          delay=Math.min(6400,Math.max(420,state.position*13,stalled*750));
        }
      }
    }catch(error){
      if(!transient(error))throw error;
      if(!accepted){
        const result=await recoverSheet(token,id).catch(()=>undefined);
        if(result?.key)return {key:result.key};
        if(result?.error)throw new Error(result.error);
        accepted=Boolean(result?.pending);
      }
    }
    await new Promise(resolve=>setTimeout(resolve,delay*(1+Math.random()*0.65)));
    delay=Math.min(6000,delay*1.55);
  }
  throw new Error("처리 대기 중입니다. 같은 화면에서 접수 여부를 확인해 주세요.");
}
export const sheetProfile = (token: string, pin?: string) => liveRequest<Profile>(`/api/live-public/customer/${encodeURIComponent(token)}`, pin === undefined ? undefined : { last4: pin });

export async function openTestOrderSheet() {
  const response = await fetch("/api/test-session?entry=order-sheet", {
    method: "POST",
    headers: { "x-orderflow-request": "1" },
    cache: "no-store",
  });
  const result = await response.json() as { next?: string; error?: { message?: string } };
  if (!response.ok || !result.next || !/^\/order-sheet\/[a-f\d]{32}$/u.test(result.next)) {
    throw new Error(result.error?.message ?? "테스트 주문서를 준비하지 못했습니다.");
  }
  return result.next;
}
