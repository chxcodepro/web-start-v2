"""Local MCP for ModelPort -> Web Start. No API key is an MCP argument or result."""
import concurrent.futures
import ctypes as ct
import json
import os
import re
import sys
import tomllib
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

SOURCE = "https://start.xxwee.com/api/mcp"
MAX = 2_000_000


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(url, headers, body=None, timeout=15):
    if not url.startswith("https://"):
        raise ValueError()
    payload = None if body is None else json.dumps(body, ensure_ascii=False).encode()
    if payload is not None:
        headers = {**headers, "Content-Type": "application/json"}
    req = urllib.request.Request(url, payload, headers)
    client = urllib.request.build_opener(NoRedirect(), urllib.request.ProxyHandler({}))
    with client.open(req, timeout=timeout) as response:
        data = response.read(MAX + 1)
        if len(data) > MAX:
            raise ValueError()
        return json.loads(data)


def destination():
    root = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex")
    config = tomllib.loads((root / "config.toml").read_text(encoding="utf-8-sig"))
    server = config["mcp_servers"]["start-web"]
    if server["url"].rstrip("/") != SOURCE:
        raise ValueError()
    headers = {k.lower(): v for k, v in server.get("http_headers", {}).items()}
    auth = headers.get("authorization") or "Bearer " + os.getenv(server.get("bearer_token_env_var",""),"")
    if not re.fullmatch(r"Bearer \S+", auth, re.I):
        raise ValueError()
    return {"Authorization": auth}


def read_accounts():
    root = Path(os.environ["MODELPORT_DATA"])
    settings = json.loads((root / "settings.json").read_bytes())
    raw = (root / "vault.bin").read_bytes()

    class Blob(ct.Structure):
        _fields_ = [("size", ct.c_uint32), ("data", ct.c_void_p)]

    buf = ct.create_string_buffer(raw)
    src = Blob(len(raw), ct.addressof(buf))
    dst = Blob()
    if not ct.windll.crypt32.CryptUnprotectData(ct.byref(src), None, None, None, None, 1, ct.byref(dst)):
        raise ValueError()
    try:
        vault = json.loads(ct.string_at(dst.data, dst.size))
    finally:
        ct.memset(dst.data, 0, dst.size)
        ct.windll.kernel32.LocalFree(ct.c_void_p(dst.data))
    return active_accounts(settings, vault)


def active_accounts(settings, vault):
    rows = []
    for k, account in {**vault.get("imported", {}), **vault.get("manual", {})}.items():
        options = settings["channels"].get(k, {})
        if k in settings.get("archived", []) or options.get("enabled") is not True:
            continue
        site = account["site_url"].rstrip("/")
        url = urllib.parse.urlsplit(site)
        if url.scheme != "https" or not url.hostname or url.username or url.password or url.query or url.fragment:
            raise ValueError()
        rows.append((site, account, vault.get("sessions", {}).get(k, {}), options.get("ua") or "ModelPort/1.0"))
    return rows


def read_channel(row):
    site, account, session, ua = row
    sub = account["site_type"] == "sub2api"
    emrank = account["site_type"] == "emrank"
    headers = {"User-Agent": ua, "Accept": "application/json"}
    info = account.get("account_info", {})
    management = session.get("access_token") or info.get("access_token")
    reserved = {management, info.get("access_token"), session.get("refresh_token"), account.get("session"),
                (account.get("sub2apiAuth") or {}).get("refreshToken")}
    keys = []
    skipped = 0

    def add(value, prefix=False):
        nonlocal skipped
        if not isinstance(value, str) or not re.fullmatch(r"[^\s*]{8,8192}", value) or value in reserved:
            skipped += 1
            return
        value = "sk-" + value if prefix and not value.startswith("sk-") else value
        if value not in keys and value not in reserved:
            keys.append(value)

    def fetch(path, body=None):
        result = request(site + path, headers, body)
        if not isinstance(result, dict) or result.get("success") is False or result.get("error") or result.get("code") not in (0, 200, None, "0", "200"):
            raise ValueError()
        return result if emrank else result["data"]

    direct = session.get("direct")
    if direct or account["site_type"] == "manual":
        add(direct or account.get("token"))
    elif emrank:
        if site != "https://emrank.tech" or not account.get("session"):
            raise ValueError()
        headers.update({"Cookie": account["session"], "Origin": site})
        for page in range(1, 21):
            data = fetch(f"/api/access-keys?page={page}&page_size=50")
            ids = [item["id"] for item in data["data"] if item.get("can_copy")]
            if ids:
                values = fetch("/api/access-keys/secrets", {"ids": ids})["data"]
                for item in values:
                    if item.get("id") in ids:
                        add(item.get("secret"))
            if page*50 >= int(data["total"]) or not data["data"]:
                break
    else:
        if not management:
            raise ValueError()
        headers["Authorization"] = "Bearer " + management
        if not sub:
            headers["New-Api-User"] = str(info["id"])
        visited = set()
        for page in range(1, 31):
            path = f"/api/v1/keys?page={page}&page_size=100" if sub else f"/api/token/?p={page}&page_size=100&size=100"
            data = fetch(path)
            items = data if isinstance(data, list) else data.get("items", data.get("data"))
            if not isinstance(items,list):
                raise ValueError()
            old = len(visited)
            for item in items:
                item_id = int(item["id"])
                if item_id in visited:
                    continue
                visited.add(item_id)
                token = item.get("key") or ""
                if not sub and (not token or "*" in token):
                    try:
                        token = fetch(f"/api/token/{item_id}/key", {})["key"]
                    except Exception:
                        skipped += 1
                        continue
                add(token, prefix=not sub)
            if isinstance(data,list) or len(visited) >= int(data.get("total",data.get("total_count",len(visited)))):
                break
            if len(visited) == old:
                skipped += 1
                break
    return keys, skipped


