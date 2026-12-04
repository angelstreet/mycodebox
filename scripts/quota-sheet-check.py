#!/usr/bin/env python3
"""Headless check of the quota sheet on a running dashboard (owner 2026-12-02, extended 2026-12-03 and 2026-12-04).

Opens the dashboard in a real browser, clicks the quota chip, and checks that the sheet reads by provider: one table
for the subscriptions (a percentage per window) apart from one table for the pay-as-you-go side (money per account).
It writes a screenshot so the result can be looked at, not only counted.

It also checks (owner 2026-12-04) that the number under a percentage is of the same nature as that percentage:
  - a Claude or Codex row shows the fresh tokens and the cache apart ("fresh 2.3M · cache 430M");
  - a MiniMax row shows the calls its own share counts ("1,364 calls");
  - an OpenCode Go row shows no token number at all ("limit counts spend"), because its limit counts money;
  - no cell ever invents a cap.

It goes through scripts/live_check.py: every write the page tries is answered by the gate and never reaches the server
(the dashboard refuses a layout save from a headless browser anyway). The status socket is the real one -- the quota
reading arrives on it -- and the sheet only reads.

    python3 scripts/quota-sheet-check.py [--url http://127.0.0.1:7777] [--out /tmp/quota-sheet.png]
"""
import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__))))
from live_check import live_check  # noqa: E402

# The number under a percentage, per provider: the split, the calls, or the one line that says why there is no number.
SPLIT_RE = re.compile(r'^[≥≈]?fresh [\d.,]+[kMB]? · cache [\d.,]+[kMB]?$')
CALLS_RE = re.compile(r'^[≥≈]?[\d,]+ calls$')
SPEND_RE = re.compile(r'^limit counts spend$')
TOKENS_RE = re.compile(r'^[≥≈]?[\d.,]+[kMB]? tok$')


