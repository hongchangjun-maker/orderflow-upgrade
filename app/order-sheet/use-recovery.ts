"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { recoverSheet } from "../modules/live-client/order-sheet";
import { clearAttempt, completeAttempt, pendingOrder, readList } from "./sheet-memory";

export function useRecovery(token: string, submitting: boolean, onRejection: () => void) {
  const [status, setStatus] = useState("");
  const [unresolved, setUnresolved] = useState(false);
  const [queued, setQueued] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const checking = useRef(false);
  const recover = useCallback(async (duringSubmit = false) => {
    const attempt = pendingOrder(token);
    if (!attempt || checking.current) return;
    checking.current = true;
    setBusy(true);
    if (!duringSubmit) {
      setStatus(previous => previous || "직전 주문의 접수 여부를 확인하고 있습니다.");
      setUnresolved(true);
    }
    try {
      const result = await recoverSheet(token, attempt.key);
      if (!active.current || pendingOrder(token)?.key !== attempt.key) return;
      if (result.key) {
        completeAttempt(token, result.key, readList(token, "basket"));
        window.location.replace(`/receipt/${result.key}`);
        return;
      }
      if ("error" in result && typeof result.error === "string" && result.error) {
        setQueued(false);
        clearAttempt(token);
        onRejection();
        setStatus(result.error);
        setUnresolved(false);
        return;
      }
      if (typeof result.position === "number") {
        setQueued(true);
        setStatus(result.position > 0 ? `현재 대기 순번 ${result.position}번입니다. 접수되면 자동으로 이동합니다.` : "요청을 처리하고 있습니다. 접수되면 자동으로 이동합니다.");
      }
      else if (!duringSubmit) setStatus("직전 주문의 접수가 확인되지 않았습니다. 입력한 정보가 같으면 다시 제출해도 같은 요청으로 처리됩니다.");
    } catch {
      if (active.current && !duringSubmit) setStatus("직전 주문을 확인하지 못했습니다. 접수 여부를 다시 확인해 주세요.");
    } finally {
      checking.current = false;
      if (active.current) setBusy(false);
    }
  }, [token, onRejection]);

  useEffect(() => {
    active.current = true;
    const timer = setTimeout(() => void recover(), 0);
    return () => { active.current = false; clearTimeout(timer); };
  }, [recover]);
  useEffect(() => {
    // submitSheet owns live updates until it settles. Only a restored tab
    // needs its own polling loop.
    if (submitting || !queued) return;
    const timer = setInterval(() => {
      if (!document.hidden) void recover(submitting);
    }, 6000 + Math.random() * 3000);
    const resume = () => { if (!document.hidden) void recover(submitting); };
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [submitting, queued, recover]);
  return {
    status, unresolved, recover, blocked: busy || queued,
    progress: (position:number) => setStatus(`현재 대기 순번 ${position}번입니다. 접수되면 자동으로 이동합니다.`),
    reset: () => { setStatus(""); setUnresolved(false); setQueued(false); },
  };
}
