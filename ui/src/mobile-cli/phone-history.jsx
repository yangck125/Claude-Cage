import { mobileLocale, mobileText } from "./language.mjs";
import React, { useEffect, useRef, useState } from "react";
import { ArrowLeft, Globe2, History, RefreshCw, Search, Trash2 } from "lucide-react";
import { InlineSelect } from "./inline-select";
import { browserRequest } from "./transport.mjs";
import { cleanDisplayURL } from "../browser-omnibox.mjs";

function formatTime(timestamp) {
  if (!timestamp) return "";
  try {
    return new Intl.DateTimeFormat(mobileLocale === "ru" ? mobileLocale : undefined, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(timestamp));
  } catch {
    return "";
  }
}

export function PhoneHistory({ navigate, onClose }) {
  const [items, setItems] = useState(null);
  const [query, setQuery] = useState("");
  const [listing, setListing] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const [clearing, setClearing] = useState(false);
  const [range, setRange] = useState("hour");
  const back = useRef(null);
  const listRequest = useRef(null);
  const mutationRequest = useRef(null);
  const openingRef = useRef(false);
  const queryRef = useRef(query);
  queryRef.current = query;
  const live = useRef(true);
  const actionBusy = mutating || opening;
  const busy = listing || actionBusy;

  const fetchList = async (searchQuery = queryRef.current) => {
    if (mutationRequest.current || openingRef.current) return;
    if (listRequest.current) {
      listRequest.current.abort();
      listRequest.current = null;
    }
    const controller = new AbortController();
    listRequest.current = controller;
    setListing(true);
    setError("");
    try {
      const next = await browserRequest("/history", {
        body: { mode: "list", query: searchQuery.trim(), limit: 120 },
        signal: controller.signal,
      });
      if (controller.signal.aborted || !live.current) return;
      if (!Array.isArray(next?.items)) throw new Error(mobileText("电脑返回的浏览历史格式无效，请更新电脑端 Cage。"));
      setItems(next.items);
    } catch (e) {
      if (controller.signal.aborted || !live.current) return;
      const unsupported = e.status === 404 || e.status === 405 || e instanceof SyntaxError;
      setError(unsupported ? mobileText("这台电脑尚不支持浏览历史，请更新电脑端 Cage。") : e.message);
    } finally {
      if (listRequest.current === controller) {
        listRequest.current = null;
        if (live.current) setListing(false);
      }
    }
  };

  const mutate = async (payload) => {
    if (mutationRequest.current || openingRef.current) return;
    if (listRequest.current) {
      listRequest.current.abort();
      listRequest.current = null;
      setListing(false);
    }
    const controller = new AbortController();
    mutationRequest.current = controller;
    setMutating(true);
    setError("");
    try {
      await browserRequest("/history", { body: payload, signal: controller.signal });
      if (controller.signal.aborted || !live.current) return;
      setClearing(false);
      const reloaded = await browserRequest("/history", {
        body: { mode: "list", query: queryRef.current.trim(), limit: 120 },
        signal: controller.signal,
      });
      if (!controller.signal.aborted && live.current && Array.isArray(reloaded?.items)) setItems(reloaded.items);
    } catch (e) {
      if (controller.signal.aborted || !live.current) return;
      const unsupported = e.status === 404 || e.status === 405 || e instanceof SyntaxError;
      setError(unsupported ? mobileText("这台电脑尚不支持浏览历史，请更新电脑端 Cage。") : e.message);
    } finally {
      if (mutationRequest.current === controller) {
        mutationRequest.current = null;
        if (live.current) setMutating(false);
      }
    }
  };

  useEffect(() => {
    live.current = true;
    back.current?.focus({ preventScroll: true });
    return () => {
      live.current = false;
      listRequest.current?.abort();
      listRequest.current = null;
      mutationRequest.current?.abort();
      mutationRequest.current = null;
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => { void fetchList(query); }, query ? 160 : 0);
    return () => clearTimeout(timer);
  }, [query]);

  const open = async (url) => {
    if (busy || mutationRequest.current || openingRef.current) return;
    if (listRequest.current) {
      listRequest.current.abort();
      listRequest.current = null;
      setListing(false);
    }
    openingRef.current = true;
    setOpening(true);
    setError("");
    try {
      if (await navigate(url)) {
        if (live.current) onClose();
      } else if (live.current) {
        setError(mobileText("网页暂未打开，请查看远程连接。"));
      }
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      openingRef.current = false;
      if (live.current) setOpening(false);
    }
  };

  const remove = async (url) => {
    await mutate({ mode: "delete", url });
  };

  const clear = async () => {
    await mutate({ mode: "clear", range });
  };

  return (
    <section className="phone-favorites phone-history" aria-label={mobileText("浏览历史")}>
      <div className="bookmark-heading">
        <button className="icon-button" type="button" ref={back} aria-label={mobileText("返回网页")} onClick={onClose}>
          <ArrowLeft size={18} />
        </button>
        <h2>{mobileText("浏览历史")}</h2>
        <button
          className="icon-button"
          type="button"
          disabled={busy || !items?.length}
          aria-label={mobileText("清除浏览历史")}
          onClick={() => setClearing(value => !value)}
        >
          <Trash2 size={17} />
        </button>
        <button
          className="icon-button"
          type="button"
          disabled={busy}
          aria-label={mobileText("刷新浏览历史")}
          onClick={() => void fetchList(queryRef.current)}
        >
          <RefreshCw size={18} />
        </button>
      </div>
      <label className="phone-history-search">
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          aria-label={mobileText("搜索浏览历史")}
          placeholder={mobileText("搜索网址或标题")}
          value={query}
          disabled={actionBusy}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {clearing && (
        <div className="phone-history-clear">
          <InlineSelect
            label={mobileText("清除范围")}
            value={range}
            disabled={busy}
            onChange={setRange}
            options={[
              { value: "hour", label: mobileText("最近 1 小时") },
              { value: "day", label: mobileText("最近 24 小时") },
              { value: "week", label: mobileText("最近 7 天") },
              { value: "all", label: mobileText("全部历史") },
            ]}
          />
          <div className="bookmark-save-actions">
            <button className="action" type="button" disabled={busy} onClick={() => setClearing(false)}>{mobileText("取消")}</button>
            <button className="action danger" type="button" disabled={busy} onClick={clear}>{mobileText("清除")}</button>
          </div>
        </div>
      )}
      {error && <p className="notice" role="alert">{error}</p>}
      {items === null && !error && <p className="nav-note" role="status">{mobileText("正在读取浏览历史…")}</p>}
      {items && items.length === 0 && !error && (
        <p className="nav-note">{query.trim() ? mobileText("没有匹配的历史记录。") : mobileText("还没有浏览历史。")}</p>
      )}
      {items && items.length > 0 && (
        <ul className="phone-bookmarks">
          {items.map((item) => (
            <li key={`${item.id}-${item.url}`}>
              <button className="bookmark-open" type="button" disabled={busy} onClick={() => open(item.url)}>
                <Globe2 size={16} />
                <span>
                  <strong>{item.title || cleanDisplayURL(item.url)}</strong>
                  <small>{cleanDisplayURL(item.url)}{item.lastVisitTime ? ` · ${formatTime(item.lastVisitTime)}` : ""}</small>
                </span>
              </button>
              <button
                className="icon-button"
                type="button"
                disabled={busy}
                aria-label={mobileText("删除历史 {0}", item.title || item.url)}
                onClick={() => remove(item.url)}
              >
                <Trash2 size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
