"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

export type Card = {
  id: string; name: string; url: string; revision: string;
  keys: { id: string; label: string }[];
};
const freshness = 60_000;
const login = "/login?next=/apis";
const endpoint = "/api/manage/api-cards";

function openChannel(name: string) {
  // 受限浏览器可能暴露了接口，但在创建频道时拒绝访问。
  try { return typeof BroadcastChannel === "function" ? new BroadcastChannel(name) : null; }
  catch { return null; }
}

export function errorMessage(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : "连接失败，请稍后重试";
}

// 仅在当前页面的根布局里保留列表和搜索词。密钥、编辑草稿和查看状态只属于各自的组件。
function useCardCache() {
  const [cards, setCards] = useState<Card[] | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const loadedAt = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const updates = useRef<BroadcastChannel | null>(null);

  const clear = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    loadedAt.current = 0;
    setCards(null);
    setQuery("");
    setError("");
  }, []);

  const request = useCallback(async <T,>(method: string, body?: unknown, signal?: AbortSignal): Promise<T> => {
    const response = await fetch(endpoint, {
      method, signal, cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    if (response.status === 401) {
      clear();
      if (window.location.pathname === "/apis") window.location.replace(login);
      throw new Error("请先登录");
    }
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "操作失败");
    return result;
  }, [clear]);

  const load = useCallback(() => {
    if (pending.current || (loadedAt.current && Date.now() - loadedAt.current < freshness)) return;
    const controller = new AbortController();
    pending.current = controller;
    request<{ cards: Card[] }>("GET", undefined, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        loadedAt.current = Date.now();
        setCards(result.cards);
        setError("");
      })
      .catch(error => {
        if (!controller.signal.aborted && !loadedAt.current) setError(errorMessage(error));
      })
      .finally(() => { if (pending.current === controller) pending.current = null; });
  }, [request]);

  const resume = useCallback(() => {
    if (!loadedAt.current || Date.now() - loadedAt.current >= freshness) return load();
    // 短时间切回浏览器时只确认会话，不重新查询数据库。
    void fetch("/api/auth/session", { cache: "no-store" })
      .then(async response => {
        if (response.status === 401 || (response.ok && !(await response.json())?.user)) {
          clear();
          if (window.location.pathname === "/apis") window.location.replace(login);
        }
      }).catch(() => {});
  }, [clear, load]);

  useEffect(() => {
    const auth = openChannel("next-auth");
    const changes = openChannel("start-web:api-cards");
    updates.current = changes;
    if (auth) auth.onmessage = ({ data }) => {
      if (data?.data?.trigger === "signout") {
        clear();
        if (window.location.pathname === "/apis") setError("已退出登录");
      }
    };
    if (changes) changes.onmessage = () => {
      pending.current?.abort();
      pending.current = null;
      loadedAt.current = 0;
      if (!document.hidden && window.location.pathname === "/apis") load();
    };
    window.addEventListener("pagehide", clear);
    return () => {
      auth?.close();
      changes?.close();
      updates.current = null;
      window.removeEventListener("pagehide", clear);
    };
  }, [clear, load]);

  function saved(id: string, card?: Card) {
    // 不能让写入前发出的后台读取覆盖刚刚保存的结果。
    pending.current?.abort();
    pending.current = null;
    setCards(current => {
      if (!current) return null;
      if (!card) return current.filter(item => item.id !== id);
      return current.some(item => item.id === id)
        ? current.map(item => item.id === id ? card : item)
        : [card, ...current];
    });
    if (card) setQuery("");
    updates.current?.postMessage("changed");
  }

  return { cards, query, setQuery, error, load, resume, request, saved };
}

const CacheContext = createContext<ReturnType<typeof useCardCache> | null>(null);

export function ApiCardCacheProvider({ children }: { children: ReactNode }) {
  const cache = useCardCache();
  return <CacheContext.Provider value={cache}>{children}</CacheContext.Provider>;
}

export function useApiCards() {
  const value = useContext(CacheContext);
  if (!value) throw new Error("Missing API card cache provider");
  return value;
}
