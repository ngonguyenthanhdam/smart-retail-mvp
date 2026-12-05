import os
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/opt/google/chrome/chrome', args=['--no-sandbox'])
    for w, h in [(360, 740), (390, 844), (430, 932), (768, 1024), (1280, 800)]:
        ctx = b.new_context(viewport={'width': w, 'height': h}, is_mobile=w < 768, has_touch=w < 768)
        pg = ctx.new_page()
        pg.goto('http://localhost:3000/login'); pg.wait_for_load_state('networkidle')
        pg.locator('input').nth(0).fill('qa.customer2@retailsense.test'); pg.locator('input[type=password]').first.fill(os.environ['QA_PASSWORD'] + '2'); pg.locator('button[type=submit]').first.click()
        pg.wait_for_url(lambda x: '/login' not in x)
        pg.goto('http://localhost:3000/shop', wait_until='networkidle'); pg.wait_for_timeout(500)
        pg.get_by_role('button', name='Thêm vào giỏ').first.click(); pg.wait_for_timeout(300)
        pg.goto('http://localhost:3000/shop/checkout', wait_until='networkidle'); pg.wait_for_timeout(800)
        res = pg.evaluate('''async () => {
          const out = [];
          const btn = [...document.querySelectorAll('button')].find(b => /Xác nhận đặt hàng/.test(b.textContent));
          const fab = document.querySelector('.shop-assistant-launcher');
          const max = document.documentElement.scrollHeight - innerHeight;
          for (let y = 0; y <= max + 1; y += 20) {
            window.scrollTo(0, y); await new Promise(r => requestAnimationFrame(() => r()));
            const r = btn.getBoundingClientRect();
            if (r.bottom <= 0 || r.top >= innerHeight) continue;
            const visibleTop = Math.max(r.top, 0), visibleBottom = Math.min(r.bottom, innerHeight);
            const cy = (visibleTop + visibleBottom) / 2;
            const hit = document.elementFromPoint(r.left + r.width / 2, cy);
            out.push(fab.contains(hit) ? 1 : 0);
          }
          window.scrollTo(0, max); await new Promise(r => setTimeout(r, 100));
          const r = btn.getBoundingClientRect(), f = fab.getBoundingClientRect();
          return { positionsVisible: out.length, positionsCovered: out.reduce((a, b) => a + b, 0), atBottom: { btn: [r.left, r.top, r.right, r.bottom].map(Math.round), fab: [f.left, f.top, f.right, f.bottom].map(Math.round) }, max };
        }''')
        pg.screenshot(path=f'/root/qa/ui/shots/fab_checkout_full_{w}.png')
        print(w, res, flush=True)
        ctx.close()
    b.close()
