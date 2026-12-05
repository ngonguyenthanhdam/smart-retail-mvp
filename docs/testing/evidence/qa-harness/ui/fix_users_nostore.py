import os, re
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/opt/google/chrome/chrome', args=['--no-sandbox'])
    s = b.new_page(viewport={'width': 1280, 'height': 900})
    s.goto('http://localhost:3000/login'); s.wait_for_load_state('networkidle')
    s.locator('#identifier').fill('qa.admin'); s.locator('#password').fill(os.environ['QA_ADMIN_PASSWORD']); s.locator('button[type=submit]').click()
    s.wait_for_url(lambda x: '/login' not in x, timeout=15000)
    s.goto('http://localhost:3000/users', wait_until='networkidle'); s.wait_for_timeout(800)
    s.get_by_role('button', name=re.compile('^(Thêm|Tạo)')).first.click(); s.wait_for_timeout(1200)
    warn = s.locator('.form-warning')
    t1 = warn.inner_text() if warn.count() else ''
    s.screenshot(path='/root/qa/ui/shots/fix_users_nostore.png')
    s.locator('#user-store').select_option(index=1); s.wait_for_timeout(300)
    gone = s.locator('.form-warning').count() == 0
    print('PASS' if ('không đăng nhập được' in t1 and gone) else 'FAIL', 'FIX-UI-15 Users form warns while a staff account has no store ::', t1, '| hidden after choosing a store:', gone)
    b.close()
