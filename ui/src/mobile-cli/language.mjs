import { setMessages, translate } from "../message-catalog.mjs";
import { localizeBackendMessage } from "../backend-message.mjs";

export const mobileLocale = (() => {
  if (typeof location === "undefined" || location.pathname !== "/") return "zh-CN";
  if (navigator.userAgent.endsWith(" CageMobile/1 CageLocale/ru")) return "ru";
  if (
    navigator.userAgent.endsWith(" CageMobile/1 CageLocale/en") ||
    navigator.userAgent.endsWith(" CageMobile/1 CageLocale/en-US") ||
    (typeof document !== "undefined" && /^en\b/i.test(navigator.language || ""))
  ) {
    return "en-US";
  }
  return "zh-CN";
})();

if (mobileLocale === "ru") {
  const [{ default: desktopRussian }, { default: mobileRussian }] = await Promise.all([
    import("../locales/ru.json", { with: { type: "json" } }),
    import("./ru.json", { with: { type: "json" } }),
  ]);
  setMessages({ ...desktopRussian, ...mobileRussian });
  if (typeof document !== "undefined") document.documentElement.lang = mobileLocale;
} else if (mobileLocale === "en-US") {
  const [{ default: desktopEnglish }, { default: mobileEnglish }] = await Promise.all([
    import("../locales/en-US.json", { with: { type: "json" } }),
    import("./en-US.json", { with: { type: "json" } }),
  ]);
  setMessages({ ...desktopEnglish, ...mobileEnglish });
  if (typeof document !== "undefined") document.documentElement.lang = mobileLocale;
}

export const mobileText = translate;

export function mobileBackendText(message) {
  return mobileLocale !== "zh-CN" ? localizeBackendMessage(message, mobileText) : message;
}
