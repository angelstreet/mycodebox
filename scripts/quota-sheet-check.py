#!/usr/bin/env python3
"""Headless check of the quota sheet on a running dashboard (owner 2026-12-02).

Opens the dashboard in a real browser, clicks the quota chip, and checks that the sheet reads by provider: one section
per provider, a Subscription group apart from an API group, a dollar amount for the API side and a percentage for the
subscription side. It writes a screenshot so the result can be looked at, not only counted.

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
    ap.add_argument('--url', default=os.environ.get('GHOSTY_URL') or 'http://127.0.0.1:7777')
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
        checks['api_money'] = page.eval_on_selector_all('.qsg .qsrow-p', "els => els.map(e => e.textContent.trim()).filter(t => t.includes('$'))")
        checks['subscription_percent'] = page.eval_on_selector_all('.qsg .qsrow-p', "els => els.map(e => e.textContent.trim()).filter(t => t.endsWith('%'))")
        checks['bars'] = page.eval_on_selector_all('.qsrow .qbar', 'els => els.length')
        # the API spend of the other providers: its own section, its own money
        checks['openrouter_rows'] = page.eval_on_selector_all(
            '.qsprov[data-p="openrouter"] .qsrow',
            'els => els.map(e => e.innerText.replace(/\\s+/g, " ").trim())')
        checks['runpod_rows'] = page.eval_on_selector_all(
            '.qsprov[data-p="runpod"] .qsrow',
            'els => els.map(e => e.innerText.replace(/\\s+/g, " ").trim())')
        checks['openrouter_text'] = page.inner_text('.qsprov[data-p="openrouter"]').replace('\n', ' ') if page.query_selector('.qsprov[data-p="openrouter"]') else ''
        checks['runpod_text'] = page.inner_text('.qsprov[data-p="runpod"]').replace('\n', ' ') if page.query_selector('.qsprov[data-p="runpod"]') else ''
        checks['openrouter_chip'] = page.inner_text('.qsprov[data-p="openrouter"] .qschip') if page.query_selector('.qsprov[data-p="openrouter"] .qschip') else ''
        checks['runpod_chip'] = page.inner_text('.qsprov[data-p="runpod"] .qschip') if page.query_selector('.qsprov[data-p="runpod"] .qschip') else ''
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
    if not checks['api_money']:
        problems.append('no dollar amount in the API group')
    if not checks['subscription_percent']:
        problems.append('no percentage in a Subscription group')
    if checks['bars']:
        problems.append(f"{checks['bars']} bars are drawn (the row is the value itself)")
    fold = checks['fold']
    if fold['expanded_after_click'] != 'false':
        problems.append('a provider does not fold when its name is clicked')
    if fold['folded_body_display'] != 'none':
        problems.append('a folded provider still shows its rows')
    if fold['other_body_display'] not in ('block', 'n/a'):
        problems.append('folding one provider folded another')
    checks['problems'] = problems
    checks['blocked_writes'] = len(c.blocked)
    checks['page_errors'] = c.errors

    print(json.dumps(checks, indent=1))
    print(f"screenshot: {args.out}")
    if c.errors:
        print(f"page errors: {c.errors}", file=sys.stderr)
    return 1 if problems or c.errors else 0


if __name__ == '__main__':
    sys.exit(main())
