// 企业策略和隐私窗口可能在读取 window.localStorage 本身时抛出 SecurityError。
export function readPreference(key: string) {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

export function savePreference(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
    return true;
  } catch { return false; }
}