def scan(row):
    site, account, _, _ = row
    host = urllib.parse.urlsplit(site).hostname
    try:
        keys, skipped = read_channel(row)
        if len(keys) > 50:
            return {"host":host,"status":"capacity"}, None
        result = {"host":host,"status":"ready" if keys else "no_readable_key","readable":len(keys),"skipped":skipped}
        entry = {"name":(account.get("site_name") or host).strip()[:80] or host,"url":site,"keys":keys}
        return result, entry if keys else None
    except urllib.error.HTTPError as exc:
        return {"host":host,"status":f"http_{exc.code}"}, None
    except Exception:
        return {"host":host,"status":"unavailable"}, None


def transfer(commit=False, hosts=None):
    rows = read_accounts()
    if hosts:
        selected = {host.lower() for host in hosts}
        rows = [r for r in rows if urllib.parse.urlsplit(r[0]).hostname in selected]
        if {urllib.parse.urlsplit(r[0]).hostname for r in rows} != selected:
            raise ValueError()
    auth = destination() if commit else None
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        checked = list(pool.map(scan,rows))
    queued = [(r,e) for r,e in checked if e]
    if commit:
        for start in range(0,len(queued),8):
            chunk = queued[start:start+8]
            try:
                response = request(SOURCE+"/import-keys",auth,{"channels":[e for _,e in chunk]},timeout=65)
                results = response["results"]
                if len(results) != len(chunk):
                    raise ValueError()
                for i,(report,_) in enumerate(chunk):
                    line = results[i]
                    if line["position"] != i or line["status"] not in ("ok","capacity","ambiguous","conflict_or_error"):
                        raise ValueError()
                    report["status"] = line["status"]
                    for k in ("added","duplicates","total"):
                        if type(line.get(k)) is int:
                            report[k] = line[k]
            except Exception:
                for report,_ in chunk:
                    if report["status"] == "ready":
                        report["status"] = "verify_required"
    details = [r for r,_ in checked]
    return {"mode":"import" if commit else "preview","channels":len(rows),
            "readableChannels":len(queued),"confirmedChannels":sum(r["status"]=="ok" for r in details),
            **{k:sum(r.get(k,0) for r in details) for k in ("readable","added","duplicates","skipped")},
            "details":details}


TOOLS = [{"name":"import_modelport_keys","description":"从 ModelPort 在用渠道读取现有调用密钥。默认仅预览数量和站点。用户明确要求导入后才传 commit=true，追加到 Web Start 并去重。永不返回密钥，不创建上游令牌。可用 hosts 限定已有渠道。",
          "inputSchema":{"type":"object","additionalProperties":False,"properties":{
              "commit":{"type":"boolean","default":False},
              "hosts":{"type":"array","minItems":1,"maxItems":100,"items":{"type":"string","maxLength":253}}}},
          "annotations":{"readOnlyHint":False,"destructiveHint":False,"idempotentHint":True,"openWorldHint":True}}]


def dispatch(message):
    method = message.get("method")
    params = message.get("params",{})
    if method == "initialize":
        versions = ("2024-11-05","2025-03-26","2025-06-18","2025-11-25")
        version = params.get("protocolVersion")
        return {"protocolVersion":version if version in versions else versions[-1],"capabilities":{"tools":{}},
                "serverInfo":{"name":"web-start-keys","version":"1.3.0"}}
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools":TOOLS}
    if method != "tools/call":
        raise KeyError()
    try:
        args = params.get("arguments",{})
        if params["name"] != TOOLS[0]["name"] or not isinstance(args,dict) or set(args)-{"commit","hosts"}:
            raise ValueError()
        hosts = args.get("hosts")
        if type(args.get("commit",False)) is not bool or ("hosts" in args and
                (not isinstance(hosts,list) or not 1 <= len(hosts) <= 100 or
                 not all(isinstance(h,str) and re.fullmatch(r"[a-zA-Z0-9.-]{1,253}",h) for h in hosts))):
            raise ValueError()
        result = transfer(**args)
        return {"content":[{"type":"text","text":json.dumps(result,ensure_ascii=False)}]}
    except Exception:
        return {"isError":True,"content":[{"type":"text","text":"无法导入，请检查 ModelPort 数据目录及 Web Start 的授权配置。"}]}


def main():
    for line in sys.stdin.buffer:
        response = {"jsonrpc":"2.0","id":None}
        try:
            msg = json.loads(line)
            if "id" not in msg:
                continue
            response["id"] = msg["id"]
            response["result"] = dispatch(msg)
        except Exception:
            response["error"] = {"code":-32601,"message":"Unsupported request"}
        print(json.dumps(response), flush=True)


if __name__ == "__main__":
    main()
