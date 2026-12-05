import os
# Live UI sweep against the isolated QA stack (frontend :3000 → backend :3001).
import json, time, sys
from playwright.sync_api import sync_playwright
BASE = 'http://localhost:3000'
PW = os.environ['QA_PASSWORD']
ACCOUNTS = {'ADMIN': ('qa.admin', os.environ['QA_ADMIN_PASSWORD']), 'STORE_MANAGER': ('qa_mgr_a', PW), 'STAFF': ('qa_staff_a3', PW), 'CUSTOMER': ('qa.customer1@retailsense.test', PW)}
PAGES = {
  'ANON': ['/login', '/register', '/forgot-password', '/shop'],
  'ADMIN': ['/dashboard', '/stores', '/users', '/products', '/products/units', '/products/store-settings', '/inventory', '/purchases', '/sales/history', '/orders', '/expenses', '/forecasts', '/ai-center', '/replenishment', '/alerts'],
  'STORE_MANAGER': ['/dashboard', '/products', '/products/store-settings', '/inventory', '/purchases', '/sales/history', '/orders', '/promotions', '/expenses', '/forecasts', '/ai-center', '/replenishment', '/alerts'],
  'STAFF': ['/sales', '/sales/history', '/products', '/inventory', '/orders'],
  'CUSTOMER': ['/shop', '/shop/checkout', '/account/orders'],
}
DENIED = {'ANON': ['/dashboard', '/sales', '/account/orders'], 'STORE_MANAGER': ['/stores', '/users'], 'STAFF': ['/dashboard', '/purchases', '/expenses', '/users'], 'CUSTOMER': ['/dashboard', '/sales', '/users'], 'ADMIN': ['/promotions', '/sales']}
ALL = [360, 390, 430, 768, 1024, 1280, 1440, 1920]
KEY = {'/dashboard', '/sales', '/shop', '/shop/checkout', '/account/orders', '/orders', '/login', '/products', '/inventory'}
out = []
def login(page, role):
    u, p = ACCOUNTS[role]
    page.goto(BASE + '/login')
    page.wait_for_load_state('networkidle')
    page.locator('input').nth(0).fill(u)
    page.locator('input[type=password]').first.fill(p)
    page.locator('button[type=submit]').first.click()
    page.wait_for_url(lambda url: '/login' not in url, timeout=15000)
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path='/opt/google/chrome/chrome', args=['--no-sandbox'])
    for role in PAGES:
        ctx = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='vi-VN')
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)[:200]))
        page.on('console', lambda m: errors.append('console: ' + m.text[:200]) if m.type == 'error' else None)
        bad = []
        page.on('response', lambda r: bad.append(f'{r.status} {r.request.method} {r.url[:120]}') if r.status >= 500 else None)
        if role != 'ANON':
            login(page, role)
        for path in PAGES[role]:
            widths = ALL if path in KEY else [360, 768, 1440]
            for w in widths:
                errors.clear(); bad.clear()
                page.set_viewport_size({'width': w, 'height': 900 if w > 500 else 780})
                t0 = time.time()
                page.goto(BASE + path, wait_until='networkidle', timeout=45000)
                page.wait_for_timeout(400)
                ms = int((time.time() - t0) * 1000)
                m = page.evaluate('''() => {
                  const de = document.documentElement;
                  const over = [];
                  for (const el of document.querySelectorAll('body *')) {
                    const r = el.getBoundingClientRect();
                    if (r.width && r.right > window.innerWidth + 1 && getComputedStyle(el).position !== 'fixed') {
                      let p = el.parentElement, clipped = false;
                      while (p) { const s = getComputedStyle(p); if (['auto','scroll','hidden','clip'].includes(s.overflowX)) { clipped = true; break; } p = p.parentElement; }
                      if (!clipped) over.push((el.tagName + '.' + (el.className?.baseVal ?? el.className ?? '')).slice(0, 80));
                    }
                  }
                  return { sw: de.scrollWidth, iw: window.innerWidth, url: location.pathname, over: over.slice(0, 5), h1: (document.querySelector('h1')?.textContent || '').slice(0, 60),
                           text: document.body.innerText.slice(0, 50000).includes('Application error') };
                }''')
                shot = None
                if w in (390, 1440) or m['sw'] > m['iw'] + 1:
                    shot = f'/root/qa/ui/shots/{role}{path.replace("/", "_")}_{w}.png'
                    page.screenshot(path=shot, full_page=False)
                out.append({'role': role, 'path': path, 'width': w, 'ms': ms, 'landed': m['url'], 'scrollWidth': m['sw'], 'overflow': m['sw'] > m['iw'] + 1, 'overflowEls': m['over'], 'h1': m['h1'], 'errors': list(errors), 'server5xx': list(bad), 'appError': m['text'], 'shot': shot})
                print(role, path, w, ms, 'OVERFLOW' if m['sw'] > m['iw'] + 1 else '', m['url'] if m['url'] != path else '', ('ERR ' + '; '.join(errors)[:160]) if errors else '', flush=True)
        for path in DENIED.get(role, []):
            page.set_viewport_size({'width': 1440, 'height': 900})
            page.goto(BASE + path, wait_until='networkidle')
            page.wait_for_timeout(500)
            out.append({'role': role, 'path': path, 'denied_check': True, 'landed': page.evaluate('location.pathname'), 'body': page.evaluate('document.body.innerText.slice(0,200)')})
            print('DENIED', role, path, '->', page.evaluate('location.pathname'), flush=True)
        ctx.close()
    browser.close()
json.dump(out, open('/root/qa/ui/responsive.json', 'w'), ensure_ascii=False, indent=1)
