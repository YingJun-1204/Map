<p align="center">
  <a href="https://map.mossnest.cn/download/manji/promo/manji-clouds-1080p.mp4?v=3ffb370e"><img src="docs/media/manji-clouds.jpg" width="100%" alt="点击播放漫迹宣传片《那天的云》，片长 48 秒"></a>
</p>
<p align="center">
  <a href="https://map.mossnest.cn/download/manji/promo/manji-clouds-1080p.mp4?v=3ffb370e"><strong>▶ 播放《那天的云》</strong></a> · 48 秒 · 1080p　｜　<a href="docs/media/manji-clouds.mp4">微信分享版（720p · 9.42 MB）</a>
</p>

# 漫迹 · 个人旅行足迹地图

把走过的路，留在地图上。一个自托管的个人旅行记录网站：在高德底图上搜索地点、标记足迹、上传照片、写下一站的故事，按时间线回看自己的旅行轨迹。

- 开发与验证在 [MapAdv](https://github.com/YingJun-1204/MapAdv) 进行。确认发布后才将已验证的改动同步到[正式仓 Map](https://github.com/YingJun-1204/Map)，再按确认范围部署网页版、发布安装包和更新官网自动更新源。
- [下载漫迹 · Windows x64](https://map.mossnest.cn/download/manji/tauri/2.0.2/漫迹.exe) · [GitHub Releases](https://github.com/YingJun-1204/Map/releases)
- 在线体验：<https://map.mossnest.cn>
- 更新日志：[CHANGELOG.md](CHANGELOG.md)（逐版本记录新增、改进与修复）

![首页总览](docs/screenshots/02-overview.png)

## 功能特性

- **国内地图**：Leaflet + 高德标准底图 / 卫星影像（无需 Key），坐标统一为 GCJ-02；暗色模式下瓦片自动反色适配。
- **地点搜索**：搜索框防抖搜索，支持键盘上下选择与回车定位；搜索到地点后会在地图上放下临时定位针，点「在这里添加足迹」即可记录。
  - 配置高德「Web服务」Key（`AMAP_KEY`）后走高德 POI 搜索，国内数据最全，并支持点击地图时的逆地理编码；
  - 不配置 Key 也能用：自动回退到 Photon（OpenStreetMap，免 Key），服务端做 WGS-84 → GCJ-02 坐标转换、国内结果优先、住宅区/普通道路降权、中文类型标签。
- **标记足迹**：地图上直接点「＋」选点，或搜索选点；每条足迹包含标题、访问日期、类型（城市打卡 / 自然 / 人文 / 美食 / 住宿 / 其他）、地址、文字故事与多张照片。
- **照片与图文**：最多 10 张照片，前端 Canvas 自动压缩到长边 1800px / JPEG 0.85 后再上传，同时生成约 25KB 的 420px 缩略图；地图标记、足迹册、照片九宫格只加载缩略图，详情大图与灯箱才加载原图，流量省下九成以上。详情面板支持灯箱查看大图、编辑、删除；无照片的足迹用类型 emoji 圆点展示。
- **相册落痕**：顶部工具栏「相册」入口，选择或拖入旅行照片即可读取 EXIF 自动生成足迹。解析 GPS（WGS-84 → GCJ-02）、拍摄时间与设备；同一天、首尾不超过 6 小时且任意两张间距不超过 1.5 km 的照片可归为同一站，缺少拍摄时间的照片单独分组，没有 GPS 的照片可按拍摄时间归入已有足迹。预览地图与卡片联动，可修改名称、日期、分类并勾选导入，确认后批量生成足迹与照片。照片在浏览器本地解析，默认不请求地点识别。主动勾选识别后，预览时会发送候选地点坐标。自动命名优先景点 / 街区（如外滩、钟楼、人民公园），落点为商务写字楼时改用所在街道名；可合并候选站点，或取消勾选部分带定位的照片另建一站。每站须选 1 至 10 张，超出时需手动调整。解析库 `exifr` 按需懒加载，内置 9 张离线示例照片，适配深色模式与窄窗口。
- **好看的标记与旅行连线**：有照片的足迹显示为圆形照片徽章，密集时自动聚类；连线默认关闭，开关状态保存在本机的 `shj-route`。开启「连线」后，按访问日期顺序串起用户勾选参与连线的足迹，形成旅行轨迹。航线使用独立 Canvas 图层：飞机按球面**大圆航线**绘制，火车 / 自驾 / 轮渡为柔和曲线，每一段可单独选择交通方式；工具区播放按钮可让交通图标沿旅程逐段行驶，当前段高亮，线路出界时自动取景。
- **迷雾探索（可开关）**：地图左下角「迷雾」按钮切换，默认关闭，状态记在 `localStorage` 的 `shj-fog`。参考《影之刃零》地图迷雾的观感，用原生 **WebGL Fragment Shader**（不引入 Three.js，浏览器不支持时降级为 Canvas 2D）绘制水墨立体云海：三层域扭曲云海叠加、不同尺度 / 流速 / 视差，`smoothstep` 塑成蓬松积云团块并用朝光方向导数做明暗体积；浅色主题是宣纸白 + 极淡青灰阴影，深色主题是墨黑黛蓝云底 + 月白受光亮边。已点亮区域对前 64 个可见足迹做平滑并集 SDF，再用低频噪声扰动边缘得到云絮吞吐的不规则边界；新增足迹 / 开启迷雾时播放 1.8s「拨开云雾见月明」：涟漪微光 → 风场推开云雾（径向推力 + 涡流 + 月光透云亮边）→ 云散定型。开启连线时，雾层还会沿实际航线窄幅拨开一条带云絮不规则边缘的走廊，让轨迹路线清晰可见。雾层的像素比上限为 1.5，像素总数上限约为 369 万，超过 64 个点时其余足迹通过柔边蒙版点亮，平移 / 缩放时把视口投影坐标传入 Shader，云海跟着地图走并带视差。实现见 `client/src/fogLayer.js`（全屏画布挂在 Leaflet 自定义 `fogPane`（z-index 350：瓦片之上、连线与标记之下），不拦截地图交互；足迹册筛选时只点亮当前筛选出的足迹）。
- **足迹册**：左侧时间线按年份倒序排列，支持按年份和类型筛选并联动地图。
- **旅行统计**：顶部展示足迹总数、去重后的到访城市数与到访省份数、照片数；下方按年份和按类型（按足迹条数）展示分布。弹窗右上角有一枚无文字的**小奖牌入口**，点开是「足迹徽章」：徽章正中间镶嵌一颗可拖拽旋转的 3D 点阵小地球，足迹按到访日期连成微光弧线，背面会被地球自然遮住；中心视角按足迹分布自动取景，奖牌材质与称号随足迹数升级（铜·初行者 → 银·远行者 → 金·环宇客），刻字显示「已点亮 N 处」。地球用原生 **WebGL** 渲染（`client/src/globeGl.js`，不引入 Three.js）：片元着色器逐像素解析球面求交，海洋光照 / 经纬网 / 点阵陆地（160×76 陆地掩码纹理 + 解析雅可比抗锯齿）/ 星空都在一个全屏着色器里完成，弧线、流动微光与足迹点各一次 draw call；无 WebGL 时自动降级到 Canvas 2D。
- **行迹图志**：统计弹窗右上角还有一枚无文字的**羊皮纸折页地图入口**（与奖牌并列），点开是「行迹图志」——在暖纸国风的省级轮廓地图上给 34 个省级行政区盖章：路过 1 分 / 出差 2 分 / 游玩 3 分 / 短居 4 分 / 居住 5 分（再点同等级取消，快捷键 `0`–`5`）。右侧实时给出点亮率圆环、点亮得分（满分 170）、九档称号（足不出户 → 行者无疆）、七大地理区进度与 8 枚成就徽章；首次打开会按漫迹足迹里的省份自动点亮（默认「游玩」，可点「按我的足迹点亮」重新同步），手动标记按足迹册保存到 SQLite。网页版按登录账号隔离，同账号跨设备共享；桌面版只写本地库。体验账号只保存在内存中，退出清空。旧版浏览器全局标记无法确认归属，保留原键，不自动导入。点「生成行迹海报」用 Canvas 2D 绘制一张 1080×1500 的宣纸风分享海报（含朱印、足迹地图、称号、大区与徽章），可保存为 PNG。地图数据为 DataV 省级边界抽稀后的简化轮廓（`client/src/travelAtlasData.js`），含南海诸岛附图，仅作足迹记录与娱乐示意。
- **用户系统（网页版）**：正式账号支持邮箱注册 / 登录 / 登出、修改密码、邮箱验证码找回密码、账号内更换登录邮箱；密码使用 scrypt 加盐哈希，验证码只保存带服务端密钥的 HMAC 且 10 分钟有效、用后即失效；JWT 存在 httpOnly Cookie 中（30 天）；修改或重置密码后通过令牌版本号让其他设备上的旧登录立即失效；正式账号只使用邮箱登录，数据按用户隔离。
- 网页版邮箱默认选中 `@qq.com`，支持切换后缀、粘贴完整邮箱或选择「自定义」。注册与换绑要求 @ 前为 1–64 位，完整地址最多 254 位。已有账号登录与找回密码沿用原限制。
- **桌面本地版**启动后直接进入地图。旧账号分别保留为本地足迹册，右上角的书本菜单可新建、重命名、切换和删除足迹册。至少保留一本，删除含记录的册子要输入完整册名确认。共用同一个 Windows 用户的人都能查看和修改这些数据。
- **响应式与主题**：桌面端悬浮面板，移动端底部抽屉；亮 / 暗色主题一键切换并记忆。
- **免注册体验（网页版）**：点击首页或登录页的「免注册体验」，也可以用 `demo` / `demo` 登录。每次进入都会载入 11 条示例足迹和 6 张照片。可添加、编辑、删除足迹和调整连线。修改与新照片仅保留在当前页面，刷新或退出后清空。地点搜索仍会联网，地图选点需手填地址。体验不创建数据库账号，不签发登录凭据，也不能修改账号设置。
- **开发种子数据**：本地开发种子提供 `demo@example.com` 账号，含 11 条跨 2023–2026 年的足迹（6 条带示例照片）。

| 足迹详情 | 搜索选点 | 新增足迹 | 旅行统计 |
| --- | --- | --- | --- |
| ![](docs/screenshots/04-detail.png) | ![](docs/screenshots/07-search-pin.png) | ![](docs/screenshots/08-form.png) | ![](docs/screenshots/05-stats.png) |

| 深色模式 | 卫星影像 | 移动端 |
| --- | --- | --- |
| ![](docs/screenshots/10-dark.png) | ![](docs/screenshots/11-satellite.png) | ![](docs/screenshots/12-mobile-timeline.png) |

## 技术栈

- **前端**：Vue 3.5 + Vite 6 + Leaflet 1.9 + leaflet.markercluster（无 UI 框架，手写样式）
- **后端**：Node.js 22 + Express 4 + 内置 `node:sqlite`（`DatabaseSync`，无需编译原生模块）+ multer + jsonwebtoken
- **存储**：SQLite 单文件（`server/data/travel.db`）+ 本地图片目录或私有腾讯云 COS，桌面版固定使用本机磁盘

## 快速开始

环境要求：**Node.js ≥ 22.5**（推荐 22.13+，`node:sqlite` 在 22 上仍标记为实验特性，脚本里已屏蔽警告）、npm。

```bash
# 1. 安装前后端依赖
npm run setup

# 2. 可选，仅供本地开发。写入演示数据（账号 demo@example.com / demo1234，11 条足迹、6 张照片；可重复执行）
npm run seed

# 3. 开发模式：同时启动后端 :3001 与 Vite 开发服务器 :5173（/api 与 /uploads 自动代理）
npm run dev
# 打开 http://localhost:5173

# 或者生产模式：构建前端后由后端统一托管
npm run build
npm start
# 打开 http://localhost:3001
```

直接点击「免注册体验」即可试用，无需运行种子脚本。仅在本地需要测试持久化时使用 **demo@example.com / demo1234**。公开部署时请保留 `server/seed/photos/` 和缩略图目录，避免在生产库运行种子脚本。

演示照片中，杭州、上海、成都、大理取自项目的示例相册。另两张为 CC0 作品，分别是 [Melenda Petermann 拍摄的故宫](https://commons.wikimedia.org/wiki/File:Forbidden_City_2018-05_Beijing.jpg) 和 [Wei Pan 拍摄的黄山](https://commons.wikimedia.org/wiki/File:Dense_fog_over_Huangshan_%28Unsplash%29.jpg)。

## 配置

复制 `.env.example` 为 `.env`（放在项目根目录或 `server/` 下均可）：

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `PORT` | 后端端口 | `3001` |
| `JWT_SECRET` | JWT 签名密钥；留空时自动生成并保存到 `server/data/.jwt-secret` | 自动生成 |
| `AMAP_KEY` | 高德开放平台 **Web 服务** Key（不是 JS API Key） | 留空（Photon 回退） |
| `COOKIE_SECURE` | 通过 HTTPS 部署时设为 `true` | `false` |
| `PHOTO_STORAGE` | 网页版照片存储，支持 `local` 或 `cos` | `local` |
| `COS_BUCKET` / `COS_REGION` / `COS_PREFIX` | 私有桶全名、地域和对象前缀 | 前两项必填，前缀默认 `manji/photos` |
| `COS_SECRET_ID` / `COS_SECRET_KEY` | COS 模式由服务端环境注入，严禁进入仓库、客户端配置和构建环境 | 无 |
| `DATA_DIR` / `UPLOADS_DIR` | 自定义数据库与上传目录 | `server/data` / `server/uploads` |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` | 发信 SMTP（163 邮箱示例：`smtp.163.com` / `465` / `true`） | 留空（邮箱接口返回 503） |
| `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | 发件邮箱、客户端授权码（不是网页登录密码）、发件地址 | 留空 |
| `SMTP_FROM_NAME` | 发件人显示名 | `漫迹` |

- **旅行统计口径**：顶部「到访城市 / 到访省份」按去重后的城市、省份统计；下方「按类型」按足迹条数统计（同一城市多次记录会分别计数），原「城市」分类显示为「城市打卡」，避免和到访城市数混淆。
- **旅行连线（大圆航线 + 交通方式）**：先打开地图左下角的「连线」，再点右侧滑杆按钮打开「选择连线足迹」双栏弹窗：左侧全选 / 清空或逐个勾选参与连线的足迹，右侧按访问日期列出每段行程、距离与飞机 / 火车 / 自驾 / 轮渡按钮（支持「全部自动」）。已选足迹按访问日期从早到晚依次连接，至少 2 站才会显示；飞机按球面大圆航线绘制，地面交通为柔和曲线。未手动指定时按距离推荐（150 km 内自驾、150–900 km 火车、更远飞机，轮渡需手动选择）。连线选择与每段交通方式保存在账号里。足迹详情面板和编辑表单里也能快速加入 / 移出连线；工具区播放按钮可播放整段旅程。开启迷雾时，航线两侧会被窄幅拨开一条柔边走廊。
- **按地图尺度标点**：点击地图添加足迹时会按当前缩放级别识别地点颗粒度——缩小到城市尺度时直接记录到「合肥 / 安徽省合肥市」，中尺度记录到区县，放大到街道尺度才落到具体 POI / 门牌；弹窗里可选择「按当前尺度记录」或「放大看精确位置」（原坐标放大到街道级，可继续点击更精确的位置再确认），选定后才打开表单并自动回填地点名称、地址、城市、省份与类型。
- **关于高德 Key**：到[高德开放平台](https://lbs.amap.com/)创建应用并添加「Web服务」类型的 Key，填入 `AMAP_KEY` 后重启即可。有了 Key，搜索由高德提供，国内景点 / 地址的完整度和排序明显更好；同时点击地图添加足迹时会自动逆地理编码回填地址与类型。未配置时搜索走 Photon，点击地图选点时地址需手动填写。

## 目录结构

```
Map/
├─ package.json            # 根脚本：setup / dev / build / start / seed
├─ .env.example            # 环境变量样例
├─ scripts/
│  ├─ dev.mjs              # 一条命令同时起前后端
│  ├─ cdp.mjs              # 极简无头 Edge CDP 驱动（仅用 Node 内置能力）
│  ├─ ui-check.mjs         # 界面自动化走查：跑核心流程并截图到 docs/screenshots
│  ├─ scale-ui-check.mjs   # 按地图尺度标点 UI 检查（城市直接记录 / 放大到街道后记录）
│  ├─ route-ui-check.mjs   # 自由连线 UI 检查（弹窗勾选 / 保存 / 详情移出 / 表单加入）
│  ├─ stats-ui-check.mjs   # 统计口径 UI 检查（到访城市去重 / 按类型按足迹条数）
│  ├─ fog-ui-check.mjs     # 迷雾探索 UI 检查（点亮 / 平移对齐 / 开关持久化 / 深色 / 飞行）
│  ├─ api-check.mjs        # 接口回归测试：邮箱验证码/注册/找回/更换邮箱/上传/缩略图/限流/缓存头
│  └─ make-seed-thumbs.mjs # 为演示照片重新生成 420px 缩略图
├─ docs/
│  ├─ reference-analysis.md  # 参考开源项目分析与借鉴点
│  └─ screenshots/           # 界面截图
├─ server/
│  ├─ src/
│  │  ├─ index.js          # 入口：路由、静态资源、SPA 回退、错误处理
│  │  ├─ config.js         # 读取 .env、目录与 Key 配置
│  │  ├─ db.js             # SQLite 建表与初始化
│  │  ├─ auth.js           # scrypt 哈希、JWT Cookie（含令牌版本）、登录态校验
│  │  ├─ email.js          # 邮箱验证码生成/校验/限频、HMAC 存储、SMTP 发信
│  │  ├─ upload.js         # multer 图片上传限制（格式白名单、大小、数量；原图 + 缩略图）
│  │  ├─ search.js         # 高德搜索 / Photon 回退 / 逆地理编码
│  │  ├─ guard.js          # 按 IP 固定窗口限流 + 内存 TTL 缓存
│  │  └─ coord.js          # WGS-84 / GCJ-02 / BD-09 坐标转换
│  ├─ scripts/seed.js      # 演示数据脚本
│  ├─ scripts/reset-password.mjs # 站长命令行重置密码兜底脚本（注册邮箱）
│  ├─ scripts/email-check.mjs    # SMTP 配置自检 / 可选发送测试邮件
│  ├─ seed/photos/         # 演示照片
│  ├─ data/                # 运行时生成：travel.db、.jwt-secret（已 gitignore）
│  └─ uploads/             # 运行时生成：用户上传图片（已 gitignore）
├─ client/
│  ├─ src/
│  │  ├─ App.vue           # 页面装配、状态管理、事件编排
│  │  ├─ api.js            # 接口封装
│  │  ├─ utils.js          # 日期、坐标、图片压缩等工具
│  │  ├─ fogLayer.js       # 迷雾探索图层（原生 WebGL Shader 水墨立体云海 + 拨雾动画 + 路线走廊，2D 降级）
│  │  ├─ routes.js         # 连线共享规则：交通方式、距离、大圆航线与地面曲线采样
│  │  ├─ routeLayer.js     # 旅行连线 Canvas 图层（大圆航线 / 交通图标 / 旅程播放 / 缩放衔接）
│  │  ├─ globeGl.js        # 徽章地球的 WebGL 渲染器（解析球面着色器 + 弧线 / 足迹点精灵）
│  │  ├─ travelAtlas.js    # 行迹图志规则：五级笔刷、称号、大区、成就徽章、足迹省份导入
│  │  ├─ travelAtlasReport.js # 行迹图志海报（Canvas 2D 绘制 1080×1500 宣纸风分享海报）
│  │  ├─ travelAtlasData.js     # 省级简化轮廓数据（DataV 边界抽稀，含南海诸岛附图）
│  │  ├─ styles.css        # 全部样式（含设计变量、亮暗主题、响应式）
│  │  └─ components/
│  │     ├─ MapView.vue       # Leaflet 地图、瓦片切换、聚类标记、迷雾与连线图层、定位
│  │     ├─ SearchBar.vue     # 搜索框与结果下拉
│  │     ├─ FootprintPanel.vue# 右侧足迹详情面板
│  │     ├─ FootprintForm.vue # 新增 / 编辑表单（含图片选择、压缩、移除、连线开关）
│  │     ├─ RouteModal.vue    # 连线设置弹窗（双栏：勾选足迹 + 每段交通方式）
│  │     ├─ TimelineDrawer.vue# 左侧足迹册（年份/类型筛选 + 时间线）
│  │     ├─ StatsModal.vue    # 旅行统计弹窗（奖牌入口 → 足迹徽章；羊皮纸地图入口 → 行迹图志）
│  │     ├─ GlobeBadge.vue    # 3D 点阵地球镶嵌徽章（WebGL 渲染，无 WebGL 时降级 Canvas 2D；可拖拽旋转）
│  │     ├─ TravelAtlas.vue  # 行迹图志面板（省级盖章地图、统计、徽章、海报导出、按册保存）
│  │     ├─ AuthModal.vue     # 登录 / 邮箱验证码注册 / 邮箱找回密码
│  │     ├─ AccountSecurityModal.vue # 账号与安全（修改密码 + 更换登录邮箱）
│  │     └─ LightboxView.vue  # 相册灯箱
│  └─ dist/                # 构建产物（已 gitignore）
└─ reference/              # 参考项目源码（仅作分析用，已 gitignore）
```

## 借鉴了哪些开源项目

详细的下载记录、逐个项目的优缺点分析见 [`docs/reference-analysis.md`](docs/reference-analysis.md)。落到本项目的具体设计：

| 参考项目 | 借鉴到本项目的点 |
| --- | --- |
| **行舟记**（单文件纯前端） | 暖色纸张视觉语言（米白纸底、墨色文字、陶土橙强调色、宋体标题）；高德标准瓦片 + CSS `invert` 滤镜实现暗色地图 |
| **roadbook**（Go + Leaflet） | 高德 Web 服务搜索结果的字段兼容与友好错误提示；WGS-84/GCJ-02/BD-09 坐标转换算法；JWT + httpOnly Cookie 的登录方案；scrypt 密码哈希 |
| **halo-footprint** | 圆形照片徽章标记点；无图时降级为类型色首字/emoji 圆点；时间线卡片与地图联动、按年份分组 |
| **TravelMap** | 用户 / 足迹 / 照片三表结构与级联删除；图片压缩参数思路 |
| **TREK**（NestJS + React + Leaflet/MapLibre） | 多底图风格切换（标准/卫星）；图片上传前前端压缩、多尺寸缩略图思路；多用户数据隔离与 PWA 方向 |

## API 一览

所有接口以 `/api` 为前缀，返回 JSON。除注册 / 登录 / 健康检查 / 配置外，足迹接口均需登录（Cookie `shj_token`）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/config` | 前端启动配置（高德 Key、搜索提供方、`emailEnabled` 是否开启邮箱功能） |
| POST | `/api/auth/register-code` | 网页版发送注册验证码 `{ email }`（已注册 409；同邮箱 60 秒冷却、每小时最多 5 封） |
| POST | `/api/auth/register` | 网页版邮箱注册 `{ email, code, password }`，成功后自动登录 |
| POST | `/api/auth/login` | 登录 `{ username, password }`；网页版 `username` 填邮箱 |
| POST | `/api/auth/reset-code` | 发送找回密码验证码 `{ email }`；无论邮箱是否已注册都返回统一成功 |
| POST | `/api/auth/reset-password` | 邮箱找回密码 `{ email, code, newPassword }`，成功后自动登录并让旧登录失效 |
| POST | `/api/local/book` | 桌面本地版切换足迹册 `{ id }`，网页版返回 404 |
| POST | `/api/auth/logout` | 登出，清除 Cookie |
| GET | `/api/auth/me` | 当前登录用户（`{ id, username, email }`） |
| GET | `/api/account/security` | 当前账号登录邮箱与是否开启邮箱功能 |
| POST | `/api/account/password` | 登录状态修改密码 `{ currentPassword, newPassword }`，其他设备旧登录失效 |
| POST | `/api/account/email-code` | 登录状态向新邮箱发送更换验证码 `{ email }` |
| POST | `/api/account/email` | 登录状态校验验证码并更换登录邮箱 `{ email, code }` |
| POST | `/api/local/books` | 桌面版新建足迹册并切换，提交 `{ name }` |
| PATCH / DELETE | `/api/local/books/:id` | 重命名或删除当前册，删除需匹配名称、足迹数与照片数 |
| GET / HEAD | `/api/photos/:name` | 原图及缩略图，未登录返回 401，非本人返回 404 |
| GET | `/api/account/storage` | 当前用户的存储容量（已用 / 配额 / 剩余 / 照片数） |
| GET | `/api/footprints` | 当前用户的全部足迹（含照片列表），按访问日期倒序 |
| POST | `/api/footprints` | 新建足迹（multipart：`title`、`visitDate`、`lat`、`lng`、`category`、`address`、`city`、`province`、`notes`、`photos[]`） |
| PUT | `/api/footprints/:id` | 编辑足迹（同上，另可传 `removePhotoIds` JSON 数组移除已有照片） |
| DELETE | `/api/footprints/:id` | 删除足迹及其照片 |
| GET | `/api/search?q=` | 地点搜索（高德或 Photon 回退；返回 `name/address/province/city/type/lng/lat`） |
| GET | `/api/reverse?lng=&lat=` | 逆地理编码（仅配置 `AMAP_KEY` 时生效） |

图片限制：仅允许 jpg / png / webp / gif / avif，单张 ≤ 10MB，单次请求最多 10 张；不接受 SVG。

## 性能与安全（上线前已做的加固）

**性能**

迷雾、连线和足迹徽章在启用时才加载，关闭时释放画布。页面不可见时暂停动画，系统开启「减少动态效果」后地图只按需重绘。超过 100 段的路线默认静态展示，仍可手动播放。

- **缩略图体系**：上传时前端并行生成原图（≤1800px）与缩略图（420px、约 20–35KB）；数据库 `photos.thumb_filename` 记录缩略图，接口返回 `url`（原图）与 `thumbUrl`（缩略图）。地图标记、足迹册、九宫格用缩略图，只有详情大图和灯箱用原图。
- **地图增量渲染**：足迹变化时只增删内容有变化的标记（按 id + 坐标/类型/封面签名对比），轨迹折线点集不变时不重绘；标准/卫星瓦片层各保留一份，来回切换不重新创建；未选中的聚合标记不反复操作 DOM。
- **传输与缓存**：服务端开启 gzip 压缩；构建产物按内容哈希拆成 `index`（业务，约 38KB gzip）/ `vue`（32KB gzip）/ `leaflet`（52KB gzip）三个包，`assets/` 下文件一年 `immutable` 缓存，`index.html` 每次 `no-cache` 协商；个人照片使用 `private, no-store`，新旧图片路径都校验归属。公开体验示例图与个人上传目录分离。
- **上游搜索缓存**：相同关键词 10 分钟内直接命中内存缓存，点击地图逆地理编码结果缓存 30 分钟，省流量也省高德配额。
- **列表渲染**：长足迹册卡片启用 `content-visibility: auto`，视口外卡片跳过布局绘制。

**安全与健壮性**

- 响应头：`Content-Security-Policy`（脚本仅允许同源，图片额外允许高德瓦片域与 blob/data）、`X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy`、`Permissions-Policy`。
- 限流：登录 20 次 / 10 分钟 / IP，注册 10 次 / 小时 / IP，找回密码重置 10 次 / 15 分钟 / IP，修改密码 20 次 / 10 分钟 / IP，更换邮箱 15 次 / 15 分钟 / IP，获取验证码 20 次 / 10 分钟 / IP；同一邮箱还有 60 秒发送冷却与每小时最多 5 封限制（持久化在 `email_codes` 表，重启不丢）；搜索与逆地理编码 60 次 / 分钟 / IP；默认信任本机 Nginx 的反向代理头（`trust proxy = loopback`），限流按真实用户 IP 计数。
- 账号安全：修改 / 重置密码会递增 `users.token_version`，旧 JWT 立即失效；邮箱验证码为 6 位随机数，只存 HMAC-SHA256，10 分钟有效、用后失效、同一验证码最多输错 5 次、新验证码使旧验证码立即失效；找回密码发送接口对未注册邮箱返回一致结果降低账号枚举风险；更换登录邮箱需要验证新邮箱，且邮箱账号换邮箱时同步更新用户名，旧邮箱无法再登录；登录与重置对不存在用户也做等价耗时的哈希校验；敏感接口要求 JSON Content-Type。
- 桌面版只绑定回环地址，每次启动使用临时凭据识别应用窗口。注册、登录和账号安全接口仅在网页版启用。
- 站长兜底：如忘记密码且无法收信，可在服务器 `server/` 目录执行 `node --disable-warning=ExperimentalWarning scripts/reset-password.mjs <注册邮箱> <新密码>` 直接重置。
- 数据一致性：新建/编辑足迹走事务；校验失败、照片超限（一条足迹最多 10 张，编辑时校验「保留旧图 + 新图」总数）、数据库出错时自动清理已落盘的上传文件；删除/移除照片会同时删除原图与缩略图文件。
- 校验：访问日期必须是真实存在的日期（拒绝 `2026-02-31` 之类）；JSON 格式错误、内容过大、上传超限都返回中文友好提示；并发注册同名由唯一索引兜底返回 409。
- 前端：登录/登出使用会话代次丢弃过期响应，连续点地图只保留最后一次选点；图片压缩期间不允许提交，防止漏传照片。

## 界面自动化验证

`scripts/ui-check.mjs` 用无头 Edge（通过 CDP，仅依赖 Node 22 内置 WebSocket）跑一遍核心流程并截图：未登录首页 → 登录 → 足迹册 → 详情 → 统计 → 搜索选点 → 新增表单 → 创建并查看 → 删除测试足迹 → 深色模式 → 卫星影像 → 移动端视口。

```bash
# 先确保服务已在 3001 端口运行（npm start），并已执行过 npm run seed
node scripts/ui-check.mjs
```

脚本会在验证过程中临时创建一条「故宫角楼（联调测试）」足迹并在最后删除，不会污染演示数据。全部通过时输出 12 个 ✓ 且报告无控制台错误。

接口回归测试使用临时数据目录启动服务，并通过 `EMAIL_TEST_SINK` 把验证码写入本地文件（不真正发信），不会污染正式数据：

```powershell
# 示例：临时测试服务（3101 端口），再运行 80 项接口检查
$env:PORT="3101"; $env:HOST="127.0.0.1"; $env:DATA_DIR="$env:TEMP\manji-api-data"; $env:UPLOADS_DIR="$env:TEMP\manji-api-uploads"; $env:EMAIL_TEST_SINK="$env:TEMP\manji-api-codes.log"; $env:EMAIL_TEST_COOLDOWN_MS="1200"
node --disable-warning=ExperimentalWarning server/src/index.js   # 另开终端保持运行
$env:APP_URL="http://127.0.0.1:3101"; $env:UPLOADS_DIR="$env:TEMP\manji-api-uploads"; $env:EMAIL_TEST_SINK="$env:TEMP\manji-api-codes.log"
node scripts/api-check.mjs
# 覆盖邮箱和照片读写等接口：邮箱验证码发送/冷却/Retry-After、注册、邮箱找回、更换邮箱、修改密码与旧会话失效、
# 连线默认值/单条开关/编辑保留/批量保存/越权校验、缩略图落盘、非法日期清理、编辑超 10 张回滚、
# 越权 404、删除清理文件、搜索缓存、登录限流 429 等
```

网页版邮箱流程界面冒烟（自启动隔离临时服务 + Electron 浏览器，自动读取测试验证码并截图到 `desktop/screenshots/web-*.png`）：

```powershell
cd desktop
node scripts/web-ui-check.mjs
```

按地图尺度标点界面检查（自启动隔离临时服务 + 无头 Edge，需要 `server/.env` 配置高德 Key；覆盖城市尺度直接记录、放大看精确位置到街道尺度记录，并截图到 `docs/screenshots/14~16`）：

```powershell
node scripts/scale-ui-check.mjs
```

连线界面检查（自启动隔离临时服务 + 无头 Edge，覆盖打开双栏连线设置 → 切换交通方式并持久化 → 旅程播放 → 详情面板移出 → 编辑表单加入，并截图到 `docs/screenshots/17~20`）：

```powershell
node scripts/route-ui-check.mjs
```

旅行统计口径检查（自启动隔离临时服务 + 无头 Edge，复现同一城市多条足迹场景，校验到访城市去重与按类型按条数统计，并截图到 `docs/screenshots/21-stats-fixed.png`）：

```powershell
node scripts/stats-ui-check.mjs
```

迷雾探索界面检查（自启动隔离临时服务 + 无头 Edge，覆盖首次进入无特效 → 开启后点亮 11 处 → 拖拽平移画布对齐 → 关闭并刷新保持关闭 → 再开启 → 深色主题 → 飞行到单条足迹 → 第 65 处足迹点亮、减少动态效果、窄屏、2D 回退，并截图到 `docs/screenshots/22~24`）：

```powershell
node scripts/fog-ui-check.mjs
```

演示照片缩略图已随仓库提供（`server/seed/photos/thumbs/`）；如果替换了演示原图，可重新生成：

```bash
node scripts/make-seed-thumbs.mjs   # 需要本机有 Microsoft Edge，用无头浏览器 Canvas 压缩
```

## 线上部署（已上线）

- 访问地址：**https://map.mossnest.cn**（HTTP 自动 301 到 HTTPS）；线上原有测试账号已清空，统一通过邮箱验证码注册
- 服务器：腾讯云轻量应用服务器（Ubuntu 24.04，`110.42.235.108`），应用目录 `/opt/shanhaiji`
- Node 运行时：`/opt/shanhaiji/runtime`（Node v22.24.0，独立目录，不影响系统自带 Node 18）
- 进程托管：systemd 服务 `shanhaiji.service`（`User=ubuntu`，监听 `127.0.0.1:3001`，崩溃自动重启）
- 反向代理：`/etc/nginx/sites-available/manji-mossnest`（软链到 `sites-enabled`），网页和桌面端更新共用此站点。
- HTTPS：Let's Encrypt 证书，webroot 验证，`certbot.timer` 自动续期（`/etc/letsencrypt/live/map.mossnest.cn/`）
- 生产配置：`/opt/shanhaiji/.env`（`JWT_SECRET` 随机生成、`COOKIE_SECURE=true`、已配置高德 Web 服务 `AMAP_KEY` 与 163 邮箱 SMTP，`.env` 权限 600）
- 邮箱配置（163 邮箱）：`SMTP_HOST=smtp.163.com`、`SMTP_PORT=465`、`SMTP_SECURE=true`、`SMTP_USER` / `SMTP_FROM` 为发件邮箱、`SMTP_PASS` 为客户端授权码、`SMTP_FROM_NAME=漫迹`；在 `server/` 下运行 `node --disable-warning=ExperimentalWarning scripts/email-check.mjs` 可检查 SMTP 连接与登录
- 数据文件：`/opt/shanhaiji/server/data/travel.db`、`/opt/shanhaiji/server/uploads/`

常用运维：

```bash
sudo systemctl status shanhaiji            # 查看运行状态
sudo journalctl -u shanhaiji -f            # 实时日志
sudo systemctl restart shanhaiji           # 重启服务
sudo certbot certificates -d map.mossnest.cn   # 查看证书有效期
```

更新版本：本地重新 `npm --prefix client run build` → 打包上传并覆盖 `/opt/shanhaiji/client/dist` 与必要的 `server/src` 文件（保留 `.env`、`server/data`、`server/uploads`）→ 如依赖有变化在 `/opt/shanhaiji/server` 执行 `npm install --omit=dev` → `sudo systemctl restart shanhaiji`。

## 网页版照片迁移与回滚

使用私有桶，在服务器的受保护环境文件中设置上表变量。仅授予所需前缀的读、写、删除权限。不要为上传目录设置绕过应用的 Nginx 静态映射。数据库继续保存文件名、所有者关系、排序和大小。

1. 在独立数据库、上传目录与 `manji-test/` 下的随机前缀运行接口测试。确认授权读写、匿名和跨账号拒绝、换图和删除均正常。测试验证码写入本地测试文件。
2. 使用 SQLite 在线备份或停服备份，检查数据库完整性，同时复制上传目录。运行 `node server/scripts/migrate-photos.mjs --to-cos`。脚本只复制有数据库引用的对象，核对大小、SHA-256 和匿名拒绝，保留本地原件。目标同名内容不一致时停止。
3. 暂停写入，再次同步并执行 `node server/scripts/migrate-photos.mjs --verify`。确认通过后启用 `PHOTO_STORAGE=cos` 并重启。单次上传先写临时文件，远端写入完成后再提交 SQLite。删除任务与数据库变更同时提交，未完成的任务按存储位置在 `photo_cleanup` 中排队重试。
4. 回滚存储时暂停写入，保留当前 SQLite，带原 COS 配置执行 `node server/scripts/migrate-photos.mjs --to-local` 补齐新增照片。验证通过后改回 `PHOTO_STORAGE=local` 并重启。访问控制在两种模式都生效。恢复失败时保留当前配置和备份，避免用旧快照覆盖新记录。

## Windows 桌面版

[下载漫迹 · v2.0.2](https://github.com/YingJun-1204/Map/releases/tag/v2.0.2) · [构建与验证](native/README.md) · [万条足迹测试](native/LARGE-MAP.md)

Windows x64 使用 Tauri 2、Rust、SQLite 与系统 WebView2，和网页版共用 Vue 3 界面。免登录，足迹和照片保存在本机。浏览过的地图可离线查看，缓存上限 256 MiB。未缓存区域和地点搜索需要联网。

**从 2.0.x 升级**时，2.0.1 可在应用中检查更新。2.0.0 的更新地址已停用，请从托盘退出漫迹，手动运行新版安装包。无需卸载或移动数据，已有安装目录可能仍保留旧名称。

**从 1.1.6 升级**时，请先从托盘退出旧版，保留旧版及数据，预留一份数据副本的磁盘空间，手动安装并打开「漫迹」。首次启动会从 %APPDATA%\Manji 复制数据到 %APPDATA%\cn.yingzhengyu.manji\library。后续更新由 2.x 独立检查和验签。网页账号和预览版数据独立。

如需回退，退出「漫迹」后打开[旧版 1.1.6](https://github.com/YingJun-1204/Map/releases/tag/v1.1.6)。两版分别保存记录，旧版只能看到迁移前的内容。卸载前请退出应用并备份整个 library 目录，保留新记录时不要勾选删除应用数据。旧版源码保留在 [desktop/](desktop/README.md)。

## 已知限制与后续可以做的

- 高德底图瓦片为公开瓦片地址，适合个人自用；如果公开部署或访问量较大，建议换成高德 JS API 或正式授权的底图服务，并遵守高德服务条款。
- 网页版支持邮箱注册、登录、找回密码与换绑。桌面版无需登录，足迹和照片保存在本机，与网页数据相互独立。
- 邮件验证码依赖 163 邮箱 SMTP；如果发件邮箱授权码失效、发信量超限或服务器出网受限，用户会看到「验证码邮件发送失败」，此时可用站长命令行 `reset-password.mjs` 兜底。
- 本地存储应同时备份数据库和上传目录。COS 模式下还要备份桶中对象，旧磁盘副本不包含切换后新增的照片。
- 可以继续扩展：导出 / 导入 GPX 或 GeoJSON、按城市聚合的「点亮中国」地图、足迹分享链接、PWA 离线缓存。
