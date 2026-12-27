import { liveRequest } from "./client";

export interface DeskProduct {
  id: number;
  revision: number;
  name: string;
  unit: string;
  category: string;
  price: number;
  stock: number;
  sold: number;
  waiting: number;
}
export type CatalogRow = Pick<DeskProduct, "name" | "category" | "unit" | "stock" | "price"> &
  Partial<Pick<DeskProduct, "id" | "revision">>;
export interface DeskOrder {
  key: string;
  no: number;
  name: string;
  mobile: string;
  address: string;
  amount: number;
  paid: boolean;
  status: string;
  worker: string;
  packed: boolean;
  payer: string;
}
export interface DeskData {
  forms: {id: number; title: string}[];
  formId: number;
  revision: number;
  url: string;
  title: string;
  paused: boolean;
  active: boolean;
  openAt: string;
  closeAt: string;
  items: DeskProduct[];
  orders: DeskOrder[];
  waiting: {id: number; itemId: number; name: string; mobile: string; item: string; qty: number}[];
  pending: number;
  errors: number;
}
export type DeskAction =
  | {action: "pause" | "close" | "resume"}
  | {action: "stock"; id: number; add: number}
  | {action: "schedule"; openAt: string; closeAt: string}
  | {action: "catalog"; items: CatalogRow[]}
  | {action: "pack"; key: string; worker: string; packed: boolean}
  | {action: "paid"; keys: string[]}
  | {action: "resolve"; id: number};

export type SubmitAction = (request: DeskAction, confirmation?: string) => Promise<boolean>;
export type PackLine = {seqno: number; iname: string; qty: number; unit: string};
const path = "/api/replica/market-desk";
export async function deskData(id?: number, signal?: AbortSignal) {
  for(let retry=0;;retry++){
    signal?.throwIfAborted();
    try { return await liveRequest<DeskData>(id ? path + "?formId=" + id : path, undefined, {signal}); }
    catch(error){
      if(signal?.aborted || retry>=3 || !(error instanceof TypeError || (error instanceof Error && "status" in error && Number(error.status)>=500)))throw error;
      await new Promise(resolve=>setTimeout(resolve,(1100+Math.random()*900)*2**retry));
    }
  }
}
export function deskChange({formId, revision}: DeskData, change: DeskAction) {
  return liveRequest<unknown>(path, {formId, revision, ...change});
}
export async function packingList(key: string, signal: AbortSignal) {
  const data = await liveRequest<{items: PackLine[]}>("/api/replica/orders/detail", {ocodekey: key}, {signal});
  return data.items;
}
export function shareURL(path: string) {
  const url = new URL(path, window.location.origin);
  if (url.origin !== window.location.origin || !/^\/order-sheet\/[a-f0-9]{32}$/iu.test(url.pathname)) {
    throw new Error("소비자 주문서 주소를 확인해 주세요.");
  }
  return url.href;
}
export function copyAddress(path: string) {
  return navigator.clipboard.writeText(shareURL(path));
}