def main():
    ap = argparse.ArgumentParser()
    # the throwaway dashboard of a worktree first (TEST_DASHBOARD_URL), then the configured one, then the local default
    ap.add_argument('--url', default=os.environ.get('TEST_DASHBOARD_URL') or os.environ.get('GHOSTY_URL') or 'http://127.0.0.1:7777')
    ap.add_argument('--out', default='/tmp/quota-sheet.png')
    ap.add_argument('--width', type=int, default=1440)
    args = ap.parse_args()

    checks = {}
    with live_check(args.url, viewport=(args.width, 1100)) as c:
        c.goto()
        page = c.page
        # The quota chip appears once the status socket has pushed a quota reading.
        page.wait_for_selector('#quota:not(.hidden)', timeout=30000)
        page.click('#quota')
        page.wait_for_selector('.sheet.quota-sheet .qsprov', timeout=15000)
        # The API group loads from GET /api/api-credit after the sheet opens.
        page.wait_for_timeout(2500)
        page.screenshot(path=args.out, full_page=True)

        sub = '.qsprov[data-p="subscriptions"]'
        pay = '.qsprov[data-p="pay"]'
        checks['title'] = page.inner_text('.sheet.quota-sheet .sheet-title').strip()
        # the badge row at the top filters per provider (owner 2026-12-03: "need badge at the top to filter per provider")
        checks['filter_badges'] = page.eval_on_selector_all('.qsfilter .qsfb', 'els => els.map(e => e.textContent.trim())')
        # the two groups: the subscriptions (a percentage per window) and the pay-as-you-go side (money per account)
        checks['groups'] = page.eval_on_selector_all('.qsprov .qsprov-t', 'els => els.map(e => e.textContent.trim())')
        checks['subscription_head'] = page.eval_on_selector_all(f'{sub} thead th', 'els => els.map(e => e.textContent.trim())')
        checks['pay_head'] = page.eval_on_selector_all(f'{pay} thead th', 'els => els.map(e => e.textContent.trim())')
        # each subscription row: the name, the percentages and the number under them
        checks['subscription_rows'] = page.eval_on_selector_all(
            f'{sub} tbody tr',
            'els => els.map(e => ({ name: e.querySelector(".qst-account") ? e.querySelector(".qst-account").innerText.replace(/\\s+/g, " ").trim() : "", '
            'cells: [...e.querySelectorAll(".qst-quota")].map(c => c.innerText.replace(/\\s+/g, " ").trim()), '
            'tokens: [...e.querySelectorAll(".qst-tok")].map(t => t.textContent.trim()) }))')
        checks['subscription_percent'] = page.eval_on_selector_all(f'{sub} .qst-metric strong', 'els => els.map(e => e.textContent.trim())')
        checks['pay_rows'] = page.eval_on_selector_all(f'{pay} tbody tr', 'els => els.map(e => e.innerText.replace(/\\s+/g, " ").trim())')
        checks['pay_money'] = page.eval_on_selector_all(f'{pay} .qst-money', 'els => els.map(e => e.textContent.trim())')
        checks['bars'] = page.eval_on_selector_all('.qbar', 'els => els.length')
        # the badge row filters per provider: one badge per provider, one provider left after a filter, and a way back
        checks['panel_before'] = page.eval_on_selector('.sheet.quota-sheet', 'e => { const r = e.getBoundingClientRect(); return {top: Math.round(r.top), height: Math.round(r.height)}; }')
        page.click('.qsfilter .qsfb[data-f="openai"]')
        page.wait_for_timeout(300)
        checks['filter'] = {
            'rows_after': page.eval_on_selector_all(f'{sub} tbody tr .qst-account', 'els => els.map(e => e.innerText.replace(/\\s+/g, " ").trim())'),
            'pay_rows_after': page.eval_on_selector_all(f'{pay} tbody tr', 'els => els.length'),
            'active': page.inner_text('.qsfilter .qsfb.on').strip(),
        }
        checks['panel_after'] = page.eval_on_selector('.sheet.quota-sheet', 'e => { const r = e.getBoundingClientRect(); return {top: Math.round(r.top), height: Math.round(r.height)}; }')
        page.screenshot(path=args.out.replace('.png', '-filtered.png'), full_page=True)
        page.click('.qsfilter .qsfb[data-f=""]')
        page.wait_for_timeout(300)
        checks['filter_reset'] = page.eval_on_selector_all(f'{sub} tbody tr', 'els => els.length')
        # each group folds away: the name is a button, and clicking it hides that group
        page.click('.qsprov .qsprov-t')
        page.wait_for_timeout(300)
        checks['fold'] = {
            'expanded_after_click': page.get_attribute('.qsprov .qsprov-t', 'aria-expanded'),
            'folded_body_display': page.eval_on_selector('.qsprov .qsb', 'e => getComputedStyle(e).display'),
            'other_body_display': page.eval_on_selector('.qsprov[data-p="pay"] .qsb', 'e => getComputedStyle(e).display') if page.query_selector('.qsprov[data-p="pay"]') else 'n/a',
        }
        page.screenshot(path=args.out.replace('.png', '-folded.png'), full_page=True)
        # the sheet is drawn again with the group open, so the screenshot shows what the reader sees
        page.click('.qsprov .qsprov-t')
        page.wait_for_timeout(300)
        page.screenshot(path=args.out, full_page=True)
        checks['body'] = page.inner_text('.sheet.quota-sheet .sheet-body')
    checks['blocked_writes'] = len(c.blocked)

    # The phone: the quota chip is hidden below 1320 px, so the sheet is opened from the More menu.
    phone = {}
    with live_check(args.url, viewport=(390, 844)) as c:
        c.goto()
        page = c.page
        page.wait_for_selector('#moreBtn', timeout=30000)
        phone['chip_display'] = page.eval_on_selector('#quota', 'e => getComputedStyle(e).display')
        # On a phone the sessions drawer is open and its overlay covers the top bar: the owner taps it away first.
        if page.eval_on_selector('.side-back', 'e => e.classList.contains("on")'):
            edge = page.eval_on_selector('#side', 'e => e.getBoundingClientRect().right')
            page.mouse.click(min(edge + 20, 380), 420)
            page.wait_for_timeout(500)
        phone['drawer_closed'] = not page.eval_on_selector('.side-back', 'e => e.classList.contains("on")')
        page.click('#moreBtn')
        page.wait_for_selector('#quotaBtn', timeout=10000)
        phone['menu_entry'] = page.inner_text('#quotaBtn').strip()
        page.click('#quotaBtn')
        page.wait_for_selector('.sheet.quota-sheet .qsprov', timeout=15000)
        page.wait_for_timeout(1500)
        phone['groups'] = page.eval_on_selector_all('.qsprov .qsprov-t', 'els => els.map(e => e.textContent.trim())')
        phone['filter_badges'] = page.eval_on_selector_all('.qsfilter .qsfb', 'els => els.map(e => e.textContent.trim())')
        phone['title'] = page.inner_text('.sheet.quota-sheet .sheet-title').strip()
        phone_out = args.out.replace('.png', '-phone.png')
        page.screenshot(path=phone_out, full_page=True)
        phone['screenshot'] = phone_out
    checks['phone'] = phone
    checks['blocked_writes'] += len(c.blocked)
    checks['page_errors'] = c.errors

    problems = []
    # the title is shown uppercased by the stylesheet, so compare it case-folded
    if checks['title'].strip().lower() != 'quota by provider':
        problems.append(f"the sheet is titled {checks['title']!r}")
    for provider in ('Anthropic', 'OpenAI', 'MiniMax'):
        if provider not in checks['filter_badges']:
            problems.append(f"no {provider} badge")
    if not checks['filter_badges'] or checks['filter_badges'][0] != 'All':
        problems.append(f"the filter bar does not start with All ({checks['filter_badges']})")
    if len(checks['filter_badges']) < 4:
        problems.append(f"the filter bar has too few badges ({checks['filter_badges']})")
    groups = [g.lower() for g in checks['groups']]
    if not any('subscription' in g for g in groups):
        problems.append(f"no Subscription group ({checks['groups']})")
    if not any('pay' in g for g in groups):
        problems.append(f"no Pay as you go group ({checks['groups']})")
    if not checks['subscription_percent']:
        problems.append('no percentage in the Subscription group')
    if not checks['pay_money']:
        problems.append('no dollar amount in the Pay as you go group')
    if checks['bars']:
        problems.append(f"{checks['bars']} bars are drawn (the row is the value itself)")
    # The number under a percentage must be of the same nature as that percentage (owner 2026-12-04).
    seen_split = seen_calls = seen_spend = False
    for row in checks['subscription_rows']:
        name = row['name'].lower()
        for tok in row['tokens']:
            if any(x in name for x in ('claude', 'chatgpt', 'codex')):
                if not SPLIT_RE.match(tok):
                    problems.append(f"{row['name']} shows {tok!r} instead of the fresh/cache split")
                seen_split = True
            elif 'minimax' in name:
                if not CALLS_RE.match(tok):
                    problems.append(f"{row['name']} shows {tok!r} instead of its call count")
                seen_calls = True
            elif 'opencode' in name:
                # its limit counts money: a token count cannot be read against it
                if not SPEND_RE.match(tok):
                    problems.append(f"{row['name']} shows {tok!r} next to a spend limit")
                seen_spend = True
            elif not (TOKENS_RE.match(tok) or SPEND_RE.match(tok)):
                problems.append(f"{row['name']} shows an unreadable number {tok!r}")
    if not seen_split:
        problems.append('no row shows the fresh/cache split')
    if not seen_calls:
        problems.append('no MiniMax row shows its call count')
    if not seen_spend:
        problems.append('no OpenCode row says that its limit counts spend')
    # the badge row filters per provider: one provider left after a filter, and a way back
    if len(checks['filter']['rows_after']) != 1 or 'chatgpt' not in checks['filter']['rows_after'][0].lower():
        problems.append(f"filtering to OpenAI still shows {checks['filter']['rows_after']}")
    if checks['filter']['active'] != 'OpenAI':
        problems.append(f"the active filter badge is {checks['filter']['active']!r}")
    # the panel must stay put while filtering: it must not move in y (owner 2026-12-03). Its height follows the rows
    # it shows, so a filter that leaves one provider makes it shorter -- that is the point of the filter.
    if checks['panel_after']['top'] != checks['panel_before']['top']:
        problems.append(f"the panel moved when filtered ({checks['panel_before']} -> {checks['panel_after']})")
    if checks['filter_reset'] < len(checks['subscription_rows']):
        problems.append(f"clearing the filter left {checks['filter_reset']} rows")
    fold = checks['fold']
    if fold['expanded_after_click'] != 'false':
        problems.append('a group does not fold when its name is clicked')
    if fold['folded_body_display'] != 'none':
        problems.append('a folded group still shows its rows')
    if fold['other_body_display'] not in ('block', 'n/a'):
        problems.append('folding one group folded another')
    # the phone: the chip is hidden and the More menu opens the sheet
    if phone.get('chip_display') != 'none':
        problems.append(f"the quota chip is still drawn on a phone ({phone.get('chip_display')})")
    if 'quota' not in phone.get('menu_entry', '').lower():
        problems.append(f"the More menu has no quota entry ({phone.get('menu_entry')!r})")
    if phone.get('title', '').strip().lower() != 'quota by provider':
        problems.append(f"the sheet did not open on a phone (title {phone.get('title')!r})")
    if not phone.get('groups'):
        problems.append('the sheet opened on a phone with no group')
    if not phone.get('filter_badges'):
        problems.append('the filter badges are missing on a phone')
    checks['problems'] = problems

    print(json.dumps(checks, indent=1))
    print(f"screenshot: {args.out}")
    print(f"filtered screenshot: {args.out.replace('.png', '-filtered.png')}")
    print(f"folded screenshot: {args.out.replace('.png', '-folded.png')}")
    print(f"phone screenshot: {phone.get('screenshot')}")
    if c.errors:
        print(f"page errors: {c.errors}", file=sys.stderr)
    return 1 if problems or c.errors else 0


if __name__ == '__main__':
    sys.exit(main())
