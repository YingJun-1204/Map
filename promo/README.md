# 漫迹 · 品牌宣传片

当前宣传片是 [《那天的云》](https://map.mossnest.cn/download/manji/promo/manji-clouds-1080p.mp4?v=3ffb370e)，时长 48 秒。仓库内提供[720p 分享版](../docs/media/manji-clouds.mp4)和[封面](../docs/media/manji-clouds.jpg)。

## 旧版《点亮》制作工程（50 秒）

MapAdv v1.1.0 的宣传片工程：用真实产品界面 + 脱敏 demo 数据，由时间线脚本逐帧确定性渲染为 16:9 / 1920×1080 / 30fps / 50.00s 的 MP4。

- 创意、分镜、字幕与声音方案：见 [`分镜脚本与声音方案.md`](./分镜脚本与声音方案.md)
- 成片文件：`漫迹_品牌宣传片_50s_1080p30.mp4`（构建产物，未入库）

## 结构

```
promo/
├─ src/
│  ├─ index.html      全部场景 DOM（开场 / 品牌 / 真实界面 / 纸质舞台 / 双端 / 终幕）
│  ├─ styles.css      品牌色、字体、纸纹、暗角、2.5D 透视、卡片与字幕卡
│  └─ timeline.js     唯一时间轴：T 常量 + Apple/Spring 缓动 + 序列帧按需解码 + 预览控件
├─ assets/
│  ├─ ui/             真实界面静帧、卡片、清晰底图（map-clear-*.png）、云海底图、geo_*.json 实测几何
│  ├─ seq/            fog_seq（110 帧）、badge_seq（160 帧）30fps 实机逐帧序列
│  └─ fonts/          本地字体（未入库，见下）
├─ audio/             music_raw_b.m4a、final_mix.wav
├─ scripts/           capture_*_v3.mjs 实机抓取、build_audio.py 混音、preview*.mjs 预览
├─ render.mjs         静态服务 + 无头 Edge 逐帧截图（await __setTime）+ FFmpeg 编码
└─ 分镜脚本与声音方案.md
```

## 前置条件

1. **字体**（未入库）：把以下字体放到 `assets/fonts/`：`STSong.ttf`、`NotoSansSC-Regular.otf`、`NotoSansSC-Medium.otf`、`NotoSansSC-Bold.otf`、`Georgia.ttf`、`Georgia-Italic.ttf`。`STSong.ttf` 与 `Georgia*.ttf` 直接取自 Windows 系统字体目录（`C:\Windows\Fonts\simsun.ttc` 不适用，请用 STSong 单体字体），Noto Sans SC 取自 Google Fonts。
2. **FFmpeg**：把一个可用的 `ffmpeg.exe` 放到 `promo/tools/`（已加入 `.gitignore`），或确保系统 `PATH` 中有 `ffmpeg`。
3. **Node.js ≥ 22** 与 **Python 3**（`numpy`），以及本机可用的 Edge / Chromium（`promo/scripts/*` 与 `render.mjs` 共用仓库根目录的 `scripts/cdp.mjs` 启动无头浏览器）。

## 常用命令（在 `promo/` 下执行）

```powershell
python scripts/build_audio.py                    # 生成 50.00s 混音 audio/final_mix.wav
node render.mjs --force --workers 4              # 渲染 1500 帧并编码 50s MP4
node scripts/preview_times.mjs --tag=a 3.6,13.9,28.4,41.2,46.5   # 任意时间点静帧（.work/previews）
python scripts/sheet_previews.py a                # 预览联系表
```

人工交互预览：在 `promo/` 起任意静态服务器，打开 `/src/index.html?preview=1`，底部出现播放按钮与进度条。

## 重新抓取真实素材（可选）

素材已随仓库提供；若产品界面更新，可在 `MapAdv/server` 启动本地服务（默认 `http://127.0.0.1:3101`，并灌入 demo 数据）后重新运行：

```powershell
cd scripts
node capture_v3.mjs           # 总览 / 统计卡 / 中国制霸 / 战报 / 迷雾序列 / 云海底图
node capture_badge_v3.mjs     # 足迹徽章 160 帧序列
node capture_bg_web_v3.mjs    # 网页端华东视图与浅/深云海底图
node capture_desktop_v3.mjs   # 真实 漫迹.exe（需已构建 desktop/release/win-unpacked）
node capture_clear_v4.mjs     # 默认无雾的清晰全国总览 map-clear-bg.png 与黄山坐标近景 map-clear-close.png（开场 / 品牌页背景）
```

抓取结果先落到 `promo/.work/capture/`，筛选后复制到 `assets/ui` 与 `assets/seq`（`stats-card-blank.png` 为擦除数字与柱条后的底板，配套几何见 `assets/ui/geo_stats.json`）。

## 修改入口

- 时间点、缓动节奏：`src/timeline.js` 顶部的 `T` 常量。
- 缓动曲线：`timeline.js` 的 `E.apple`（`cubic-bezier(0.22, 1, 0.36, 1)`）与 `spring(p, dur)`（stiffness 120 / damping 20）。
- 配色、字体、纸纹、暗角、2.5D 透视：`src/styles.css` 变量与各场景样式。
- 替换素材：覆盖 `assets/ui/` 或 `assets/seq/` 同名文件后重新渲染即可。

## 数据与隐私

所有画面均来自仓库自带脱敏 demo 账号（11 条足迹 / 6 张照片 / 2023–2026）；桌面端使用独立 profile 本地启动 `漫迹.exe`（不联网、不上传），仅用于截图。宣传片没有添加任何产品中不存在的按钮、页面或功能。