import os
import json, re, time
from playwright.sync_api import sync_playwright, expect
res = []
def rec(i, name, ok, actual): res.append({'id': i, 'name': name, 'status': 'PASS' if ok else 'FAIL', 'actual': actual}); print(('PASS' if ok else 'FAIL'), i, name, '::', actual, flush=True)
def login(pg, u, p):
    pg.goto('http://localhost:3000/login'); pg.wait_for_load_state('networkidle')
    pg.locator('input').nth(0).fill(u); pg.locator('input[type=password]').first.fill(p); pg.locator('button[type=submit]').first.click()
    pg.wait_for_url(lambda x: '/login' not in x, timeout=15000)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/opt/google/chrome/chrome', args=['--no-sandbox'])
    pg = b.new_page(viewport={'width': 1280, 'height': 900})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    # login validation
    pg.goto('http://localhost:3000/login'); pg.wait_for_load_state('networkidle')
    pg.locator('button[type=submit]').first.click(); pg.wait_for_timeout(500)
    rec('UI-01', 'Login: empty form is blocked client-side', '/login' in pg.url, pg.url)
    pg.locator('input').nth(0).fill('qa_staff_a4'); pg.locator('input[type=password]').first.fill('wrong-password!'); pg.locator('button[type=submit]').first.click(); pg.wait_for_timeout(1200)
    body = ' | '.join(e.inner_text() for e in pg.locator('[role=alert]').all()) or pg.inner_text('body')[-300:]
    rec('UI-02', 'Login: wrong password shows a message, stays on login', '/login' in pg.url and bool(re.search(r'không đúng|chưa đúng|không hợp lệ|Invalid|incorrect', body, re.I)), re.sub(r'\s+', ' ', body)[:200])
    login(pg, 'qa_staff_a4', os.environ['QA_PASSWORD'])
    rec('UI-03', 'STAFF lands on POS after login', pg.url.endswith('/sales'), pg.url)
    pg.goto('http://localhost:3000/sales', wait_until='networkidle'); pg.wait_for_timeout(600)
    add = pg.get_by_role('button', name=re.compile('^Thêm QA Sữa hộp'))
    label = add.get_attribute('aria-label') or add.inner_text()
    unit = int(re.search(r'([\d.]+) VND', label).group(1).replace('.', ''))
    add.click(); add.click(); pg.wait_for_timeout(300)
    total_txt = pg.get_by_text(re.compile('Tổng thanh toán')).first.locator('xpath=..').inner_text()
    want = f"{2*unit:,}".replace(',', '.')
    rec('UI-04', f'POS: add item twice → cart total 2 × {unit:,} đ', want in total_txt, total_txt.replace('\n', ' '))
    pg.screenshot(path='/root/qa/ui/shots/flow_pos_cart.png')
    sel = pg.locator('select')
    opts = [o.inner_text() for o in sel.first.locator('option').all()] if sel.count() else []
    rec('UI-05', 'POS: payment method selector lists Cash and ZaloPay Sandbox only (no MoMo)', any('ZaloPay' in o for o in opts) and not any('MoMo' in o for o in opts), opts)
    pg.get_by_role('button', name='Hoàn tất bán hàng').click(); pg.wait_for_timeout(600)
    pg.screenshot(path='/root/qa/ui/shots/flow_pos_confirm.png')
    dialog_text = pg.inner_text('body')
    btns = [e.inner_text() for e in pg.get_by_role('button').all() if re.search('Xác nhận|Kiểm tra', e.inner_text())]
    confirm = pg.get_by_role('button', name=re.compile('^Xác nhận'))
    t0 = time.time()
    confirm.last.click(); pg.wait_for_timeout(1500)
    pg.screenshot(path='/root/qa/ui/shots/flow_pos_invoice.png')
    after = pg.inner_text('body')
    m = re.search(r'HD\d{4,}', after)
    rec('UI-06', 'POS: cash checkout shows invoice with short code', bool(m), (m.group(0) if m else '') + ' dialog buttons=' + str(btns))
    # ZaloPay flow
    pg.goto('http://localhost:3000/sales', wait_until='networkidle'); pg.wait_for_timeout(500)
    pg.get_by_role('button', name=re.compile('^Thêm QA Sữa hộp')).click()
    if sel.count():
        z = [o.get_attribute('value') for o in sel.first.locator('option').all() if 'ZaloPay' in o.inner_text()]
        sel.first.select_option(z[0])
    pg.get_by_role('button', name='Hoàn tất bán hàng').click(); pg.wait_for_timeout(500)
    pg.wait_for_timeout(2500)
    pg.screenshot(path='/root/qa/ui/shots/flow_pos_zalopay_qr.png')
    zt = pg.inner_text('body')
    ref = re.search(r'\d{6}_[0-9a-f]{32}', zt)
    rec('UI-07', 'POS: ZaloPay dialog shows amount = cart total, QR and countdown', f"{unit:,}".replace(',', '.') + ' VND' in zt and bool(pg.locator('svg[title], svg title').count() or pg.locator('[role=dialog] svg').count()) and 'Thời gian còn lại' in zt and bool(ref), re.sub(r'\s+', ' ', zt)[-260:])
    if ref:
        json.dump({ref.group(0): 'paid'}, open('/root/qa/zp-state.json', 'w'))
        for _ in range(25):
            pg.wait_for_timeout(1000)
            if re.search(r'HD\d{4,}', pg.inner_text('body')) or 'Đã thanh toán' in pg.inner_text('body'): break
        pg.screenshot(path='/root/qa/ui/shots/flow_pos_zalopay_paid.png')
        pt = pg.inner_text('body')
        rec('UI-08', 'POS: dialog turns into invoice once Sandbox payment is verified', bool(re.search(r'HD\d{4,}', pt)) or 'Đã thanh toán' in pt, re.sub(r'\s+', ' ', pt)[:200])
        json.dump({}, open('/root/qa/zp-state.json', 'w'))
    # history
    pg.goto('http://localhost:3000/sales/history', wait_until='networkidle'); pg.wait_for_timeout(800)
    ht = pg.inner_text('body')
    rec('UI-09', 'Sales history lists the new invoices with STT and short codes', bool(re.search(r'HD\d{4,}', ht)), re.findall(r'HD\d{4,}', ht)[:5])
    # language switch
    pg.get_by_role('button', name='English').click(); pg.wait_for_timeout(500)
    et = pg.inner_text('body')
    rec('UI-10', 'VI → EN switch keeps the page and translates labels', pg.url.endswith('/sales/history') and bool(re.search(r'Sales history|Sales', et)), et[:120].replace('\n', ' '))
    pg.get_by_role('button', name='Tiếng Việt').click()
    rec('UI-11', 'No uncaught page errors during POS flows', not errs, errs[:3])
    # logout & back
    pg.get_by_role('button', name='Đăng xuất').click(); pg.wait_for_timeout(800)
    pg.goto('http://localhost:3000/sales', wait_until='networkidle'); pg.wait_for_timeout(500)
    rec('UI-12', 'After logout, protected page redirects to login', '/login' in pg.url, pg.url)
    b.close()
json.dump(res, open('/root/qa/ui/pos_flow.json', 'w'), ensure_ascii=False, indent=1)
