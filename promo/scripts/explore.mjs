// 探索新版真实界面：登录演示账号，抓取总览/统计/徽章/制霸/迷雾/深色等关键状态
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../../scripts/cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '..', '.work', 'explore');
fs.mkdirSync(out, { recursive: true });
const BASE = 'http://127.0.0.1:3101';
const b = await launchBrowser({ width: 1920, height: 1080, port: 9561 });
const shot = async (name) => { await b.screenshot(path.join(out, name + '.png')); console.log('shot', name); };
try {
  await b.navigate(`${BASE}/`);
  await b.waitFor("document.querySelectorAll('.leaflet-tile').length > 0", 20000);
  await shot('00-landing-fog');
  await b.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'demo@example.com',password:'demo1234'})}).then(r=>r.json())`);
  await b.eval("localStorage.setItem('shj-fog','0')");
  await b.reload();
  await b.waitFor("document.querySelectorAll('.fp-pin, .cluster-badge').length > 0", 15000);
  await b.sleep(1500);
  await shot('01-overview-clean');
  // 开启迷雾，等待点亮动画
  await b.click('.fog-btn');
  await b.sleep(3200);
  await shot('02-fog-on-light');
  // 深色 + 迷雾
  await b.eval("document.querySelector('.top-actions .nav-icon[title*=\"深色\"]')?.click(); true");
  await b.sleep(2200);
  await shot('03-fog-on-dark');
  // 关迷雾看深色总览
  await b.click('.fog-btn');
  await b.sleep(700);
  await shot('04-dark-overview');
  // 回浅色
  await b.eval("document.querySelector('.top-actions .nav-icon[title*=\"浅色\"]')?.click(); true");
  await b.sleep(700);
  // 打开统计
  await b.eval("[...document.querySelectorAll('.top-actions .nav-btn')].find(x=>x.textContent.includes('统计')).click(); true");
  await b.waitFor("document.querySelector('.stats-card')", 5000);
  await b.sleep(900);
  await shot('05-stats');
  // 足迹徽章
  await b.click('.medal-entry');
  await b.waitFor("document.querySelector('.gb-stage canvas')", 5000);
  await b.sleep(2600);
  await shot('06-globe-badge');
  // 小地球换角度（拖拽）
  const canvasBox = await b.eval("(()=>{const c=document.querySelector('.gb-canvas');const r=c.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height};})()");
  console.log('globe box', canvasBox);
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: canvasBox.x, y: canvasBox.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 16; i += 1) {
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: canvasBox.x - i * 7, y: canvasBox.y - i * 2, button: 'left', buttons: 1 });
    await b.sleep(16);
  }
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: canvasBox.x - 112, y: canvasBox.y - 32, button: 'left', clickCount: 1 });
  await b.sleep(1000);
  await shot('07-globe-badge-rotated');
  // 回统计，再开制霸
  await b.eval("document.querySelector('.stats-head-actions .icon-btn[title=\"返回统计\"]')?.click(); true");
  await b.sleep(600);
  await shot('08-stats-again');
  await b.click('.conquest-entry');
  await b.waitFor("document.querySelector('.cq-svg')", 8000);
  await b.sleep(1300);
  await shot('09-conquest');
  // 生成战报
  await b.eval("[...document.querySelectorAll('.cq-btn')].find(x=>x.textContent.includes('生成制霸战报')).click(); true");
  await b.waitFor("document.querySelector('.cq-report-panel')", 8000);
  await b.sleep(1000);
  await shot('10-conquest-report');
  // 关闭战报、关闭弹窗、看看足迹册与详情
  await b.eval("document.querySelector('.cq-report-close')?.click(); true");
  await b.sleep(400);
  await b.eval("document.querySelector('.stats-head-actions .icon-btn[title=\"关闭\"]')?.click(); true");
  await b.sleep(500);
  await b.eval("document.querySelector('.top-actions .nav-btn')?.click(); true");
  await b.waitFor("document.querySelector('.tl-card')", 5000);
  await b.sleep(700);
  await shot('11-timeline');
  await b.eval("(()=>{const c=[...document.querySelectorAll('.tl-card')];(c.find(x=>x.textContent.includes('黄山'))||c[0]).click();return true;})()");
  await b.sleep(2300);
  await shot('12-detail');
  console.log('errors', b.errors);
} finally {
  await b.close();
}