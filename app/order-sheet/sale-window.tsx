"use client";

import { useEffect, useState } from "react";
import type { Sheet } from "../modules/live-client/order-sheet";

export type Phase = "open" | "soon" | "paused" | "closed";
function phaseAt(sheet: Sheet | null, now: number): Phase {
  if (sheet?.closeAt && now >= sheet.closeAt) return "closed";
  if (sheet?.paused) return "paused";
  return sheet?.openAt && now < sheet.openAt ? "soon" : "open";
}
export function useSaleWindow(sheet: Sheet | null, difference: number) {
  const [clock, setClock] = useState(0);
  const phase = phaseAt(sheet, Math.max(clock, sheet?.serverTime ?? 0));
  useEffect(() => {
    const edge = phase === "soon" ? sheet?.openAt : sheet?.closeAt;
    if (!edge || phase === "closed") return;
    const tick = () => setClock(Date.now() + difference);
    const timer = setTimeout(tick, Math.max(0, Math.min(edge - Date.now() - difference + 10, 2_000_000_000)));
    document.addEventListener("visibilitychange", tick);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", tick); };
  }, [clock, phase, sheet?.openAt, sheet?.closeAt, difference]);
  return phase;
}

function countdown(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(v => String(v).padStart(2, "0")).join(":");
}

export function SaleNotice({ sheet, phase, difference }: { sheet: Sheet; phase: Phase; difference: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (phase !== "soon") return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [phase]);
  if (phase === "open") return null;
  return <section className="sheet-window">
    {phase === "soon" && sheet.openAt ? <>
      <p>주문 시작까지 <strong role="timer">{countdown(sheet.openAt - now - difference)}</strong></p>
      <p>미리 담고 배송지를 입력할 수 있습니다. 재고는 주문이 접수될 때 확정됩니다.</p>
    </> : <strong>{phase === "closed" ? "주문이 마감되었습니다." : "판매자가 주문을 잠시 중지했습니다. 재개되면 자동으로 갱신됩니다."}</strong>}
  </section>;
}
