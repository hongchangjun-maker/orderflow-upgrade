"use client";

import { useCallback, useEffect, useReducer, useRef, type RefObject } from "react";
import { getSheet, type Product, type Sheet } from "../modules/live-client/order-sheet";
import { lastReceipt, readList, writeList, type Basket } from "./sheet-memory";

type Shopping = {
  sheet: Sheet | null;
  difference: number;
  favorites: Set<number>;
  cart: Basket;
  previous: Basket;
  receipt: string;
  error: string;
  notice: string;
};
const initial: Shopping = {
  sheet: null, difference: 0, cart: {}, favorites: new Set(), previous: {},
  receipt: "", error: "", notice: "",
};

type Action =
  | { type: "loaded"; sheet: Sheet; difference: number; saved?: Partial<Shopping> }
  | { type: "error"; message: string }
  | { type: "notice"; message: string }
  | { type: "quantity"; id: number; quantity: number }
  | { type: "star"; id: number }
  | { type: "restore" | "adjust" };

export function canFulfill(item: Product, quantity: number) {
  return quantity <= item.stock && quantity >= Math.max(item.minQty, 1) && quantity <= (item.maxQty || 999);
}

function rebuild(items: Product[], requested: Basket, allowShortages: boolean) {
  const basket: Basket = {};
  let adjusted = 0;
  for (const item of items) {
    if (!requested[item.id]) continue;
    const qty = Math.min(requested[item.id], item.maxQty || 999, allowShortages ? 999 : item.stock);
    if (qty >= Math.max(item.minQty, 1)) {
      basket[item.id] = qty;
      if (qty !== requested[item.id]) adjusted++;
    }
  }
  return { basket, adjusted, skipped: Object.keys(requested).length - Object.keys(basket).length };
}

function report(adjusted: number, skipped: number) {
  return [adjusted && `${adjusted}종 수량 조정`, skipped && `${skipped}종 제외`].filter(Boolean).join(" · ");
}

function reduce(state: Shopping, action: Action): Shopping {
  switch (action.type) {
    case "loaded": {
      const current = { ...state, ...action.saved };
      const { sheet, difference } = action;
      const { basket, adjusted, skipped } = rebuild(sheet.items, current.cart, true);
      const old = new Map(current.sheet?.items.map(product => [product.id, product]));
      const changed = sheet.items.filter(product => {
        const prior = old.get(product.id);
        const qty = basket[product.id];
        return qty && prior && (product.price !== prior.price || product.name !== prior.name ||
          product.unit !== prior.unit || canFulfill(product, qty) !== canFulfill(prior, qty));
      });
      const notice = adjusted || skipped ? `장바구니 변경 · ${report(adjusted, skipped)}. 주문 전에 확인해 주세요.`
        : changed.length ? `담은 상품 ${changed.length}종의 정보가 변경됐습니다. 수량과 금액을 확인해 주세요.`
        : action.saved && Object.keys(basket).length ? "이 기기에서 담던 상품을 불러왔습니다. 현재 가격과 수량을 확인해 주세요."
        : current.notice;
      return { ...current, sheet, difference, error: "", notice, cart: adjusted || skipped ? basket : current.cart };
    }
    case "restore": {
      const { basket, adjusted, skipped } = rebuild(state.sheet?.items ?? [], state.previous, false);
      const cart = { ...basket, ...state.cart };
      const added = Object.keys(cart).length - Object.keys(state.cart).length;
      return { ...state, cart, notice: `지난 주문에서 ${added}종 추가. 이미 담은 수량은 유지합니다. ${report(adjusted, skipped)}` };
    }
    case "adjust": {
      const { basket, adjusted, skipped } = rebuild(state.sheet?.items ?? [], state.cart, false);
      return { ...state, cart: basket, notice: `현재 재고에 맞췄습니다. ${report(adjusted, skipped)}` };
    }
    case "quantity": {
      const cart = { ...state.cart };
      if (action.quantity > 0) cart[action.id] = action.quantity;
      else delete cart[action.id];
      return { ...state, cart };
    }
    case "star": {
      const favorites = new Set(state.favorites);
      if (favorites.has(action.id)) favorites.delete(action.id);
      else favorites.add(action.id);
      return { ...state, favorites };
    }
    case "error": return { ...state, error: action.message };
    case "notice": return { ...state, notice: action.message };
  }
}

export function useShopping(token: string, inFlight: RefObject<boolean>) {
  const [state, dispatch] = useReducer(reduce, initial);
  const loadedToken = useRef("");
  const [reload, retry] = useReducer((v: number) => v + 1, 0);
  const { cart, favorites } = state;
  const ready = Boolean(state.sheet);
  useEffect(() => {
    if (ready && !inFlight.current) writeList(token, "basket", cart);
  }, [token, ready, cart, inFlight]);
  useEffect(() => {
    if (ready) writeList(token, "favorites", Object.fromEntries([...favorites].map(id => [id, 1])));
  }, [token, ready, favorites]);

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    let previous = "";
    let loadedAt = 0;
    async function refresh() {
      if (loading || document.hidden || inFlight.current || Date.now() - loadedAt < 3000) return;
      loading = true;
      try {
        const sheet = await getSheet(token, controller.signal);
        if (controller.signal.aborted || inFlight.current) return;
        loadedAt = Date.now();
        const snapshot = JSON.stringify({ ...sheet, serverTime: undefined });
        if (previous === snapshot) {
          dispatch({ type: "error", message: "" });
          return;
        }
        const saved = loadedToken.current !== token ? {
          cart: readList(token, "basket"),
          favorites: new Set(Object.keys(readList(token, "favorites")).map(Number)),
          previous: readList(token, "previous"), receipt: lastReceipt(token),
        } : undefined;
        loadedToken.current = token;
        const difference = sheet.serverTime ? sheet.serverTime - loadedAt : 0;
        dispatch({ type: "loaded", sheet, difference, saved });
        previous = snapshot;
      } catch (reason) {
        if (!controller.signal.aborted) dispatch({ type: "error", message: reason instanceof Error ? reason.message : "주문서를 불러오지 못했습니다." });
      } finally { loading = false; }
    }
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    // Spread catalog clients over a 6-second window even when the store opens on the hour.
    let timer: ReturnType<typeof setInterval> | undefined;
    const initialDelay = setTimeout(() => {
      void refresh();
      timer = setInterval(refresh, 30000);
    }, 24000 + Math.random() * 6000);
    return () => {
      controller.abort();
      clearTimeout(initialDelay);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [token, reload, inFlight]);
  const setQuantity = useCallback((id: number, quantity: number) => dispatch({ type: "quantity", id, quantity }), []);
  const toggleFavorite = useCallback((id: number) => dispatch({ type: "star", id }), []);
  return { ...state, retry, dispatch, setQuantity, toggleFavorite };
}
