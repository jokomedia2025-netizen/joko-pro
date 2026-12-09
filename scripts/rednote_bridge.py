import argparse
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)


def ensure_playwright():
    try:
        from playwright.sync_api import sync_playwright  # noqa: F401
        return True
    except Exception:
        pass
    print("PROGRESS:Installing Playwright...", flush=True)
    subprocess.check_call(
        [sys.executable, "-m", "pip", "install", "--quiet", "playwright"],
        stdout=subprocess.DEVNULL,
    )
    return True


def launch_persistent(p, profile_dir: str, headless: bool):
    os.makedirs(profile_dir, exist_ok=True)
    kwargs = {
        "user_data_dir": profile_dir,
        "headless": headless,
        "user_agent": USER_AGENT,
        "viewport": {"width": 1280, "height": 840},
        "args": ["--disable-blink-features=AutomationControlled"],
    }
    for ch in ("chrome", "msedge", None):
        try:
            if ch:
                return p.chromium.launch_persistent_context(channel=ch, **kwargs)
            return p.chromium.launch_persistent_context(**kwargs)
        except Exception:
            continue
    # Last resort: install chromium if neither Edge nor Chrome is present
    subprocess.check_call([sys.executable, "-m", "playwright", "install", "chromium"])
    return p.chromium.launch_persistent_context(**kwargs)


def extract_best_video_url(note_card: dict):
    stream = (note_card.get("video") or {}).get("media", {}).get("stream", {})
    if not isinstance(stream, dict):
        return None, None, "", {}
    candidates = []
    codec_priority = {"EF4": 4, "h264": 4, "EF5": 3, "h265": 3, "EF6": 2, "EF7": 1}
    for key, arr in stream.items():
        if not isinstance(arr, list):
            continue
        for item in arr:
            url = item.get("master_url") or item.get("masterUrl")
            if not url:
                backups = item.get("backup_urls") or item.get("backupUrls") or []
                url = backups[0] if backups else None
            if not url:
                continue
            w = item.get("width") or 0
            h = item.get("height") or 0
            short_side = min(w, h) if (w and h) else max(w, h)
            br = item.get("video_bitrate") or item.get("videoBitrate") or 0
            candidates.append({
                "url": url,
                "short": short_side,
                "br": br,
                "codec_rank": codec_priority.get(key, 0),
                "label": f"{w}x{h}" if (w and h) else "HD",
            })
    if not candidates:
        return None, None, "", {}
    h264_pool = [c for c in candidates if c["codec_rank"] >= 4]
    preview_pick = max(h264_pool if h264_pool else candidates, key=lambda c: (c["short"], c["codec_rank"], c["br"]))
    best_pick = max(candidates, key=lambda c: (c["short"], c["br"], c["codec_rank"]))
    q_map = {"max": best_pick["url"]}
    for q_name, cap in (("1080p", 1080), ("720p", 720), ("540p", 540)):
        sub = [c for c in (h264_pool or candidates) if c["short"] <= cap]
        pick = max(sub if sub else candidates, key=lambda c: (c["short"], c["br"], c["codec_rank"]))
        q_map[q_name] = pick["url"]
    return preview_pick["url"], best_pick["url"], best_pick["label"], q_map


def is_profile_url(url: str) -> bool:
    u = url.lower()
    if "/user/profile/" in u:
        return True
    if re.fullmatch(r"[a-f0-9]{24}", url.strip(), re.I):
        return True
    return False


def normalize_input_url(raw: str) -> str:
    s = raw.strip()
    m = re.search(r"https?://[^\s<>\"']+", s)
    if m:
        return m.group(0)
    if re.fullmatch(r"[a-f0-9]{24}", s, re.I):
        return f"https://www.xiaohongshu.com/user/profile/{s}"
    return s


def run_login(profile_dir: str):
    ensure_playwright()
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        ctx = launch_persistent(p, profile_dir, headless=False)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        page.goto("https://www.rednote.com/explore", wait_until="domcontentloaded", timeout=35000)
        print("LOGIN_OPENED", flush=True)
        try:
            page.wait_for_event("close", timeout=300000)
        except Exception:
            pass
        try:
            ctx.close()
        except Exception:
            pass
    print(json.dumps({"ok": True, "loggedIn": True}), flush=True)


