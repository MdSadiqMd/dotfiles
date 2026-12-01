#!/usr/bin/env python3
"""Recipient's local time now and the next good send slots (Mon-Wed, 09:00 local), shown in IST too.

Skips US holidays for America/* zones (the whole Thanksgiving week) and Dec 24 - Jan 1 everywhere.
usage: sendtime.py <IANA zone | sf | nyc | london | paris | berlin | amsterdam | vancouver> [--after YYYY-MM-DD] [--hour 9]
"""
import argparse, datetime as dt
from zoneinfo import ZoneInfo

ALIAS = {"sf": "America/Los_Angeles", "la": "America/Los_Angeles", "vancouver": "America/Vancouver",
         "seattle": "America/Los_Angeles", "nyc": "America/New_York", "ny": "America/New_York",
         "boston": "America/New_York", "toronto": "America/Toronto", "london": "Europe/London",
         "paris": "Europe/Paris", "berlin": "Europe/Berlin", "amsterdam": "Europe/Amsterdam",
         "zurich": "Europe/Zurich", "india": "Asia/Kolkata", "bangalore": "Asia/Kolkata"}
HOME = ZoneInfo("Asia/Kolkata")


def nth(year, month, weekday, n):
    d = dt.date(year, month, 1)
    d += dt.timedelta((weekday - d.weekday()) % 7)
    return d + dt.timedelta(weeks=n - 1)


def last(year, month, weekday):
    d = dt.date(year + month // 12, month % 12 + 1, 1) - dt.timedelta(1)
    return d - dt.timedelta((d.weekday() - weekday) % 7)


def us_holidays(y):
    thanks = nth(y, 11, 3, 4)
    week = {thanks + dt.timedelta(i) for i in range(-3, 2)}
    return week | {dt.date(y, 1, 1), nth(y, 1, 0, 3), nth(y, 2, 0, 3), last(y, 5, 0), dt.date(y, 6, 19),
                   dt.date(y, 7, 4), nth(y, 9, 0, 1)}


def blocked(d, us):
    if (d.month == 12 and d.day >= 24) or (d.month == 1 and d.day == 1):
        return True
    return us and d in us_holidays(d.year)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("zone")
    ap.add_argument("--after", help="earliest date, e.g. a week after the last email")
    ap.add_argument("--hour", type=float, default=9.0)
    a = ap.parse_args()
    name = ALIAS.get(a.zone.lower(), a.zone)
    tz, us = ZoneInfo(name), name.startswith("America/")
    now = dt.datetime.now(tz)
    print(f"{name}: now {now:%a %d %b %H:%M} (IST {now.astimezone(HOME):%a %H:%M})")
    d = max(now.date(), dt.date.fromisoformat(a.after)) if a.after else now.date()
    h, m = int(a.hour), int(a.hour % 1 * 60)
    slots = []
    while len(slots) < 3:
        t = dt.datetime(d.year, d.month, d.day, h, m, tzinfo=tz)
        if t > now and t.weekday() <= 2 and not blocked(d, us):
            slots.append(t)
        d += dt.timedelta(1)
    for t in slots:
        print(f"  send {t:%a %d %b %H:%M} local = {t.astimezone(HOME):%a %d %b %I:%M %p} IST")


if __name__ == "__main__":
    # Thanksgiving 2026 is Thu Nov 26; its week must be blocked for US zones.
    assert dt.date(2026, 11, 26) in us_holidays(2026) and dt.date(2026, 11, 23) in us_holidays(2026)
    assert last(2026, 5, 0) == dt.date(2026, 5, 25) and nth(2026, 9, 0, 1) == dt.date(2026, 9, 7)
    main()
