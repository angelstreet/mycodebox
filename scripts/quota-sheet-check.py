#!/usr/bin/env python3
"""Headless check of the quota sheet on a running dashboard (owner 2026-12-02, extended 2026-12-03).

Opens the dashboard in a real browser, clicks the quota chip, and checks that the sheet reads by provider: one section
per provider, a Subscription group apart from an API group, a dollar amount for the API side and a percentage for the
subscription side. It writes a screenshot so the result can be looked at, not only counted.

It also checks the two entries that were missing (owner 2026-12-03):
  - the OpenRouter credit and the RunPod balance are in the sheet, as their own provider sections;
  - the sheet opens on a phone, where the quota chip is hidden: the More menu opens it.

It goes through scripts/live_check.py: every write the page tries is answered by the gate and never reaches the server
(the dashboard refuses a layout save from a headless browser anyway). The status socket is the real one -- the quota
reading arrives on it -- and the sheet only reads.

    python3 scripts/quota-sheet-check.py [--url http://127.0.0.1:7777] [--out /tmp/quota-sheet.png]
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__))))
from live_check import live_check  # noqa: E402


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

        checks['title'] = page.inner_text('.sheet.quota-sheet .sheet-title').strip()
        checks['providers'] = page.eval_on_selector_all('.qsprov-h b', 'els => els.map(e => e.textContent.trim())')
        checks['subscription_groups'] = page.eval_on_selector_all('.qstag:not(.api)', 'els => els.map(e => e.textContent.trim())')
        checks['api_groups'] = page.eval_on_selector_all('.qstag.api', 'els => els.map(e => e.textContent.trim())')
        # each group is a table: the value column is .qst-val (a % for a subscription, a $ for an API spend)
        checks['api_money'] = page.eval_on_selector_all('.qsg .qst-val', "els => els.map(e => e.textContent.trim()).filter(t => t.includes('$'))")
        checks['subscription_percent'] = page.eval_on_selector_all('.qsg .qst-val', "els => els.map(e => e.textContent.trim()).filter(t => t.endsWith('%'))")
        checks['bars'] = page.eval_on_selector_all('.qbar', 'els => els.length')
        # the API spend of the other providers: its own section, its own money
        checks['openrouter_rows'] = page.eval_on_selector_all(
            '.qsprov[data-p="openrouter"] .qst tbody tr',
            'els => els.map(e => e.innerText.replace(/\\s+/g, " ").trim())')
        checks['runpod_rows'] = page.eval_on_selector_all(
            '.qsprov[data-p="runpod"] .qst tbody tr',
            'els => els.map(e => e.innerText.replace(/\\s+/g, " ").trim())')
        checks['openrouter_text'] = page.inner_text('.qsprov[data-p="openrouter"]').replace('\n', ' ') if page.query_selector('.qsprov[data-p="openrouter"]') else ''
        checks['runpod_text'] = page.inner_text('.qsprov[data-p="runpod"]').replace('\n', ' ') if page.query_selector('.qsprov[data-p="runpod"]') else ''
        checks['openrouter_chip'] = page.inner_text('.qsprov[data-p="openrouter"] .qschip') if page.query_selector('.qsprov[data-p="openrouter"] .qschip') else ''
        checks['runpod_chip'] = page.inner_text('.qsprov[data-p="runpod"] .qschip') if page.query_selector('.qsprov[data-p="runpod"] .qschip') else ''
        # the badge row at the top filters per provider (owner 2026-12-03: "need badge at the top to filter per provider")
        checks['filter_badges'] = page.eval_on_selector_all('.qsfilter .qsfb', 'els => els.map(e => e.textContent.trim())')
        # the panel keeps one position and one height while filtering (owner 2026-12-03: "should not move in y")
        checks['panel_before'] = page.eval_on_selector('.sheet.quota-sheet', 'e => { const r = e.getBoundingClientRect(); return {top: Math.round(r.top), height: Math.round(r.height)}; }')
        page.click('.qsfilter .qsfb[data-f="openai"]')
        page.wait_for_timeout(200)
        checks['filter'] = {
            'sections_after': page.eval_on_selector_all('.qsprov', 'els => els.map(e => e.dataset.p)'),
            'active': page.inner_text('.qsfilter .qsfb.on').strip(),
        }
        checks['panel_after'] = page.eval_on_selector('.sheet.quota-sheet', 'e => { const r = e.getBoundingClientRect(); return {top: Math.round(r.top), height: Math.round(r.height)}; }')
        page.screenshot(path=args.out.replace('.png', '-filtered.png'), full_page=True)
        page.click('.qsfilter .qsfb[data-f=""]')
        page.wait_for_timeout(200)
        checks['filter_reset'] = page.eval_on_selector_all('.qsprov', 'els => els.length')
        # each provider folds away: the name is a button, and clicking it hides that provider's rows
        page.click('.qsprov .qsprov-t')
        page.wait_for_timeout(200)
        checks['fold'] = {
            'expanded_after_click': page.get_attribute('.qsprov .qsprov-t', 'aria-expanded'),
            'folded_body_display': page.eval_on_selector('.qsprov .qsb', 'e => getComputedStyle(e).display'),
            'other_body_display': page.eval_on_selector('.qsprov[data-p="openai"] .qsb', 'e => getComputedStyle(e).display') if page.query_selector('.qsprov[data-p="openai"]') else 'n/a',
        }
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
        phone['providers'] = page.eval_on_selector_all('.qsprov-h b', 'els => els.map(e => e.textContent.trim())')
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
        if provider not in checks['providers']:
            problems.append(f"no {provider} section")
    if len(checks['subscription_groups']) < 1:
        problems.append('no Subscription group')
    # one API group per provider that has one: Anthropic, OpenRouter, RunPod
    if len(checks['api_groups']) != 3:
        problems.append(f"{len(checks['api_groups'])} API groups, expected 3")
    if not checks['api_money']:
        problems.append('no dollar amount in the API group')
    if not checks['subscription_percent']:
        problems.append('no percentage in a Subscription group')
    if checks['bars']:
        problems.append(f"{checks['bars']} bars are drawn (the row is the value itself)")
    if 'OpenRouter' not in checks['providers']:
        problems.append('no OpenRouter section')
    if 'RunPod' not in checks['providers']:
        problems.append('no RunPod section')
    # A section with a reading shows money; a section without one says so honestly ("not read", "no key").
    for name, rows, text in (('OpenRouter', checks['openrouter_rows'], checks['openrouter_text']),
                              ('RunPod', checks['runpod_rows'], checks['runpod_text'])):
        if not text:
            continue
        if rows and not any('$' in r for r in rows):
            problems.append(f'the {name} section shows rows without a dollar amount')
        if not rows and 'not read' not in text and 'no API key' not in text:
            problems.append(f'the {name} section says nothing about its reading')
    if not checks['openrouter_chip'] and 'not read' not in checks['openrouter_text']:
        problems.append('the OpenRouter header shows no balance chip')
    if not checks['runpod_chip'] and 'no API key' not in checks['runpod_text']:
        problems.append('the RunPod header shows no balance chip')
    # the badge row filters per provider: All first, one badge per provider, one section after a filter, and a way back
    if not checks['filter_badges'] or checks['filter_badges'][0] != 'All':
        problems.append(f"the filter bar does not start with All ({checks['filter_badges']})")
    if len(checks['filter_badges']) < 3:
        problems.append(f"the filter bar has too few badges ({checks['filter_badges']})")
    if checks['filter']['sections_after'] != ['openai']:
        problems.append(f"filtering to OpenAI still shows {checks['filter']['sections_after']}")
    if checks['filter']['active'] != 'OpenAI':
        problems.append(f"the active filter badge is {checks['filter']['active']!r}")
    # the panel must stay put while filtering: same top and same height before and after
    if checks['panel_after'] != checks['panel_before']:
        problems.append(f"the panel moved when filtered ({checks['panel_before']} -> {checks['panel_after']})")
    if checks['filter_reset'] < 3:
        problems.append(f"clearing the filter left {checks['filter_reset']} provider sections")
    fold = checks['fold']
    if fold['expanded_after_click'] != 'false':
        problems.append('a provider does not fold when its name is clicked')
    if fold['folded_body_display'] != 'none':
        problems.append('a folded provider still shows its rows')
    if fold['other_body_display'] not in ('block', 'n/a'):
        problems.append('folding one provider folded another')
    # the phone: the chip is hidden and the More menu opens the sheet
    if phone.get('chip_display') != 'none':
        problems.append(f"the quota chip is still drawn on a phone ({phone.get('chip_display')})")
    if 'quota' not in phone.get('menu_entry', '').lower():
        problems.append(f"the More menu has no quota entry ({phone.get('menu_entry')!r})")
    if phone.get('title', '').strip().lower() != 'quota by provider':
        problems.append(f"the sheet did not open on a phone (title {phone.get('title')!r})")
    if not phone.get('providers'):
        problems.append('the sheet opened on a phone with no provider')
    if not phone.get('filter_badges'):
        problems.append('the filter badges are missing on a phone')
    checks['problems'] = problems

    print(json.dumps(checks, indent=1))
    print(f"screenshot: {args.out}")
    print(f"phone screenshot: {phone.get('screenshot')}")
    if c.errors:
        print(f"page errors: {c.errors}", file=sys.stderr)
    return 1 if problems or c.errors else 0


if __name__ == '__main__':
    sys.exit(main())