def resolve_single_note(page, note_url: str, note_id: str = ""):
    captured = []

    def on_resp(r):
        if "/api/sns/web/v1/feed" in r.url:
            try:
                captured.append(r.json())
            except Exception:
                pass

    page.on("response", on_resp)
    note_card = None
    try:
        page.goto(note_url, wait_until="domcontentloaded", timeout=25000)
        page.wait_for_timeout(750)
        ssr_note = page.evaluate(
            """(nid) => {
                const m = window.__INITIAL_STATE__?.note?.noteDetailMap;
                if (!m) return null;
                const keys = Object.keys(m);
                if (!keys.length) return null;
                const entry = (nid && m[nid]) ? m[nid] : m[keys[0]];
                return entry?.note || null;
            }""",
            note_id,
        )
        if isinstance(ssr_note, dict) and (ssr_note.get("video") or ssr_note.get("title")):
            note_card = ssr_note
        else:
            for _ in range(10):
                if captured:
                    break
                page.wait_for_timeout(300)
            if captured:
                items_arr = captured[0].get("data", {}).get("items", [])
                if items_arr:
                    note_card = items_arr[0].get("note_card", {})
    finally:
        try:
            page.remove_listener("response", on_resp)
        except Exception:
            pass

    if not note_card:
        return None
    mp4_url, best_url, res_label, q_map = extract_best_video_url(note_card)
    if not mp4_url:
        return None
    title = (note_card.get("title") or note_card.get("desc") or "").strip() or f"RedNote {note_id or 'Video'}"
    nid = note_card.get("noteId") or note_card.get("note_id") or note_id or str(abs(hash(mp4_url)))
    author = (note_card.get("user") or {}).get("nickname") or "RedNote"
    return {
        "noteId": str(nid),
        "title": title[:80],
        "author": author,
        "resolution": res_label,
        "mp4Url": mp4_url,
        "bestUrl": best_url or mp4_url,
        "qualities": q_map,
        "noteUrl": page.url or note_url,
    }


def is_page_logged_in(page) -> bool:
    try:
        return bool(page.evaluate("() => Boolean(window.__INITIAL_STATE__?.user?.loggedIn)"))
    except Exception:
        return False


def ensure_logged_in_if_needed(p, profile_dir: str, target_url: str):
    ctx = launch_persistent(p, profile_dir, headless=True)
    # Fast cookie check: if web_session + a1 exist in persistent profile, skip extra /explore navigation!
    try:
        names = {c.get("name") for c in ctx.cookies() if c.get("value")}
        if "web_session" in names and "a1" in names:
            return ctx
    except Exception:
        pass
    try:
        ctx.close()
    except Exception:
        pass
    print("PROGRESS:សូម Login RedNote ១ ដង (វានឹងបន្តទាញយកស្វ័យប្រវត្តិ)...", flush=True)
    ctx_vis = launch_persistent(p, profile_dir, headless=False)
    vpage = ctx_vis.pages[0] if ctx_vis.pages else ctx_vis.new_page()
    vpage.goto(target_url, wait_until="domcontentloaded", timeout=35000)
    for _ in range(180):
        try:
            if vpage.is_closed():
                break
            if "/login" not in (vpage.url or "").lower() and is_page_logged_in(vpage):
                vpage.wait_for_timeout(1200)
                break
            vpage.wait_for_timeout(800)
        except Exception:
            break
    try:
        ctx_vis.close()
    except Exception:
        pass
    return launch_persistent(p, profile_dir, headless=True)


