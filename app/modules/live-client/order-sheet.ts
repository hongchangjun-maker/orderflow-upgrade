import { liveRequest } from "./client";

export type Product = {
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

export type Quote = { amount: number; fee: number; point_used: number; total: number };
export type Profile = { authenticated: boolean; mobileMasked: string; mobile?: string; customerName?: string; pointBalance?: number; prepayBalance?: number };

const path = (token: string) => `/api/live-public/form/${token}`;
export const getSheet = (token: string, signal?: AbortSignal) => liveRequest<Sheet>(path(token), undefined, { signal });
export const getQuote = (token: string, input: unknown, signal: AbortSignal) => liveRequest<Quote>(`${path(token)}/quote`, input, { signal });
export const submitSheet = (token: string, input: unknown) => liveRequest<{ key: string }>(path(token), input);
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
