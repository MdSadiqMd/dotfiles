#!/usr/bin/env python3
"""List a company's open roles from Ashby, Greenhouse, Lever and Workable in one parallel pass.

usage: jobs.py <careers-url | domain | board-slug> [--grep REGEX] [--desc]
  --grep  only roles whose title matches (case-insensitive)
  --desc  print each matching role's description (first 2500 chars)
"""
import argparse, html, json, re, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlparse

UA = {"User-Agent": "Mozilla/5.0 (Macintosh) job-outreach/1.0"}
BOARD_LINK = re.compile(
    r"(?:jobs\.ashbyhq\.com|boards(?:-api)?\.greenhouse\.io(?:/v1/boards)?|job-boards\.greenhouse\.io"
    r"|jobs\.lever\.co|apply\.workable\.com)/([A-Za-z0-9._-]+)")


def get(url, raw=False):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=15) as r:
            body = r.read().decode("utf-8", "replace")
            return body if raw else json.loads(body)
    except Exception:
        return None


def text(s, n=2500):
    s = re.sub(r"<[^>]+>", " ", html.unescape(s or ""))
    return re.sub(r"\s+", " ", s).strip()[:n]


def ashby(slug):
    d = get(f"https://api.ashbyhq.com/posting-api/job-board/{slug}?includeCompensation=true")
    for j in (d or {}).get("jobs", []):
        comp = (j.get("compensation") or {}).get("compensationTierSummary") or ""
        loc = j.get("location", "") + (" (remote)" if j.get("isRemote") else "")
        yield "ashby", j["title"], loc, comp, j.get("jobUrl", ""), j.get("descriptionPlain", "")


def greenhouse(slug):
    d = get(f"https://boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true")
    for j in (d or {}).get("jobs", []):
        yield "greenhouse", j["title"], (j.get("location") or {}).get("name", ""), "", j.get("absolute_url", ""), text(j.get("content"), 10**6)


def lever(slug):
    d = get(f"https://api.lever.co/v0/postings/{slug}?mode=json")
    for j in d if isinstance(d, list) else []:
        sr = j.get("salaryRange") or {}
        comp = f"{sr.get('currency','')} {sr.get('min','')}-{sr.get('max','')}".strip() if sr else ""
        loc = (j.get("categories") or {}).get("location", "") + f" ({j.get('workplaceType','')})"
        yield "lever", j["text"], loc, comp, j.get("hostedUrl", ""), j.get("descriptionPlain", "")


def workable(slug):
    d = get(f"https://apply.workable.com/api/v1/widget/accounts/{slug}")
    for j in (d or {}).get("jobs", []):
        loc = ", ".join(x for x in (j.get("city"), j.get("country")) if x) + (" (remote)" if j.get("telecommuting") else "")
        yield "workable", j["title"], loc, "", j.get("url", ""), ""


def slugs_for(target):
    """Board slugs to try: ones linked from the careers page, plus guesses from the domain."""
    url = target if "://" in target else f"https://{target}" if "." in target else None
    found = set()
    if url:
        host = urlparse(url).netloc.removeprefix("www.")
        stem = host.split(".")[0]
        found |= {stem, stem.replace("-", ""), host}
        pages = {url, f"https://{host}/careers", f"https://{host}/jobs"}
        with ThreadPoolExecutor(len(pages)) as ex:
            for body in ex.map(lambda page: get(page, raw=True), pages):
                found |= {m.rstrip(".") for m in BOARD_LINK.findall(body or "")}
    else:
        found |= {target, target.replace("-", "")}
    return sorted(s for s in found if s and s not in {"embed", "job_board", "v1"})


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("target")
    ap.add_argument("--grep")
    ap.add_argument("--desc", action="store_true")
    a = ap.parse_args()
    slugs = slugs_for(a.target)
    tasks = [(f, s) for s in slugs for f in (ashby, greenhouse, lever, workable)]
    with ThreadPoolExecutor(16) as ex:
        results = list(ex.map(lambda t: list(t[0](t[1])), tasks))
    seen, rows = set(), []
    for r in results:
        for row in r:
            if row[4] not in seen:
                seen.add(row[4]); rows.append(row)
    print(f"slugs tried: {', '.join(slugs)}")
    if not rows:
        print("no roles on Ashby/Greenhouse/Lever/Workable. Check YC (ycombinator.com/companies/<slug>/jobs), "
              "BambooHR, Notion or the site itself.")
        return
    if a.grep:
        rows = [r for r in rows if re.search(a.grep, r[1], re.I)]
    for board, title, loc, comp, url, desc in rows:
        print(f"[{board}] {title} | {loc} | {comp or 'pay not posted'} | {url}")
        if a.desc:
            print("   " + text(desc) + "\n")
    print(f"{len(rows)} role(s)")


if __name__ == "__main__":
    sys.exit(main())
