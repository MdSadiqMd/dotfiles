#!/usr/bin/env python3
"""Find a person's or company's email addresses in one parallel pass.

Sources:
- GitHub commits by domain and by name
- the GitHub profile
- recent commits in the company org
- emails and Cloudflare-hidden mailtos on company pages
- arXiv paper author lines
- MX records

It then infers the domain's address pattern and gives a labelled guess for --name.

usage: emails.py <domain> [--name "First Last"] [--gh LOGIN] [--org GH_ORG]
Needs `gh` logged in. GitHub search allows about 30 queries a minute.
"""
import argparse, json, re, subprocess, sys, urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

UA = {"User-Agent": "Mozilla/5.0 (Macintosh) job-outreach/1.0"}
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
JUNK = re.compile(r"\.(png|jpe?g|gif|svg|webp)$|noreply|no-reply|example\.|sentry|wixpress|@2x", re.I)
PAGES = ["", "/about", "/about-us", "/team", "/company", "/careers", "/jobs", "/contact", "/contact-us",
         "/privacy", "/privacy-policy", "/legal", "/imprint", "/terms", "/.well-known/security.txt"]


def gh(*args):
    r = subprocess.run(["gh", "api", *args], capture_output=True, text=True)
    try:
        return json.loads(r.stdout)
    except ValueError:
        return None


def fetch(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=12) as r:
            return r.read().decode("utf-8", "replace")
    except Exception:
        return ""


def cfdecode(hexstr):
    # Cloudflare email protection: first byte is the XOR key for the rest.
    b = bytes.fromhex(hexstr)
    return "".join(chr(c ^ b[0]) for c in b[1:])


def commits(query):
    d = gh("-X", "GET", "search/commits", "-f", f"q={query}", "-f", "per_page=100",
           "-f", "sort=author-date", "-f", "order=desc")
    out = {}
    for it in (d or {}).get("items", []):
        a = it["commit"]["author"]
        key = a["email"].lower()
        if key not in out:
            out[key] = (a["name"], a["email"], a["date"][:10], it["repository"]["full_name"])
    return list(out.values())


def org_commits(org, domain):
    repos = gh(f"orgs/{org}/repos?per_page=15&sort=pushed") or []
    names = [r["name"] for r in repos if isinstance(r, dict)][:12]

    def one(repo):
        return [(c["commit"]["author"]["name"], c["commit"]["author"]["email"], c["commit"]["author"]["date"][:10], f"{org}/{repo}")
                for c in gh(f"repos/{org}/{repo}/commits?per_page=50") or [] if isinstance(c, dict)]
    with ThreadPoolExecutor(8) as ex:
        rows = [r for rs in ex.map(one, names) for r in rs]
    return [r for r in rows if r[1].lower().endswith("@" + domain)]


def site(domain):
    found = {}
    def one(path):
        url = f"https://{domain}{path}"
        body = fetch(url)
        hits = set(EMAIL.findall(body)) | {cfdecode(h) for h in re.findall(r'data-cfemail="([0-9a-f]+)"', body)}
        return url, {h for h in hits if not JUNK.search(h)}
    with ThreadPoolExecutor(8) as ex:
        for url, hits in ex.map(one, PAGES):
            for h in hits:
                found.setdefault(h.lower(), url)
    return found


def arxiv(name):
    q = urllib.request.quote(f'au:"{name}"')
    feed = fetch(f"https://export.arxiv.org/api/query?search_query={q}&sortBy=submittedDate&sortOrder=descending&max_results=5")
    entries = re.findall(r"<entry>.*?<id>https?://arxiv.org/abs/([^<]+)</id>.*?<published>(\d{4}-\d\d-\d\d).*?<title>(.*?)</title>", feed, re.S)

    def one(e):
        pid, date, title = e
        body = fetch(f"https://arxiv.org/html/{pid}")
        if not body:
            pdf = subprocess.run(["sh", "-c", f"curl -sL https://arxiv.org/pdf/{pid} | pdftotext - - 2>/dev/null | head -80"],
                                 capture_output=True, text=True).stdout
            body = pdf
        return date, " ".join(title.split())[:70], pid, sorted({m for m in EMAIL.findall(body[:60000]) if not JUNK.search(m)})
    with ThreadPoolExecutor(5) as ex:
        return list(ex.map(one, entries))


