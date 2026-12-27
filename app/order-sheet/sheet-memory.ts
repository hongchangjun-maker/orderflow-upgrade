// Only item IDs and quantities survive a browser restart. Receipt access stays in the tab.
export type Basket = Record<number, number>;
type OrderLink = { key: string; expires: number };
type Pending = OrderLink & { digest: string };
const day = 86_400_000;

function load(token: string, field: string, tab = false) {
  try {
    const store = tab ? sessionStorage : localStorage;
    const name = `of:sheet:${token}:${field}`;
    const value = JSON.parse(store.getItem(name) ?? "null");
    if (value && Number(value.expires) > Date.now()) return value;
    if (value) store.removeItem(name);
  } catch { /* Private browsing may disable storage. */ }
  return null;
}

function save(token: string, field: string, value: unknown, tab = false) {
  try {
    const store = tab ? sessionStorage : localStorage;
    const name = `of:sheet:${token}:${field}`;
    if (value) store.setItem(name, JSON.stringify(value));
    else store.removeItem(name);
  } catch { /* Checkout remains usable when storage is disabled. */ }
}

type List = "previous" | "basket" | "favorites";
export function readList(token: string, field: List): Basket {
  const value = load(token, field)?.items;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const items: Basket = {};
  for (const [id, quantity] of Object.entries(value)) {
    if (/^[1-9]\d{0,14}$/u.test(id) && typeof quantity === "number" &&
      Number.isSafeInteger(quantity) && quantity > 0 && quantity <= 999) {
      items[Number(id)] = quantity;
    }
  }
  return items;
}

export function writeList(token: string, field: List, items: Basket) {
  save(token, field, Object.keys(items).length ? {
    items, expires: Date.now() + day * (field === "basket" ? 1 : 30),
  } : null);
}

function validKey(value: unknown): value is string {
  return typeof value === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu.test(value);
}

export function lastReceipt(token: string): string {
  const data = load(token, "receipt", true);
  return validKey(data?.key) ? data.key : "";
}

export function pendingOrder(token: string): Pending | undefined {
  const data = load(token, "attempt", true);
  if (validKey(data?.key) && typeof data.digest === "string") return data;
}

export async function beginAttempt(token: string, fingerprint: string, proposedKey: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token + fingerprint));
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  const pending = pendingOrder(token);
  const key = pending?.digest === digest ? pending.key : proposedKey;
  save(token, "attempt", { key, digest, expires: Date.now() + day }, true);
  return key;
}

export function clearAttempt(token: string) {
  save(token, "attempt", null, true);
}

export function completeAttempt(token: string, key: string, requested: Basket) {
  if (!validKey(key)) throw new Error("주문 확인 링크를 읽지 못했습니다.");
  save(token, "receipt", { key, expires: Date.now() + day }, true);
  clearAttempt(token);
  writeList(token, "previous", requested);
  writeList(token, "basket", {});
}
