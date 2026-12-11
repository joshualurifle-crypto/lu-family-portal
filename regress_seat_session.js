/* D. 座位身分 + 離座／結束牌局（Hold'em 試玩 2026-12-11 · P0 x2）
 * 真的起一個伺服器、走 HTTP + SSE，驗證上線的路徑。
 *
 *   node regress_seat_session.js
 */
const { spawn } = require('child_process');
const http = require('http');

const PORT = 3119;
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (x ? '  → ' + x : '')); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function post(path, data) {
  return new Promise((res) => {
    const body = JSON.stringify(data || {});
    const req = http.request({ host: '127.0.0.1', port: PORT, path, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (r) => {
      let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { res({ raw: b }); } });
    });
    req.end(body);
  });
}
function sse(q) {
  const c = { last: null, req: null };
  c.req = http.get({ host: '127.0.0.1', port: PORT, path: '/events' + (q ? '?' + q : '') }, (r) => {
    let buf = '';
    r.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data: '));
        if (line) { try { c.last = JSON.parse(line.slice(6)); } catch (e) { /* ignore */ } }
      }
    });
  });
  c.req.on('error', () => {});
  c.close = () => { try { c.req.destroy(); } catch (e) { /* ignore */ } };
  return c;
}
async function until(fn, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch (e) { /* not yet */ } await sleep(40); }
  return false;
}
const roster = (h) => h.last.pub.roster;

