"""
Manual API check — run this BEFORE touching the app.

It calls each provider exactly the way netlify/functions/lib/providers.js does,
and tells you whether the credentials return what the metric engine needs.
No Node required.

Usage (PowerShell):
    $env:YOUTUBE_API_KEY="..."      ; python scripts/check-apis.py youtube @udaancreatives
    $env:IG_USER_ID="..."           ; $env:IG_ACCESS_TOKEN="..."
    python scripts/check-apis.py instagram udaancreatives
    $env:RAPIDAPI_KEY="..."         ; python scripts/check-apis.py rapidapi udaancreatives

Nothing is written anywhere. Keys are read from the environment only.
"""

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

TIMEOUT = 20


def get(url, headers=None):
    req = urllib.request.Request(url, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return r.status, json.loads(r.read().decode("utf-8", "replace") or "null")
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(body)
        except ValueError:
            return e.code, {"raw": body[:500]}
    except Exception as e:  # noqa: BLE001
        return 0, {"error": str(e)}


def ok(msg):
    print("  [OK]   " + msg)


def bad(msg):
    print("  [FAIL] " + msg)


def summarize(followers, posts, source):
    print()
    print("  Source        : " + source)
    print("  Followers     : " + str(followers))
    print("  Posts sampled : " + str(len(posts)))
    if posts:
        p = posts[0]
        print("  Newest post   : " + str(p.get("timestamp")) +
              "  likes=" + str(p.get("likes")) +
              "  comments=" + str(p.get("comments")) +
              "  type=" + str(p.get("type")))
        dated = [x for x in posts if x.get("timestamp")]
        caps = [x for x in posts if x.get("caption")]
        print()
        print("  Metric engine will be able to compute:")
        print("    engagement rate      : " + ("yes" if (followers or 0) > 0 and posts else "NO"))
        print("    frequency/consistency: " + ("yes" if len(dated) >= 2 else "NO - needs 2+ dated posts"))
        print("    posting window       : " + ("yes" if len(dated) >= 8 else "NO - needs 8+ dated posts"))
        print("    caption/hashtags     : " + ("yes" if caps else "NO - no captions returned"))
        print("    growth               : only on the 2nd audit (needs a stored snapshot)")
    else:
        print("  No posts returned -> most metrics will show as unavailable.")


def check_youtube(handle):
    key = os.environ.get("YOUTUBE_API_KEY")
    if not key:
        bad("YOUTUBE_API_KEY is not set in this shell.")
        return 1
    api = "https://www.googleapis.com/youtube/v3"
    clean = handle.lstrip("@")

    channel = None
    for url in (
        api + "/channels?part=snippet,statistics,contentDetails&forHandle=@"
        + urllib.parse.quote(clean) + "&key=" + key,
        api + "/channels?part=snippet,statistics,contentDetails&forUsername="
        + urllib.parse.quote(clean) + "&key=" + key,
    ):
        status, body = get(url)
        if status == 403:
            bad("Key rejected or quota exhausted: " + json.dumps(body)[:300])
            return 1
        if status != 200:
            bad("HTTP " + str(status) + ": " + json.dumps(body)[:300])
            continue
        items = (body or {}).get("items") or []
        if items:
            channel = items[0]
            break

    if not channel:
        bad("No channel found for '" + handle + "'. Try the @handle or the UC... id.")
        return 1

    ok("Channel resolved: " + channel["snippet"]["title"])
    stats = channel.get("statistics", {})
    uploads = channel["contentDetails"]["relatedPlaylists"]["uploads"]

    status, body = get(api + "/playlistItems?part=contentDetails&playlistId="
                       + uploads + "&maxResults=30&key=" + key)
    ids = [i["contentDetails"]["videoId"] for i in (body or {}).get("items", [])]
    posts = []
    if ids:
        status, body = get(api + "/videos?part=snippet,statistics,contentDetails&id="
                           + ",".join(ids) + "&key=" + key)
        for v in (body or {}).get("items", []):
            st = v.get("statistics", {})
            posts.append({
                "timestamp": v["snippet"]["publishedAt"],
                "likes": int(st.get("likeCount", 0) or 0),
                "comments": int(st.get("commentCount", 0) or 0),
                "views": int(st.get("viewCount", 0) or 0),
                "type": "video",
                "caption": v["snippet"].get("description", ""),
            })
    ok("Fetched " + str(len(posts)) + " videos")
    summarize(int(stats.get("subscriberCount", 0) or 0), posts, "youtube_data_api")
    return 0


def check_instagram(username):
    ig_id = os.environ.get("IG_USER_ID")
    token = os.environ.get("IG_ACCESS_TOKEN")
    if not (ig_id and token):
        bad("IG_USER_ID / IG_ACCESS_TOKEN are not set in this shell.")
        return 1
    version = os.environ.get("META_API_VERSION", "v21.0")
    fields = (
        "business_discovery.username(" + urllib.parse.quote(username) + ")"
        "{username,name,biography,website,followers_count,follows_count,media_count,"
        "profile_picture_url,media.limit(30){id,media_type,media_product_type,like_count,"
        "comments_count,timestamp,caption,permalink}}"
    )
    url = ("https://graph.facebook.com/" + version + "/" + ig_id
           + "?fields=" + fields + "&access_token=" + urllib.parse.quote(token))
    status, body = get(url)
    if status != 200:
        err = (body or {}).get("error", {})
        bad("HTTP " + str(status) + " - " + str(err.get("message", body))[:300])
        if err.get("code") in (190,):
            print("         -> token expired or wrong permissions "
                  "(needs instagram_basic + pages_read_engagement)")
        if err.get("code") in (110, 803):
            print("         -> @" + username + " is not a public Business/Creator account")
        return 1

    d = (body or {}).get("business_discovery")
    if not d:
        bad("No business_discovery payload returned.")
        return 1

    ok("Resolved @" + d.get("username", username))
    media = (d.get("media") or {}).get("data") or []
    posts = [{
        "timestamp": m.get("timestamp"),
        "likes": m.get("like_count", 0),
        "comments": m.get("comments_count", 0),
        "type": ("reel" if m.get("media_product_type") == "REELS"
                 else {"CAROUSEL_ALBUM": "carousel", "VIDEO": "video",
                       "IMAGE": "image"}.get(m.get("media_type"), "unknown")),
        "caption": m.get("caption", ""),
    } for m in media]
    summarize(d.get("followers_count", 0), posts, "instagram_graph")
    return 0


def check_rapidapi(username):
    key = os.environ.get("RAPIDAPI_KEY")
    if not key:
        bad("RAPIDAPI_KEY is not set in this shell.")
        return 1
    host = os.environ.get("RAPIDAPI_IG_HOST", "instagram-scraper-api2.p.rapidapi.com")
    headers = {"X-RapidAPI-Key": key, "X-RapidAPI-Host": host}
    q = urllib.parse.quote(username)

    status, body = get("https://" + host + "/v1/info?username_or_id_or_url=" + q, headers)
    if status != 200:
        bad("HTTP " + str(status) + " on /v1/info: " + json.dumps(body)[:300])
        if status in (401, 403):
            print("         -> the key is not subscribed to this endpoint on RapidAPI")
        return 1
    d = (body or {}).get("data") or {}
    ok("Profile fetched: @" + str(d.get("username", username))
       + ("  (PRIVATE)" if d.get("is_private") else ""))

    posts = []
    status, body = get("https://" + host + "/v1.2/posts?username_or_id_or_url=" + q, headers)
    if status == 200:
        items = ((body or {}).get("data") or {}).get("items") or []
        for m in items[:30]:
            ts = m.get("taken_at")
            posts.append({
                "timestamp": ts,
                "likes": m.get("like_count", 0),
                "comments": m.get("comment_count", 0),
                "type": "video" if m.get("media_type") == 2 else "image",
                "caption": (m.get("caption") or {}).get("text", "") if isinstance(m.get("caption"), dict) else "",
            })
        ok("Fetched " + str(len(posts)) + " posts")
    else:
        bad("HTTP " + str(status) + " on the posts endpoint - post-level metrics will be unavailable")

    summarize(d.get("follower_count", 0), posts, "rapidapi")
    return 0


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    target, handle = sys.argv[1].lower(), sys.argv[2]
    print("Checking " + target + " for '" + handle + "'...")
    if target == "youtube":
        return check_youtube(handle)
    if target == "instagram":
        return check_instagram(handle)
    if target == "rapidapi":
        return check_rapidapi(handle)
    print("Unknown target. Use: youtube | instagram | rapidapi")
    return 2


if __name__ == "__main__":
    sys.exit(main())