def run_parse(raw_url: str, profile_dir: str, limit: int = 30):
    ensure_playwright()
    from playwright.sync_api import sync_playwright

    target_url = normalize_input_url(raw_url)
    with sync_playwright() as p:
        ctx = ensure_logged_in_if_needed(p, profile_dir, target_url)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        try:
            if not is_profile_url(target_url):
                print("PROGRESS:Resolving RedNote video...", flush=True)
                info = resolve_single_note(page, target_url)
                if not info:
                    # Maybe xhslink redirected to a profile!
                    if is_profile_url(page.url):
                        target_url = page.url
                    else:
                        print(json.dumps({"ok": False, "error": "រកមិនឃើញវីដេអូ RedNote ទេ (សូមសាក Login RedNote ជាមុនសិន)"}), flush=True)
                        return
                else:
                    print(json.dumps({
                        "ok": True,
                        "mode": "single",
                        "title": info["title"],
                        "author": info["author"],
                        "items": [{
                            "epNum": 1,
                            "vidId": info["noteId"],
                            "title": info["title"],
                            "mp4Url": info["mp4Url"],
                            "noteUrl": info["noteUrl"],
                            "resolution": info["resolution"],
                        }],
                    }, ensure_ascii=False), flush=True)
                    return

            # Profile scrape
            print("PROGRESS:Scanning RedNote profile...", flush=True)
            harvested = []
            seen = set()
            has_more = [True]

            def on_profile_resp(resp):
                if "/api/sns/web/v1/user_posted" in resp.url:
                    try:
                        data = resp.json()
                        d = data.get("data") or {}
                        has_more[0] = bool(d.get("has_more", False))
                        for n in d.get("notes") or []:
                            nid = n.get("note_id")
                            if not nid or nid in seen:
                                continue
                            if n.get("type") != "video":
                                continue
                            seen.add(nid)
                            xsec = n.get("xsec_token", "")
                            u = f"https://www.xiaohongshu.com/explore/{nid}"
                            if xsec:
                                u += f"?xsec_token={xsec}&xsec_source=pc_user"
                            harvested.append({
                                "epNum": len(harvested) + 1,
                                "vidId": nid,
                                "title": (n.get("display_title") or "").strip() or f"EP {len(harvested) + 1}",
                                "noteUrl": u,
                                "mp4Url": "",
                            })
                    except Exception:
                        pass

            page.on("response", on_profile_resp)
            page.goto(target_url, wait_until="domcontentloaded", timeout=35000)
            page.wait_for_timeout(3000)

            # Also collect initial SSR notes from window.__INITIAL_STATE__.user.notes
            try:
                ssr_items = page.evaluate("""() => {
                    const u = window.__INITIAL_STATE__?.user;
                    const raw = u?.notes?._rawValue || u?.notes?.value || u?.notes || [];
                    const out = [];
                    for (const grp of (Array.isArray(raw) ? raw : [])) {
                        if (!Array.isArray(grp)) continue;
                        for (const item of grp) {
                            const nc = item?.noteCard || item;
                            const nid = item?.id || nc?.noteId || nc?.note_id || '';
                            if (!nid) continue;
                            out.push({
                                id: String(nid),
                                type: nc?.type || 'video',
                                title: (nc?.displayTitle || nc?.display_title || '').trim(),
                                xsec: item?.xsecToken || nc?.xsecToken || nc?.xsec_token || ''
                            });
                        }
                    }
                    return out;
                }""")
                for it in (ssr_items or []):
                    nid = it.get("id")
                    if not nid or nid in seen or it.get("type") != "video":
                        continue
                    seen.add(nid)
                    xsec = it.get("xsec", "")
                    u = f"https://www.rednote.com/explore/{nid}"
                    if xsec:
                        u += f"?xsec_token={xsec}&xsec_source=pc_user"
                    harvested.append({
                        "epNum": len(harvested) + 1,
                        "vidId": nid,
                        "title": it.get("title") or f"EP {len(harvested) + 1}",
                        "noteUrl": u,
                        "mp4Url": "",
                    })
            except Exception:
                pass

            stagnant = 0
            last_n = len(harvested)
            while len(harvested) < limit and has_more[0]:
                page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
                page.wait_for_timeout(1800)
                if len(harvested) == last_n:
                    stagnant += 1
                    if stagnant >= 3:
                        break
                else:
                    stagnant = 0
                    last_n = len(harvested)

            try:
                page.remove_listener("response", on_profile_resp)
            except Exception:
                pass

            if not harvested:
                print(json.dumps({"ok": False, "error": "មិនឃើញវីដេអូក្នុង Profile ទេ (សូមចុច Login RedNote ជាមុនសិន)"}), flush=True)
                return

            print(json.dumps({
                "ok": True,
                "mode": "profile",
                "title": f"RedNote Profile ({len(harvested)} វីដេអូ)",
                "author": "Xiaohongshu",
                "items": harvested[:limit],
            }, ensure_ascii=False), flush=True)
        finally:
            try:
                ctx.close()
            except Exception:
                pass


