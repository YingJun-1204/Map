# 参考项目分析：我们借鉴了什么

在动手写代码前，把 GitHub 上几个同类开源项目下载到了 `reference/` 目录做了源码级阅读（TREK 因体积过大未完整拉取，基于其 README 与 `client/package.json` 分析）。下面是每个项目的长板，以及本项目「漫迹」具体吸收的设计。

## 1. liketrek/TREK（16.5k stars，NestJS + React + Leaflet/MapLibre）

**长处**
- 产品化程度最高：一套「地图 + 地点 + 照片 + 手账」的完整信息架构；地点卡片、时间线、统计（Atlas）、公开分享的层次清楚。
- 视觉打磨：多主题色板、明暗双模式、大量衬线字体（`@fontsource/*` 里有一整套展示字体），质感偏「旅行杂志」。
- 工程细节到位：图片按用途生成不同压缩尺寸、客户端上传前转码（`heic-to`）、拖拽上传（`react-dropzone`）、PWA 离线、地图聚合（`react-leaflet-cluster`）、`zod` 校验、Playwright/Vitest 测试。

**本项目的借鉴**
- 信息架构：地图为主舞台，右侧「足迹详情」、左侧「足迹册（时间线）」、独立的「统计」——三者互不打扰。
- 图片策略：前端上传前用 Canvas 压缩到长边 1800px 的 JPEG，服务端不再依赖原生图像库，既省流量也省部署成本。
- 明暗主题 + 主题色变量贯穿所有组件；标记点、弹窗、按钮全部走同一套 CSS 变量。

## 2. cyl08/xingzhouji「行舟记」（MIT，纯前端单文件）

**长处**
- 最贴题的产品形态：点亮足迹、照片随足迹保存、感想、足迹自动连线、年度统计、足迹海报、暗色模式。
- 非常明确的「暖色纸张 + 宋体标题 + 暖橙主色」视觉体系：`--paper:#faf6ee`、`--ink:#3a342c`、`--warm:#e8823c`；顶部悬浮胶囊工具栏、右下角圆形 FAB、右侧抽屉、卡片式列表。
- 暗色模式下用 `filter: invert(1) hue-rotate(180deg)` 直接压暗高德瓦片，零成本实现夜间地图。
- Leaflet + 高德瓦片（`webrd0{s}.is.autonavi.com/appmaptile?style=7`）无需 Key 即可显示国内地图。

**本项目的借鉴**
- 整套视觉基因：纸张底色、墨色文字、宋体标题、暖橙强调色、悬浮胶囊工具栏、圆形 FAB、右侧详情抽屉、明暗变量切换。
- 高德标准/卫星瓦片地址与暗色滤镜方案。
- 「足迹自动连成一条线」「按年统计」「照片随足迹保存」的产品思路。
- 修正了它的短板：纯前端 IndexedDB 存储 → 改为真正的账号体系 + 服务端 SQLite + 图片落盘，实现多设备同步。

## 3. chenxuan520/roadbook「RoadbookMaker」（Go + 纯 JS + Leaflet）

**长处**
- 国内地图接入最完整的参考：高德/百度/天地图多搜索源、Leaflet 多底图、GCJ-02 / BD-09 / WGS-84 坐标转换（`backend/internal/coord/coord.go`）。
- 高德 Web 服务搜索的调用与字段兼容写法（`address` 字段可能是字符串或数组、`location` 为 `lng,lat` 字符串）。
- 后端有 JWT 登录、限流、Docker 一键部署、Cloudflare Worker 版本；配置通过 `.env / config.json` 注入 Key。

**本项目的借鉴**
- 坐标系策略：地图统一采用高德 GCJ-02 坐标；内置 `wgs84↔gcj02↔bd09` 转换（`server/src/coord.js`），浏览器定位得到的 WGS-84 坐标与 Photon 搜索结果都会先转成 GCJ-02 再落点，避免「点偏几百米」。
- 搜索代理放在后端：有 `AMAP_KEY` 时走高德 Web 服务（POI 全、原生 GCJ-02），没有 Key 时回退 Photon（免 Key、开箱即用），前端无感切换。
- JWT 登录 + 配置从环境变量读取 + 一条命令启动的思路。

## 4. acanyo/halo-plugin-footprint「Halo 足迹插件」（Java + 高德地图 + Cesium）

**长处**
- 数据模型非常成熟：一条足迹 = 地点 + 一组照片（可排序）+ 描述 + 访问时间 + 类型 + 省/市。
- 「照片徽章」标记点：有封面就显示圆形照片，没有就显示地点首字，加载失败自动降级，不留破图标（`marker-content.js`）。
- 时间线抽屉与标记点联动：悬停/点击卡片 → 地图飞过去；足迹为空时的占位文案；高德 2D 信息卡字段齐全。
- 批量导入 CSV/Excel 时对高德限流做退避重试。

**本项目的借鉴**
- 标记点样式：照片圆形徽章 + 小三角指针；无照片时用「类型色圆点 + emoji」，完全避免破图。
- 足迹字段：`title / address / city / province / lat / lng / category / visit_date / notes / photos[]`，并额外记录了 `city` 用于「城市数」统计与按城市分组。
- 足迹册里的「分组标题 + 卡片缩略图 + 摘要两行截断」列表样式。

## 5. fabiomb/TravelMap（PHP + MySQL + MapLibre）

**长处**
- 数据库设计清晰：`users / trips / points_of_interest / routes / settings`，图片压缩参数（最大宽高、JPEG 质量、缩略图尺寸）都做成了可配置项。
- 功能面很广：聚类开关与缩放阈值、按标签/行程筛选、离线瓦片缓存、公开分享链接、多语言。

**本项目的借鉴**
- 表结构：`users`、`footprints`（≈ points_of_interest）、`photos` 三张表，外键级联删除；照片压缩参数沿用「长边 1800、JPEG 0.85」。
- 聚类在缩放 ≥15 级时自动散开。
- 筛选维度：按年份、按类型筛选，地图与列表同步过滤。

## 我们没有照搬的部分

- TREK 的实时协作、预算、打包清单、MCP、AI 助手等重功能 —— 与「个人旅行足迹」核心目标无关。
- Halo 插件对博客系统的强绑定、TravelMap 的 PHP/MySQL 路线 —— 技术栈不匹配。
- OSM/MapLibre 底图 —— 国内地名与道路质量不佳，统一改用高德瓦片。