export type Address = { name: string; mobile: string; postal: string; address: string; detail: string };

type SavedAddress = { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer; expiresAt: number };
const storeName = "addresses";

function addressStorage<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("orderflow-order-sheet", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(storeName);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const database = open.result;
      const transaction = database.transaction(storeName, mode);
      const request = action(transaction.objectStore(storeName));
      transaction.oncomplete = () => { database.close(); resolve(request.result); };
      transaction.onabort = () => { database.close(); reject(transaction.error); };
    };
  });
}

export async function recallSheetAddress(token: string): Promise<Address | null> {
  const saved = await addressStorage<SavedAddress | undefined>("readonly", (store) => store.get(token));
  if (!saved) return null;
  if (saved.expiresAt < Date.now()) {
    await forgetSheetAddress(token);
    return null;
  }
  const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: saved.iv }, saved.key, saved.ciphertext);
  return JSON.parse(new TextDecoder().decode(bytes)) as Address;
}

export async function rememberSheetAddress(token: string, value: Address) {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(value)));
  await addressStorage("readwrite", (store) => store.put({ key, iv, ciphertext, expiresAt: Date.now() + 30 * 86_400_000 }, token));
}

export async function forgetSheetAddress(token: string) {
  await addressStorage("readwrite", (store) => store.delete(token));
}
