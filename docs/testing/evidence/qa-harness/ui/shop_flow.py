import os
import json, re
from playwright.sync_api import sync_playwright
res = []
def rec(i, name, ok, actual): res.append({'id': i, 'name': name, 'status': 'PASS' if ok else 'FAIL', 'actual': str(actual)[:300]}); print(('PASS' if ok else 'FAIL'), i, name, '::', str(actual)[:220], flush=True)
def login(pg, u, p):
    pg.goto('http://localhost:3000/login'); pg.wait_for_load_state('networkidle')
    pg.locator('input').nth(0).fill(u); pg.locator('input[type=password]').first.fill(p); pg.locator('button[type=submit]').first.click()
    pg.wait_for_url(lambda x: '/login' not in x, timeout=15000)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/opt/google/chrome/chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://localhost:3000/shop', wait_until='networkidle'); pg.wait_for_timeout(600)
    pg.get_by_placeholder('Tìm sản phẩm').fill('QA Sữa'); pg.get_by_placeholder('Tìm sản phẩm').press('Enter'); pg.wait_for_timeout(2000)
    t = pg.inner_text('body')
    rec('UI-20', 'Guest (mobile 390px): search shows store price', '15.000' in t or '20.000' in t, re.findall(r'QA Sữa[^\n]*|\d+\.\d{3} ?đ?', t)[:6])
    pg.get_by_role('button', name='Thêm vào giỏ').first.click(); pg.wait_for_timeout(500)
    pg.goto('http://localhost:3000/shop/checkout', wait_until='networkidle'); pg.wait_for_timeout(800)
    rec('UI-21', 'Guest checkout requires sign-in', '/login' in pg.url or 'Đăng nhập' in pg.inner_text('body'), pg.url)
    login(pg, 'qa.customer1@retailsense.test', os.environ['QA_PASSWORD'])
    pg.goto('http://localhost:3000/shop', wait_until='networkidle'); pg.wait_for_timeout(600)
    pg.get_by_placeholder('Tìm sản phẩm').fill('QA Sữa'); pg.get_by_placeholder('Tìm sản phẩm').press('Enter'); pg.wait_for_timeout(2000)
    add = pg.get_by_role('button', name='Thêm vào giỏ').first
    add.click(); pg.wait_for_timeout(300)
    pg.goto('http://localhost:3000/shop/checkout', wait_until='networkidle'); pg.wait_for_timeout(1000)
    pg.screenshot(path='/root/qa/ui/shots/flow_checkout_390.png', full_page=True)
    ct = pg.inner_text('body')
    rec('UI-22', 'Checkout page shows cart line and total', 'Tổng thanh toán' in ct and ' × ' in ct, re.sub(r'\s+', ' ', ct)[:220])
    radios = [ (e.get_attribute('value'), e.get_attribute('name')) for e in pg.locator('input[type=radio]').all()]
    btns = [e.inner_text()[:30] for e in pg.get_by_role('button').all()]
    print('radios', radios, 'buttons', btns)
    # delivery is the default: blank address must be refused on submit
    pg.get_by_text('Giao tận nơi').first.click(); pg.wait_for_timeout(200)
    pg.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)'); pg.wait_for_timeout(200); pg.get_by_role('button', name=re.compile('đặt hàng', re.I)).last.click(); pg.wait_for_timeout(1000)
    vt = ' | '.join(e.inner_text() for e in pg.locator('[role=alert]').all())
    invalid = pg.evaluate("[...document.querySelectorAll('input,textarea')].filter(e=>!e.checkValidity() || e.getAttribute('aria-invalid')==='true').map(e=>e.name||e.id||e.placeholder)")
    rec('UI-23', 'Delivery without address shows validation, no order created', '/shop/checkout' in pg.url and (bool(vt) or bool(invalid)), (vt or '') + ' invalid=' + str(invalid))
    pg.get_by_text('Nhận tại cửa hàng').first.click(); pg.wait_for_timeout(200)
    pg.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)'); pg.wait_for_timeout(200); pg.get_by_role('button', name=re.compile('đặt hàng', re.I)).last.click(); pg.wait_for_timeout(2500)
    pg.screenshot(path='/root/qa/ui/shots/flow_order_placed_390.png', full_page=True)
    ot = pg.inner_text('body')
    m = re.search(r'DH\d{6}-[0-9A-F]{8}', ot)
    rec('UI-24', 'Pickup/cash order placed and order detail shown', bool(m), (m.group(0) if m else '') + ' ' + pg.url)
    pg.goto('http://localhost:3000/account/orders', wait_until='networkidle'); pg.wait_for_timeout(800)
    at = pg.inner_text('body')
    rec('UI-25', 'My orders lists the new order', bool(m) and m.group(0) in at, re.findall(r'DH\d{6}-[0-9A-F]{8}', at)[:3])
    rec('UI-26', 'No uncaught page errors (customer flow)', not errs, errs[:3])
    order_no = m.group(0) if m else ''
    ctx.close()
    # staff handles it in /orders
    ctx2 = b.new_context(viewport={'width': 1280, 'height': 900}); pg2 = ctx2.new_page()
    login(pg2, 'qa_staff_a4', os.environ['QA_PASSWORD'])
    pg2.goto('http://localhost:3000/orders', wait_until='networkidle'); pg2.wait_for_timeout(800)
    st = pg2.inner_text('body')
    rec('UI-27', 'Store staff sees the new order in the queue', order_no in st, order_no)
    if order_no:
        pg2.get_by_text(order_no).first.click(); pg2.wait_for_timeout(800)
        pg2.screenshot(path='/root/qa/ui/shots/flow_staff_order_detail.png')
        print('order buttons', [e.inner_text()[:30] for e in pg2.get_by_role('button').all()][-12:])
    json.dump({'order': order_no}, open('/root/qa/ui/order.json', 'w'))
    ctx2.close(); b.close()
json.dump(res, open('/root/qa/ui/shop_flow.json', 'w'), ensure_ascii=False, indent=1)