(async () => {
  const srv = spawn(process.execPath, [__dirname + '/lu_family_portal.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  await sleep(1200);
  try {
    const host = sse(null);
    const DD = await post('/api/join', { name: 'DD Test', cid: 'cid-dd' });

    console.log('— P0 一支手機一個座位');
    // rapid double-tap: two requests in flight at once, same browser
    const [a1, a2] = await Promise.all([post('/api/join', { name: '', cid: 'cid-joshua' }), post('/api/join', { name: '', cid: 'cid-joshua' })]);
    ok('連點兩下 → 同一個 token', a1.token && a1.token === a2.token, a1.token + ' / ' + a2.token);
    await until(() => roster(host).length === 2);
    ok('大螢幕只多一個座位', roster(host).length === 2, roster(host).map((p) => p.name).join(','));
    const a3 = await post('/api/join', { name: '', cid: 'cid-joshua' });                 // retry / rescan
    ok('重試／重掃 → 同一個座位', a3.token === a1.token);
    const a4 = await post('/api/join', { cid: 'cid-joshua', resume: true });              // refresh
    ok('重新整理 → 同一個座位', a4.token === a1.token);
    const a5 = await post('/api/join', { token: a1.token, resume: true });                // old phone: token only
    ok('只有 token 的舊手機也認得回來', a5.token === a1.token);
    const n0 = await post('/api/join', { cid: 'cid-nobody', resume: true });
    ok('載入頁面（resume）不會開新座位', n0.none === true && roster(host).length === 2);
    const B = await post('/api/join', { name: 'Cindy', cid: 'cid-cindy' });                // second phone, same Wi-Fi
    ok('另一支手機 → 另一個座位', B.token && B.token !== a1.token);
    await until(() => roster(host).length === 3);
    ok('三個人三個座位', roster(host).length === 3);

    const pj = sse('token=' + a1.token);
    await until(() => pj.last && pj.last.you);
    ok('手機知道自己是 You · Seat 2', pj.last.you && pj.last.you.seat === 2, JSON.stringify(pj.last.you));
    const rn = await post('/api/rename', { token: a1.token, name: 'Joshua' });
    ok('大廳就能改名', rn.name === 'Joshua');
    await until(() => roster(host)[1].name === 'Joshua');
    ok('新名字同步到大螢幕', roster(host)[1].name === 'Joshua');

    const pc = sse('token=' + B.token);
    await until(() => roster(host)[2].live === true);
    pc.close();
    await until(() => roster(host)[2].live === false);
    ok('手機一關，大螢幕立刻顯示暫離（live=false）', roster(host)[2].live === false);

    console.log('— P0 離座 ≠ 結束牌局');
    await post('/api/portal', { game: 'poker' });
    await until(() => host.last.setup.game === 'poker');
    ok('只選遊戲不算 LIVE', host.last.setup.running === false);
    await post('/api/start', { stack: 1000, ai: 3 });
    await until(() => host.last.setup.running === true);
    ok('開局後 running=true', host.last.setup.running === true);
    ok('三個 AI 都上桌', host.last.pub.players.filter((p) => p.isAI).length === 3);

    const lv = await post('/api/leave', { token: a1.token });
    ok('牌局中離座 → 位子保留給電腦', lv.held === true);
    await until(() => roster(host)[1].left === true);
    ok('大螢幕：已離座 + 電腦代打', roster(host)[1].left && roster(host)[1].auto);
    pj.close();
    const w = sse('cid=cid-joshua');                    // phone now watches without a token
    await until(() => w.last && w.last.you);
    ok('手機（沒 token）看得到：自己的位子被保留、電腦在打', w.last.you && w.last.you.held && w.last.you.auto);
    const r1 = await post('/api/join', { cid: 'cid-joshua', resume: true });
    ok('重新整理不會偷偷回座', r1.held === true && !r1.token);
    const sw = await post('/api/portal', { game: 'mahjong' });
    ok('牌局中換遊戲擋住，並指向「結束牌局」', /End session/.test(sw.error || ''));

    const back = await post('/api/join', { cid: 'cid-joshua' });
    ok('按「回到我的座位」→ 同一個座位', back.token === a1.token);
    const pj2 = sse('token=' + a1.token);
    await until(() => roster(host)[1].auto === false);
    ok('回座後電腦交還', roster(host)[1].auto === false && roster(host)[1].left === false);

    await post('/api/leave', { token: a1.token });        // leave again mid-hand, then host ends
    pj2.close();
    await until(() => roster(host)[1].left === true);
    const es = await post('/api/endsession', {});
    ok('結束牌局 ok', es.ok === 1);
    await until(() => host.last.setup.running === false && host.last.game === null);
    ok('大螢幕：沒有 LIVE、回大廳', host.last.setup.running === false && host.last.game === null);
    ok('已離座的位子清掉（沒有幽靈座位）', !roster(host).some((p) => p.name === 'Joshua'), roster(host).map((p) => p.name).join(','));
    ok('沒有電腦代打殘留', !roster(host).some((p) => p.auto || p.left));
    ok('AI 下桌', host.last.pub.players.every((p) => !p.isAI));
    ok('戰績保留（上一場戰績）', host.last.setup.lastStandings && host.last.setup.lastStandings.players.length === 6);
    await until(() => w.last && w.last.you === null && w.last.setup.running === false);
    ok('手機同步：沒有 LIVE、沒有被保留的位子', w.last.you === null && w.last.setup.running === false);
    const sw2 = await post('/api/portal', { game: 'mahjong' });
    ok('可以選下一個遊戲', sw2.ok === 1 && !sw2.error);
    await until(() => host.last.game === 'mahjong');
    ok('選了麻將，還沒開始 → 不是 LIVE', host.last.setup.running === false);
    const again = await post('/api/join', { cid: 'cid-joshua' });
    ok('同一支手機再入座 → 一個新座位', again.token && roster(host).length <= 4);
    await until(() => roster(host).filter((p) => p.name.startsWith('Joshua') || p.name.startsWith('Player')).length === 1);
    ok('仍然只有一個 Joshua 座位', roster(host).filter((p) => p.name === 'Joshua' || p.name.startsWith('Player')).length === 1,
      roster(host).map((p) => p.name).join(','));

    console.log('— 大廳離座 = 直接讓出座位');
    await post('/api/portal', { game: null });
    const lv2 = await post('/api/leave', { token: B.token });
    await until(() => !roster(host).some((p) => p.name === 'Cindy'));
    ok('大廳離座 → 座位釋出', lv2.held === false && !roster(host).some((p) => p.name === 'Cindy'));

    host.close(); w.close();
  } finally {
    srv.kill();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
