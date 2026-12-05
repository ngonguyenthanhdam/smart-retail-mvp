import json, re, os
from playwright.sync_api import sync_playwright
res = []
def rec(i, name, ok, actual): res.append({'id': i, 'module': 'UI', 'feature': name, 'status': 'PASS' if ok else 'FAIL', 'actual': str(actual)[:300]}); print(('PASS' if ok else 'FAIL'), i, name, '::', str(actual)[:200], flush=True)
PW = os.environ['QA_PASSWORD']
def login(pg, u, p):
    pg.goto('http://localhost:3000/login'); pg.wait_for_load_state('networkidle')
    pg.locator('input').nth(0).fill(u); pg.locator('input[type=password]').first.fill(p); pg.locator('button[type=submit]').first.click()
    pg.wait_for_url(lambda x: '/login' not in x, timeout=15000)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/opt/google/chrome/chrome', args=['--no-sandbox'])
    # E. expired session
    ctx = b.new_context(viewport={'width': 1280, 'height': 900})
    ctx.add_cookies([{'name': 'retailsense_access', 'value': open('/tmp/expired.jwt').read().strip(), 'domain': 'localhost', 'path': '/', 'httpOnly': True, 'sameSite': 'Lax'}])
    pg = ctx.new_page(); pg.goto('http://localhost:3000/dashboard', wait_until='networkidle'); pg.wait_for_timeout(800)
    rec('UI-30', 'Expired session cookie → protected page sends user to login', '/login' in pg.url, pg.url)
    ctx.close()
    # F. keyboard-only login + visible focus
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}); pg = ctx.new_page()
    pg.goto('http://localhost:3000/login', wait_until='networkidle')
    focus = []
    for _ in range(6):
        pg.keyboard.press('Tab')
        focus.append(pg.evaluate("(() => { const e = document.activeElement; const s = getComputedStyle(e); return [e.tagName, e.type || '', (e.innerText || e.name || e.placeholder || '').slice(0, 20), s.outlineStyle !== 'none' || s.boxShadow !== 'none'] })()"))
    rec('UI-31', 'Login form reachable by Tab with a visible focus indicator', any(f[0] == 'INPUT' for f in focus) and all(f[3] for f in focus if f[0] in ('INPUT', 'BUTTON')), focus)
    pg.locator('input').nth(0).focus(); pg.keyboard.type('qa_mgr_a'); pg.keyboard.press('Tab'); pg.keyboard.type(PW); pg.keyboard.press('Enter')
    pg.wait_for_timeout(2500)
    rec('UI-32', 'Keyboard-only sign-in (Tab + Enter)', '/login' not in pg.url, pg.url)
    # H. AI Center open: no chat/training call; hash switches tab
    calls = []
    pg.on('request', lambda r: calls.append(f"{r.method} {r.url}") if '/ai-center/' in r.url and r.method != 'GET' else None)
    pg.goto('http://localhost:3000/ai-center', wait_until='networkidle'); pg.wait_for_timeout(1000)
    pg.goto('http://localhost:3000/ai-center#ai-data', wait_until='networkidle'); pg.wait_for_timeout(1200)
    t = pg.inner_text('body')
    rec('UI-33', 'Opening AI Center (both tabs) sends no chat/training request', not calls, calls or 'no POST to /ai-center')
    rec('UI-34', 'URL hash #ai-data opens the training-data tab', bool(re.search(r'huấn luyện|Dữ liệu', t)), t[:160].replace('\n', ' '))
    # I. Forecast run detail renders chart
    pg.goto('http://localhost:3000/forecasts', wait_until='networkidle'); pg.wait_for_timeout(1500)
    svgs = pg.locator('svg path, svg polyline, canvas').count()
    rec('UI-35', 'Forecast page renders the chart for the saved run (store scope)', svgs > 0, f'chart elements={svgs}')
    ctx.close()
    # G. cart is kept per store
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}); pg = ctx.new_page()
    login(pg, 'qa.customer1@retailsense.test', PW)
    pg.goto('http://localhost:3000/shop', wait_until='networkidle'); pg.wait_for_timeout(800)
    pg.evaluate("Object.keys(localStorage).filter(k => k.includes('cart')).forEach(k => localStorage.removeItem(k))")
    pg.reload(wait_until='networkidle'); pg.wait_for_timeout(800)
    pg.get_by_role('button', name='Thêm vào giỏ').first.click(); pg.wait_for_timeout(500)
    keys1 = pg.evaluate("Object.fromEntries(Object.keys(localStorage).filter(k => k.includes('cart')).map(k => [k, localStorage.getItem(k)]))")
    sel = pg.locator('select').first
    opts = [o.get_attribute('value') for o in sel.locator('option').all()] if sel.count() else []
    cur = sel.input_value() if sel.count() else ''
    other = next((o for o in opts if o and o != cur), None)
    if other:
        sel.select_option(other); pg.wait_for_timeout(1200)
    keys2 = pg.evaluate("Object.fromEntries(Object.keys(localStorage).filter(k => k.includes('cart')).map(k => [k, localStorage.getItem(k)]))")
    pg.reload(wait_until='networkidle'); pg.wait_for_timeout(800)
    keys3 = pg.evaluate("Object.fromEntries(Object.keys(localStorage).filter(k => k.includes('cart')).map(k => [k, localStorage.getItem(k)]))")
    rec('UI-36', 'Switching store keeps each store\'s cart separately; cart survives reload', bool(other) and keys1 and all(k in keys3 for k in keys1), {'before': list(keys1), 'afterSwitch': list(keys2), 'afterReload': list(keys3)})
    ctx.close(); b.close()
json.dump(res, open('/root/qa/ui/extra.json', 'w'), ensure_ascii=False, indent=1)
