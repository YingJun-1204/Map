// 界面自动化检查：用无头 Edge 走一遍核心流程并截图到 docs/screenshots
// 运行前：先启动服务并执行过 npm run seed（演示账号 demo@example.com / demo1234）
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, 'docs', 'screenshots');
const base = process.env.APP_URL || 'http://127.0.0.1:3001';

const browser = await launchBrowser({ width: 1440, height: 900 });
const step = (name) => console.log(`✓ ${name}`);

try {
  // 1. 未登录首页
  await browser.navigate(`${base}/`);
  await browser.waitFor("document.querySelectorAll('.leaflet-tile').length > 0", 20000);
  await browser.sleep(2500);
  await browser.screenshot(path.join(shots, '01-landing.png'));
  step('未登录首页');

  // 2. 登录（接口写入 Cookie 后刷新，等价于弹窗登录成功）
  const login = await browser.eval(
    "fetch('/api/auth/login', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({username:'demo@example.com', password:'demo1234'})}).then(r=>r.json())",
  );
  if (!login?.user) throw new Error(`登录失败: ${JSON.stringify(login)}`);
  await browser.reload();
  await browser.waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 15000);
  await browser.sleep(1800);
  await browser.screenshot(path.join(shots, '02-overview.png'));
  step('登录后全图');

  // 3. 足迹册
  await browser.click('.top-actions .nav-btn');
  await browser.waitFor("document.querySelector('.timeline-panel')");
  await browser.sleep(700);
  await browser.screenshot(path.join(shots, '03-timeline.png'));
  step('足迹册');

  // 4. 点击时间线卡片 → 地图飞行 + 右侧详情
  await browser.eval(`(() => {
    const cards = [...document.querySelectorAll('.tl-card')];
    (cards.find((c) => c.textContent.includes('黄山光明顶')) || cards[0]).click();
    return true;
  })()`);
  await browser.waitFor("document.querySelector('.detail-panel')");
  await browser.sleep(1900);
  await browser.screenshot(path.join(shots, '04-detail.png'));
  step('足迹详情');

  // 5. 统计
  await browser.eval(`(() => {
    [...document.querySelectorAll('.top-actions .nav-btn')].find((b) => b.textContent.includes('统计')).click();
    return true;
  })()`);
  await browser.waitFor("document.querySelector('.stats-card')");
  await browser.sleep(800);
  await browser.screenshot(path.join(shots, '05-stats.png'));
  await browser.click('.stats-card .modal-head .icon-btn');
  await browser.sleep(400);
  step('旅行统计');

  // 6. 搜索地点
  await browser.focus('.searchbar input');
  await browser.setInput('.searchbar input', '故宫');
  await browser.waitFor("document.querySelectorAll('.search-item').length > 0", 25000);
  await browser.sleep(500);
  await browser.screenshot(path.join(shots, '06-search.png'));
  await browser.click('.search-item');
  await browser.waitFor("document.querySelector('.tmp-popup-btn')", 12000);
  await browser.sleep(1900);
  await browser.screenshot(path.join(shots, '07-search-pin.png'));
  step('搜索与定位点');

  // 7. 「在这里添加足迹」→ 表单
  await browser.click('.tmp-popup-btn');
  await browser.waitFor("document.querySelector('.form-card')");
  await browser.sleep(500);
  await browser.screenshot(path.join(shots, '08-form.png'));
  step('新增表单');

  // 8. 提交表单（测试足迹）
  await browser.setInput('.form-card input[maxlength="60"]', '故宫角楼（联调测试）');
  await browser.setInput('.form-card textarea', '这是界面自动化测试创建的一条足迹，稍后会被删除。');
  await browser.click('.form-card .modal-foot .primary');
  await browser.waitFor("!document.querySelector('.form-card')", 15000);
  await browser.waitFor("document.querySelector('.detail-panel')", 10000);
  await browser.sleep(2000);
  await browser.screenshot(path.join(shots, '09-created.png'));
  step('创建足迹并查看详情');

  // 9. 删除测试足迹
  await browser.click('.detail-actions .danger-ghost');
  await browser.sleep(250);
  await browser.click('.detail-actions .btn.danger');
  await browser.waitFor("!document.querySelector('.detail-panel')", 10000);
  await browser.sleep(500);
  step('删除测试足迹');

  // 10. 深色模式
  await browser.click('.nav-icon');
  await browser.sleep(900);
  await browser.screenshot(path.join(shots, '10-dark.png'));
  await browser.click('.nav-icon');
  await browser.sleep(500);
  step('深色模式');

  // 11. 卫星影像
  await browser.click('.map-tools .tool-btn');
  await browser.sleep(3000);
  await browser.screenshot(path.join(shots, '11-satellite.png'));
  await browser.click('.map-tools .tool-btn');
  await browser.sleep(1200);
  step('卫星影像');

  // 12. 移动端视口
  await browser.setViewport(390, 844, true);
  await browser.reload();
  await browser.waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 15000);
  await browser.sleep(1500);
  await browser.click('.top-actions .nav-btn');
  await browser.waitFor("document.querySelector('.timeline-panel')");
  await browser.sleep(600);
  await browser.screenshot(path.join(shots, '12-mobile-timeline.png'));
  await browser.click('.tl-card');
  await browser.waitFor("document.querySelector('.detail-panel')");
  await browser.sleep(1700);
  await browser.screenshot(path.join(shots, '13-mobile-detail.png'));
  step('移动端视口');

  const errors = browser.errors.filter((e) => !/favicon|ERR_ABORTED|net::ERR_/.test(e));
  if (errors.length) {
    console.log('页面控制台错误：');
    errors.forEach((e) => console.log('  -', e));
    process.exitCode = 1;
  } else {
    console.log('全部检查通过，无控制台错误');
  }
} finally {
  await browser.close();
}