def run_resolve(note_url: str, note_id: str, profile_dir: str):
    ensure_playwright()
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        ctx = launch_persistent(p, profile_dir, headless=True)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        try:
            info = resolve_single_note(page, note_url, note_id)
            if not info:
                print(json.dumps({"ok": False, "error": "Cannot resolve RedNote video URL"}), flush=True)
            else:
                print(json.dumps({"ok": True, **info}, ensure_ascii=False), flush=True)
        finally:
            try:
                ctx.close()
            except Exception:
                pass


def run_resolve_batch(items_json: str, profile_dir: str):
    ensure_playwright()
    from playwright.sync_api import sync_playwright

    items = json.loads(items_json)
    results = {}
    with sync_playwright() as p:
        ctx = launch_persistent(p, profile_dir, headless=True)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        try:
            for idx, it in enumerate(items):
                nid = str(it.get("vidId") or "")
                nurl = it.get("noteUrl") or ""
                if not nurl:
                    continue
                print(f"PROGRESS:Resolving RedNote {idx + 1}/{len(items)}...", flush=True)
                info = resolve_single_note(page, nurl, nid)
                if info and info.get("mp4Url"):
                    results[nid] = info["mp4Url"]
        finally:
            try:
                ctx.close()
            except Exception:
                pass
    print(json.dumps({"ok": True, "urls": results}, ensure_ascii=False), flush=True)


def run_worker(profile_dir: str):
    ensure_playwright()
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        ctx = launch_persistent(p, profile_dir, headless=True)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        print(json.dumps({"ready": True}), flush=True)
        try:
            while True:
                raw = sys.stdin.readline()
                if not raw:
                    break
                line = raw.strip()
                if not line:
                    continue
                try:
                    req = json.loads(line)
                except Exception:
                    continue
                if req.get("cmd") == "quit":
                    break
                req_id = req.get("id")
                nurl = req.get("url") or ""
                nid = str(req.get("noteId") or "")
                try:
                    time.sleep(0.55)
                    info = resolve_single_note(page, nurl, nid)
                    if not info or not info.get("mp4Url"):
                        time.sleep(1.2)
                        info = resolve_single_note(page, nurl, nid)
                    if info and info.get("mp4Url"):
                        print(json.dumps({"id": req_id, "ok": True, "mp4Url": info["mp4Url"], "bestUrl": info.get("bestUrl") or info["mp4Url"], "qualities": info.get("qualities") or {}}), flush=True)
                    else:
                        print(json.dumps({"id": req_id, "ok": False, "error": "Not found"}), flush=True)
                except Exception as exc:
                    print(json.dumps({"id": req_id, "ok": False, "error": str(exc)}), flush=True)
        finally:
            try:
                ctx.close()
            except Exception:
                pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", required=True, choices=["login", "parse", "resolve", "resolve-batch", "worker"])
    parser.add_argument("--url", default="")
    parser.add_argument("--note-id", default="")
    parser.add_argument("--items-json", default="[]")
    parser.add_argument("--profile-dir", required=True)
    parser.add_argument("--limit", type=int, default=100)
    args = parser.parse_args()

    if args.mode == "login":
        run_login(args.profile_dir)
    elif args.mode == "parse":
        run_parse(args.url, args.profile_dir, args.limit)
    elif args.mode == "resolve":
        run_resolve(args.url, args.note_id, args.profile_dir)
    elif args.mode == "resolve-batch":
        run_resolve_batch(args.items_json, args.profile_dir)
    elif args.mode == "worker":
        run_worker(args.profile_dir)


if __name__ == "__main__":
    main()

