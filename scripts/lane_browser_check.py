#!/usr/bin/env python3
"""The fast after-deploy check of the dashboard (owner 2026-12-03: "we ship and test afterwards; after the deploy a browser
check with a screenshot, about a minute; the full suite only when the change is critical").

It opens the LIVE service in a real browser and asks the only question that matters after a deploy: is it delivered? The
service answers, the view the change touches renders, and no page error is raised. One screenshot per view lands in the
output directory and the paths are printed, so the result can be looked at, not only counted.

It goes through scripts/live_check.py: every write the page tries is answered by the gate and never reaches the server
(the dashboard refuses a layout save from a headless browser anyway), so the check cannot touch a live session, a layout
or a question. The status socket is the real one: the dashboard is checked as it really runs.

    python3 scripts/lane_browser_check.py --out <dir> [--pages home,usage] [--url http://127.0.0.1:7777] [--wait-sec 45]

The views come from scripts/ui-pages.json (the page map the daily overflow check walks): each one has its url and the
selector that proves it rendered.

Exit 0 when the service answered, every view rendered and no page error was raised; exit 1 otherwise, with the reason on
stdout (the lane reads the output of its run).
"""
import argparse
import json
import os
import sys
import time
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__))))
from live_check import live_check  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGE_MAP = os.path.join(ROOT, 'scripts', 'ui-pages.json')


def page_map():
    with open(PAGE_MAP) as f:
        return json.load(f)


def wait_for_service(base, seconds):
    """The deploy just restarted the service: wait until it answers (cap: seconds). -> (up, why)"""
    end = time.time() + seconds
    why = 'no answer'
    while time.time() < end:
        try:
            with urllib.request.urlopen(base.rstrip('/') + '/', timeout=3) as r:
                if r.status == 200:
                    return True, ''
        except Exception as e:  # not up yet: the restart is still running
            why = str(e).split('\n')[0][:160]
        time.sleep(0.5)
    return False, why


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--url', default=os.environ.get('GHOSTY_URL') or 'http://127.0.0.1:7777')
    ap.add_argument('--out', default='/tmp/lane-browser-check')
    ap.add_argument('--pages', default='home')
    ap.add_argument('--wait-sec', type=int, default=45)
    ap.add_argument('--selector-sec', type=int, default=12)
    args = ap.parse_args()

    by_id = {p['id']: p for p in page_map()['pages']}
    wanted = [x.strip() for x in args.pages.split(',') if x.strip()]
    unknown = [x for x in wanted if x not in by_id]
    wanted = [x for x in wanted if x in by_id] or ['home']
    os.makedirs(args.out, exist_ok=True)

    up, why = wait_for_service(args.url, args.wait_sec)
    if not up:
        print(f'FAIL  the service did not answer {args.url} within {args.wait_sec}s: {why}')
        print('lane-browser-check: 0 view(s) checked, the deploy is not live')
        return 1
    if unknown:
        print(f'note  view(s) not in the page map, skipped: {", ".join(unknown)}')

    failed = []
    try:
        with live_check(args.url, mode='list') as c:
            for pid in wanted:
                pg = by_id[pid]
                shot = os.path.join(args.out, f'{pid}.png')
                c.errors.clear()
                try:
                    c.goto(pg['url'])
                    c.page.wait_for_selector(pg['wait'], timeout=args.selector_sec * 1000)
                    c.page.wait_for_timeout(600)
                    c.page.screenshot(path=shot, full_page=True)
                except Exception as e:
                    c.errors.append(str(e).split('\n')[0][:160])
                errs = list(c.errors)
                c.errors.clear()
                if errs:
                    failed.append(pid)
                    print(f'FAIL  {pid}  {errs[0]}')
                else:
                    print(f'PASS  {pid}  {shot}')
    except Exception as e:
        # no playwright on this box, or the browser would not start: a check that cannot run is not a pass.
        print(f'FAIL  the browser check cannot run here: {str(e).split(chr(10))[0][:160]}')
        print('lane-browser-check: 0 view(s) checked')
        return 1

    print(f'lane-browser-check: {len(wanted)} view(s) checked, {len(failed)} failed'
          + (f' ({", ".join(failed)})' if failed else '')
          + f', screenshots in {args.out}')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
