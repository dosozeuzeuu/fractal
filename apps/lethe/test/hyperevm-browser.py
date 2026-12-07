# Browser end-to-end on the local HyperEVM stand-in: shield, then a private send proven in Chromium.
# Run test/hyperevm-chain.sh, build the app, start test/hyperevm-serve.mts 4310, then: python3 test/hyperevm-browser.py [fake]
# ("fake" makes the verifier check reject the first proof, to exercise the engine fallback).
import asyncio, json
from playwright.async_api import async_playwright
USER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
SHIM = """
window.ethereum = { request: async ({method, params}) => {
  if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['%s'];
  if (method === 'eth_chainId') return '0x3e7';
  if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return null;
  const r = await fetch('http://127.0.0.1:8549', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json(); if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code }); return j.result;
} };
""" % USER
import sys
FAKE = len(sys.argv) > 1
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--enable-features=SharedArrayBuffer'])
        ctx = await b.new_context(viewport={'width': 900, 'height': 1400})
        await ctx.add_init_script(SHIM)
        pg = await ctx.new_page(); logs = []
        pg.on('console', lambda m: logs.append(f'{m.type}: {m.text}'[:300]))
        pg.on('pageerror', lambda e: logs.append('pageerror ' + str(e)[:300]))
        reports = []
        async def rep(route):
            try: reports.append(route.request.post_data[:400])
            except Exception: pass
            await route.fulfill(status=200, body='{}')
        await ctx.route('**/api/report', rep)
        state = {'faked': 0}
        async def rpc(route):
            body = route.request.post_data or ''
            if FAKE and '0xea50d0e4' in body and state['faked'] == 0:
                state['faked'] = 1
                j = json.loads(body); rid = j['id'] if isinstance(j, dict) else j[0]['id']
                return await route.fulfill(status=200, content_type='application/json', headers={'access-control-allow-origin': '*'}, body=json.dumps({'jsonrpc': '2.0', 'id': rid, 'result': '0x' + '0' * 64}))
            await route.continue_()
        await ctx.route('http://127.0.0.1:8550/**', rpc)
        await pg.goto('http://127.0.0.1:4310/app?net=hyperevm')
        print('isolated', await pg.evaluate('crossOriginIsolated'))
        await pg.click('text=Connect wallet'); await pg.wait_for_selector('text=Sign and turn on privacy', timeout=30000)
        await pg.click('text=Sign and turn on privacy'); await pg.wait_for_selector('text=Private balance', timeout=120000)
        await pg.get_by_role('tab', name='Shield').click()
        amt = pg.locator('input[inputmode="decimal"]').first
        await amt.fill('0.05'); await pg.get_by_role('button', name='Shield', exact=True).click()
        await pg.wait_for_selector('text=Shielded', timeout=120000); print('shielded')
        lth = await pg.evaluate("[...document.querySelectorAll('*')].map(e=>e.childElementCount===0?(e.textContent||e.value||''):'').find(t=>t.trim().startsWith('lth1'))")
        print('lth', (lth or '')[:20])
        await pg.get_by_role('tab', name='Send').click()
        await pg.fill('input[placeholder="0x… or lth1…"]', lth.strip())
        await pg.locator('input[inputmode="decimal"]').first.fill('0.005')
        await pg.get_by_role('button', name='Send privately').click()
        for _ in range(240):
            st = await pg.locator('.status').first.text_content() if await pg.locator('.status').count() else ''
            if st and ('Sent' in st or 'sent' in st.lower() or 'error' in (await pg.locator('.status').first.get_attribute('class') or '')): break
            await pg.wait_for_timeout(1000)
        print('STATUS:', st)
        print('REPORTS:', [r for r in reports if 'proof' in r or 'send' in r][-6:])
        await b.close()
asyncio.run(main())
