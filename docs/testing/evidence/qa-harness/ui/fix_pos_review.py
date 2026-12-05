import os, re
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/opt/google/chrome/chrome', args=['--no-sandbox'])
    s = b.new_page(viewport={'width': 1280, 'height': 900})
    s.goto('http://localhost:3000/login'); s.wait_for_load_state('networkidle')
    s.locator('#identifier').fill('qa_staff_a2'); s.locator('#password').fill(os.environ['QA_PASSWORD']); s.locator('button[type=submit]').click()
    s.wait_for_url(lambda x: '/login' not in x, timeout=15000)
    s.goto('http://localhost:3000/sales', wait_until='networkidle'); s.wait_for_timeout(2500)
    body = s.inner_text('body')
    s.screenshot(path='/root/qa/ui/shots/fix_pos_review.png')
    ok = 'cần quản lý cửa hàng đối soát' in body and 'Thời gian còn lại' not in body
    print('PASS' if ok else 'FAIL', 'FIX-UI-14 POS shows "needs manager review" instead of the countdown ::', re.sub(r'\s+', ' ', body)[:400])
    b.close()