def mx(domain):
    out = subprocess.run(["dig", "+short", "MX", domain], capture_output=True, text=True).stdout.lower()
    return "google workspace (guesses can't be checked)" if "google" in out else \
           "microsoft 365" if "outlook" in out else (out.strip().replace("\n", ", ") or "none")


def patterns(rows, domain):
    """Count which local-part pattern the domain uses, from (name, email) pairs."""
    c = Counter()
    for name, email, *_ in rows:
        parts = re.sub(r"[^a-z ]", "", name.lower().replace("-", " ")).split()
        local = email.lower().split("@")[0]
        if not parts or not email.lower().endswith("@" + domain):
            continue
        if len(parts) == 1 or parts[-1] in {"md", "dev", "work"}:
            # login-style author name such as "carlineng-md": a 3+ char prefix match means "first".
            if len(local) >= 3 and parts[0].startswith(local):
                c["first"] += 1
            continue
        f, l = parts[0], parts[-1]
        for label, v in (("first", f), ("first.last", f"{f}.{l}"), ("flast", f"{f[0]}{l}"),
                         ("firstlast", f + l), ("firstl", f + l[0]), ("last", l)):
            if local == v:
                c[label] += 1
                break
    return c


def guess(name, pattern):
    parts = re.sub(r"[^a-z ]", "", name.lower()).split()
    f, l = parts[0], parts[-1]
    return {"first": f, "first.last": f"{f}.{l}", "flast": f"{f[0]}{l}", "firstlast": f + l,
            "firstl": f + l[0], "last": l}[pattern]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("domain")
    ap.add_argument("--name")
    ap.add_argument("--gh", help="GitHub login of the person")
    ap.add_argument("--org", help="company GitHub org, scanned for recent commit emails")
    a = ap.parse_args()
    d = a.domain.removeprefix("https://").removeprefix("www.").strip("/")
    jobs = {"domain": lambda: commits(f"author-email:{d}"), "site": lambda: site(d), "mx": lambda: mx(d)}
    if a.name:
        jobs["byname"] = lambda: commits(f'author-name:"{a.name}"')
        jobs["arxiv"] = lambda: arxiv(a.name)
        if not a.gh:
            jobs["users"] = lambda: (gh("-X", "GET", "search/users", "-f", f"q={a.name} in:name", "-f", "per_page=5") or {}).get("items", [])
    if a.gh:
        jobs["profile"] = lambda: gh(f"users/{a.gh}")
    if a.org:
        jobs["org"] = lambda: org_commits(a.org, d)
    with ThreadPoolExecutor(len(jobs)) as ex:
        futs = {k: ex.submit(f) for k, f in jobs.items()}
        r = {k: f.result() for k, f in futs.items()}

    print(f"MX: {r['mx']}")
    rows = r["domain"] + r.get("org", [])
    print(f"\n# commit authors @{d} (name, email, last seen, repo)")
    for row in sorted({x[1].lower(): x for x in rows}.values(), key=lambda x: x[2], reverse=True)[:40]:
        print("  " + " | ".join(row))
    print("\n# on company pages")
    for e, url in sorted(r["site"].items()):
        print(f"  {e}  ({url})")
    if a.name:
        print(f"\n# commits by \"{a.name}\" (newest first)")
        for row in r["byname"][:15]:
            print("  " + " | ".join(row))
        print("\n# arXiv (newest first)")
        for date, title, pid, emails in r["arxiv"]:
            print(f"  {date} {pid} {title}\n     emails: {', '.join(emails) or '-'}")
    prof = r.get("profile")
    with ThreadPoolExecutor(5) as ex:
        users = list(ex.map(lambda u: gh(f"users/{u['login']}"), r.get("users", [])[:5]))
    for p in ([prof] if prof else []) + [u for u in users if u]:
        print(f"\n# github {p.get('login')}: name={p.get('name')} email={p.get('email')} company={p.get('company')} "
              f"location={p.get('location')} blog={p.get('blog')} twitter={p.get('twitter_username')}")
    c = patterns(rows, d)
    if c:
        top, n = c.most_common(1)[0]
        print(f"\npattern @{d}: {dict(c)} -> {top} ({n}/{sum(c.values())})")
        if a.name:
            print(f"LIKELY, not confirmed: {guess(a.name, top)}@{d}")


if __name__ == "__main__":
    sys.exit(main())
