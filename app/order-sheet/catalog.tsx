"use client";

import { memo, useMemo, useState } from "react";
import type { Product } from "../modules/live-client/order-sheet";

export const won = (value: number) => `${value.toLocaleString("ko-KR")}원`;

function photos(item: Product) {
  return [...new Set([...(item.imageUrls ?? []), item.image])].filter(
    (path): path is string => Boolean(path && /^\/(?:live-image\/[a-f\d]{32}|visuals\/products\/[a-z\d-]+\.webp)$/u.test(path)),
  );
}

export const Catalog = memo(function Catalog({ items, cart, setQuantity, favorites, toggleFavorite, addWait }: {
  items: Product[];
  cart: Record<number, number>;
  setQuantity: (id: number, quantity: number) => void;
  favorites: Set<number>;
  toggleFavorite: (id: number) => void;
  addWait: (id: number, qty: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [categoryFilter, setCategory] = useState("");
  const [hideSold, setHideSold] = useState(false);
  const [onlyStars, setOnlyStars] = useState(false);
  const [onlyCart, setOnlyCart] = useState(false);
  const categories = useMemo(() => [...new Set(items.map(item => item.category || "전체 상품"))], [items]);
  const activeCategory = categories.includes(categoryFilter) ? categoryFilter : "";
  const filtered = filter || activeCategory || hideSold || onlyStars || onlyCart;
  const groups = new Map<string, Product[]>();
  for (const item of items) {
    if (hideSold && item.stock < Math.max(item.minQty, 1)) continue;
    if (onlyStars && !favorites.has(item.id)) continue;
    if (onlyCart && !cart[item.id]) continue;
    if (!`${item.name} ${item.category} ${item.unit}`.normalize("NFKC").toLocaleLowerCase("ko-KR").includes(filter)) continue;
    const category = item.category || "전체 상품";
    if (activeCategory && category !== activeCategory) continue;
    const entries = groups.get(category) ?? [];
    entries.push(item);
    groups.set(category, entries);
  }
  const count = [...groups.values()].reduce((total, entries) => total + entries.length, 0);

  function search() {
    setFilter(query.trim().normalize("NFKC").toLocaleLowerCase("ko-KR"));
    setCollapsed(new Set());
  }

  return <section className="sheet-panel" aria-labelledby="sheet-catalog">
    <h2 id="sheet-catalog">상품 주문</h2>
    <p className="sheet-secondary">수량을 선택하세요. 재고는 주문 접수 시 다시 확인합니다.</p>
    <form className="sheet-search" role="search" onSubmit={(event) => { event.preventDefault(); search(); }}>
      <input type="search" aria-label="상품명 검색" placeholder="상품명 또는 카테고리" value={query} onChange={(event) => setQuery(event.target.value)} />
      <button type="submit">검색</button>
      <button type="button" onClick={() => {
        setQuery(""); setFilter(""); setCategory(""); setHideSold(false);
        setOnlyStars(false); setOnlyCart(false); setCollapsed(new Set());
      }}>전체</button>
    </form>
    <select aria-label="상품 분류" value={activeCategory} onChange={event => { setCategory(event.target.value); setCollapsed(new Set()); }}>
      <option value="">모든 카테고리</option>
      {categories.map(category => <option key={category} value={category}>{category}</option>)}
    </select>
    <div className="sheet-filters">
      <button type="button" aria-pressed={hideSold} onClick={() => setHideSold(!hideSold)}>품절 숨기기</button>
      <button type="button" aria-pressed={onlyStars} onClick={() => { setOnlyStars(!onlyStars); setCollapsed(new Set()); }}>즐겨찾기</button>
      <button type="button" aria-pressed={onlyCart} onClick={() => { setOnlyCart(!onlyCart); setCollapsed(new Set()); }}>담은 상품</button>
    </div>
    <div className="sheet-catalog-tools">
      <p role="status">{filtered ? "검색 결과 " : "전체 상품 "}{count}개</p>
      {groups.size > 0 && <div>
        <button type="button" onClick={() => setCollapsed(new Set())}>모두 펼치기</button>
        <button type="button" onClick={() => setCollapsed(new Set(groups.keys()))}>모두 접기</button>
      </div>}
    </div>
    {count === 0 && <p>표시할 상품이 없습니다.</p>}
    {[...groups].map(([category, entries], index) => <div className="sheet-group" key={category}>
      <h3><button
        type="button"
        aria-expanded={!collapsed.has(category)}
        aria-controls={`sheet-group-${index}`}
        onClick={() => setCollapsed((current) => {
          const next = new Set(current);
          if (next.has(category)) next.delete(category);
          else next.add(category);
          return next;
        })}
      >{category}<span>{entries.length}개 <span aria-hidden="true">{collapsed.has(category) ? "＋" : "−"}</span></span></button></h3>
      <ul id={`sheet-group-${index}`} hidden={collapsed.has(category)}>
        {!collapsed.has(category) && entries.map((item) => {
          const images = photos(item);
          const quantity = cart[item.id] ?? 0;
          const max = Math.min(item.stock, item.maxQty || 999, 999);
          const min = Math.max(1, item.minQty);
          const unavailable = max < min;
          return <li key={item.id} className="sheet-product">
            {images[0] && <img src={images[0]} alt="" width="64" height="64" loading="lazy" />}
            <div className="sheet-product-info">
              <div className="sheet-item-heading">
                <p>{item.name}</p>
                <button className="sheet-star" type="button" aria-pressed={favorites.has(item.id)} aria-label={`${item.name} 즐겨찾기`} onClick={() => toggleFavorite(item.id)}>{favorites.has(item.id) ? "★" : "☆"}</button>
              </div>
              <span className="sheet-secondary">{item.unit}</span>{" "}
              <strong>{won(item.price)}</strong>
              {item.stockVisible && !unavailable && <small className="sheet-stock">{item.stock.toLocaleString("ko-KR")}개 남음</small>}
              {!unavailable && (min > 1 || item.maxQty > 0) && <small className="sheet-limits">{[min > 1 && `최소 ${min}개`, item.maxQty > 0 && `최대 ${item.maxQty}개`].filter(Boolean).join(" · ")}</small>}
              {(item.description || Boolean(item.facts?.length) || images.length > 1) && <details>
                <summary>상품 상세</summary>
                {item.description && <p>{item.description}</p>}
                {item.facts?.map((fact) => <p key={fact.label}>{fact.label} · {fact.value}</p>)}
                {images.slice(1).map((image) => <img key={image} src={image} alt={item.name} width="64" height="64" loading="lazy" />)}
              </details>}
            </div>
            {unavailable ? <div className="sheet-wait">
              <span className="sheet-sold">품절</span>
              <button type="button" aria-label={`${item.name} ${quantity ? "담기 취소" : "대기 담기"}`} onClick={() => quantity ? setQuantity(item.id, 0) : addWait(item.id, min)}>{quantity ? "담기 취소" : "대기 담기"}</button>
            </div> : <div className="sheet-quantity">
              <button type="button" disabled={!quantity} aria-label={`${item.name} 수량 빼기`} onClick={() => setQuantity(item.id, quantity <= min ? 0 : quantity - 1)}>−</button>
              <input type="number" min="0" max={max} inputMode="numeric" aria-label={`${item.name} 수량`} value={quantity || ""} placeholder="0" onChange={(event) => {
                const value = Math.floor(Number(event.target.value));
                setQuantity(item.id, value > 0 ? Math.min(value, max) : 0);
              }} onBlur={() => { if (quantity > 0 && quantity < min) setQuantity(item.id, min); }} />
              <button type="button" disabled={quantity >= max} aria-label={`${item.name} 수량 더하기`} onClick={() => setQuantity(item.id, Math.min(max, Math.max(min, quantity + 1)))}>+</button>
            </div>}
          </li>;
        })}
      </ul>
    </div>)}
  </section>;
});
