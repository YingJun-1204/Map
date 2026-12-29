# 漫迹 · 本地版（Windows 桌面端）

把「漫迹」装进自己的电脑：**所有数据（足迹、文字、照片）只保存在本机**，不经过任何服务器。
与网页版共用同一套前端（Vue3 + Leaflet）和后端（Express + SQLite），由 Electron 打包成 Windows 桌面程序。

## 给使用者的说明

- 双击 exe 即可运行：不需要安装 Node、数据库、浏览器，也不用配置环境变量或 `.env`。
- 系统要求：Windows 10/11 64 位，首次加载地图及地点搜索需联网。
- 首次运行如出现「Windows 已保护你的电脑」，点「更多信息 → 仍要运行」（未购买代码签名证书时的正常提示）。
- 启动后直接进入地图，无需注册或登录。点击右上角书本图标可新建、重命名、切换、删除足迹册，以及查看当前册的存储用量。新建后自动打开，册名限 1–32 个字符。
- 保留至少一本足迹册。删除含记录的册子需要输入完整册名，确认后将同时删除该册的足迹和照片，请先备份。桌面版始终使用本地磁盘。
- 升级时每个旧账号保留为一本本地足迹册，照片、足迹、连线保持独立。首次打开最近更新足迹的那本，之后记住上次选择。多个旧账号可在书本菜单里切换。
- **共用电脑请留意**，使用同一个 Windows 用户的人都可以查看和修改这些足迹册。需要隔离数据时请使用各自的 Windows 用户。
- **离线地图缓存**　联网浏览过的标准地图和卫星图会自动存入本机，断网重启后仍可查看相同区域、图层与缩放级别。所有足迹册共用缓存，随浏览更新，无需提前下载。设置中可查看占用并清空，清空不会影响足迹和照片。
- 瓦片单独存入 `%APPDATA%\Manji\tile-cache.sqlite`，图片有效载荷上限为 256 MB，索引和日志另占少量空间。优先淘汰最久未用的瓦片。遵循来源缓存指令，可离线使用的过期副本最多保留 30 天，联网再访问时后台刷新。恢复联网后补载缺失的地图块。新建、切换、删除足迹册时保留当前地图视角。
- **自由连线**：默认关闭。开启地图左下角的「连线」后点右侧滑杆按钮，可勾选哪些足迹参与连线（按访问日期从早到晚依次连接，至少 2 站）；详情面板和编辑表单里也能单独加入 / 移出连线。
- **相册落痕**：点顶部工具栏「相册」，选择或拖入旅行照片，自动读取 EXIF 里的拍摄地点、时间与设备，将同日、跨度不超过 6 小时、照片两两相距 1.5 km 以内的到访分组；没有 GPS 的照片可按拍摄时间归到已有足迹。可在卡片里改名、改日期、改分类并勾选导入，右侧地图同步预览，确认后批量生成足迹并归档照片。内置 9 张离线示例照片可直接体验；可手动拆分、合并和选图，每站可选 1 至 10 张。预览地点识别需主动勾选。
- **迷雾探索**：地图左下角「迷雾」按钮可开关（默认关闭，记住本机的开关选择）。没去过的地方覆着 WebGL 实时渲染的水墨立体云海（成团积云、受光面与背光面、随地图平移缩放带视差），浅色是宣纸白 + 淡青灰，深色是墨黑黛蓝 + 月白亮边；新增足迹或开启迷雾时会播放 1.8 秒「拨开云雾见月明」：一圈涟漪微光后，风从落点向外把云团推开、翻卷，波前透出月光亮边，云散露出底图。
- **旅行统计口径**：到访城市 / 到访省份按去重统计；按类型按足迹条数统计，原「城市」分类显示为「城市打卡」，避免混淆。
- 数据位置：**安装版** `%APPDATA%\Manji\`（`data\travel.db` 数据库 + `uploads\` 照片 + `data\settings.json` 自己的高德 Key）。
  - 换电脑或备份时，把整个 `%APPDATA%\Manji` 文件夹拷走即可。
- 本地版与网页版数据互不相通；本次发布的开源安装包未内置高德 Key。未配置时使用 Photon 搜索，地图选点需手填地址。需要高德搜索和地址识别时，可在设置中填写自己的高德 Web 服务 Key。
- **高德 Key 提醒与设置**：仅当发行包内置默认 Key 且未填写自己的 Key 时，首次启动会弹出一次「正在使用默认高德 Key」提醒——默认 Key 是站长提供的公共额度，使用人数多时可能出现额度不足，地点搜索或地址解析会失败。可点「去填写自己的 Key」粘贴自己免费申请的高德「Web 服务」Key（保存在本机数据目录的 `settings.json`，不会上传）；也可点「暂不设置，继续使用」。之后可随时点右上角齿轮进入「设置」修改，或点「清除，改用默认」回退。Key 保存前服务端会实际调用一次高德接口校验，无效会提示原因。

## 目录说明

```
desktop/
├─ main.mjs                Electron 主进程：确定数据目录、启动内置后端（127.0.0.1 随机端口）、创建窗口
├─ package.json            依赖、脚本、electron-builder 打包配置
├─ build/icon.ico          桌面图标（由 scripts/make-icon.mjs 从站点 favicon.svg 生成）
├─ scripts/
│  ├─ sync.mjs             把 ../server/src 与 ../client/dist 同步到本目录（打包/运行时使用）
│  ├─ make-icon.mjs        用无头 Edge 渲染 favicon.svg → 256px PNG → icon.ico
│  ├─ smoke.mjs            Electron 真机冒烟测试（CDP）：免登录/旧版升级/切换足迹册/带图创建/落盘/托盘
│  └─ web-ui-check.mjs     网页版邮箱流程 UI 测试（临时服务 + Electron，验证注册/更换邮箱/找回密码）
├─ server/                 ← 同步生成，勿手改
├─ client/                 ← 同步生成，勿手改
└─ release/                打包产物（Manji-1.1.6-Setup.exe 安装包）
```

## 开发与打包

前端或后端改动后，先在仓库根目录构建前端，再同步进桌面端：

```powershell
# 仓库根目录
npm --prefix client run build

# desktop 目录
cd desktop
npm install                 # 首次
npm start                   # 同步 + 开发运行（Electron 窗口）

# 打包 Windows 产物（只生成 NSIS 安装包）
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
npm run dist
# 产物：release/Manji-1.1.6-Setup.exe（约 110 MB）
```

> 国内网络下务必带上上面三个环境变量，Electron 与 NSIS 工具链会走 npmmirror 镜像。
> 若 `npm install` 后 `node_modules\electron\dist` 不存在，执行：`node node_modules\electron\install.js`（同样需要 `ELECTRON_MIRROR`）。
> 开源仓库不包含默认高德 Key：本机打包若希望内置默认 Key，请在 `desktop/default-key.txt` 写入自己的高德 Web 服务 Key（已 gitignore，不会提交），或在启动时设置环境变量 `DEFAULT_AMAP_KEY`；未提供时用户仍可在设置里填写自己的 Key。

常用脚本：

| 命令 | 作用 |
|---|---|
| `npm run sync` | 把仓库根目录的后端源码与前端构建产物同步到 `desktop/` |
| `npm start` | 同步并以开发模式启动 Electron |
| `npm run dist` | 同步并打出当前版本的安装包（不上传） |
| `npm run release:win -- --skip-upload` | 仅在本机递增版本号并打包。省略模式时脚本会停止 |
| `npm run icon` | 重新生成 `build/icon.ico` |
| `node scripts/smoke.mjs` | 开发目录冒烟测试（临时数据目录，不污染真实数据） |
| `node scripts/web-ui-check.mjs` | 网页版邮箱流程界面测试（自动起临时 Web 服务，不真正发信） |
| `node scripts/update-smoke.mjs` | 自动更新链路测试（旧版本 exe 检测并下载线上新版本，不执行安装） |

## 自动更新与发布

- 更新源：`https://map.yingzhengyu.cn/download/manji/`（服务器目录 `/opt/shanhaiji/downloads/manji/`，nginx 只开放本项目该路径）。
- 客户端使用 `electron-updater`（generic provider）：启动 4 秒后静默检查一次，之后每 4 小时检查一次；有新版自动后台下载并校验 sha512，下载完成后页面底部出现「新版本已就绪 · 重启并更新」提示条，设置里也可手动「检查更新」；退出应用时也会自动安装已下载的更新。
- MapAdv 仅用于开发验证。确认发布且已同步到正式仓 Map 的 main 后，在干净且与远程一致的正式工作区执行 `npm run release:win -- --upload` 或 `npm run release:win -- 1.2.0 --upload`。请提前核验 SSH 主机指纹。脚本会先传安装包与 `.blockmap`，最后替换 `latest.yml`，并自动保留服务器上最新 2 个安装包。
- 部署密钥默认取 `~/Desktop/serve/javaAgentKey.pem`，可用 `MANJI_DEPLOY_KEY` 覆盖；`MANJI_DEPLOY_HOST` 可覆盖服务器地址；`--skip-upload` 只本地打包不上传。
- 用户数据在 `%APPDATA%\Manji\`，更新安装包不会改动数据目录。
- 说明：首次从旧版本更新时客户端没有旧安装包缓存，会整包下载（约 110 MB）；后续更新在缓存命中时可走差分下载。

冒烟测试也支持针对打包产物（使用临时数据目录，不污染真实数据）：

```powershell
$env:MANJI_SMOKE_EXE = "release\win-unpacked\漫迹.exe"; $env:MANJI_SMOKE_DATA_DIR = "$env:TEMP\manji-test"; node scripts/smoke.mjs
```

## 运行机制

1. 主进程确定数据目录（`%APPDATA%\Manji\`，可用 `MANJI_DATA_DIR` 覆盖），写入环境变量 `DATA_DIR` / `UPLOADS_DIR`。
2. 取一个本机空闲端口，设置 `HOST=127.0.0.1`、`PORT=<port>`、`COOKIE_SECURE=false`、`NODE_ENV=production`，通过 `import()` 在当前 Electron 进程内启动 `server/src/index.js`（Electron 45 内置 Node 24，自带 `node:sqlite`，无需原生编译）。
3. 等待 `/api/health` 就绪后创建窗口加载 `http://127.0.0.1:<port>/`；站外链接交给系统浏览器，只允许停留在本地站点。
4. 单实例锁：重复双击 exe 会聚焦已有窗口，避免多开读写同一个数据库。

内置配置与可选覆盖：

- 桌面本地版强制关闭邮箱验证码（`ALLOW_KEY_SETTINGS=1` 时 `emailEnabled=false`），发件授权码只配置在网页服务器 `.env`，不会打包进 exe。
- 高德 Key：`main.mjs` 中 `DEFAULT_AMAP_KEY` 为默认内置；运行前设置环境变量 `AMAP_KEY` 可覆盖（此时视为用户自己的 Key，不弹默认 Key 提醒）。用户也可在应用内设置自己的 Key：后端仅在 `ALLOW_KEY_SETTINGS=1`（桌面版设置）时开放 `GET/POST /api/settings/amap`，保存到 `DATA_DIR/settings.json`（权限 600）；用户 Key 优先于默认 Key，仅使用内置默认 Key 时才会提示额度有限。网页版未设置该环境变量，接口返回 404，行为不变。
- `MANJI_DATA_DIR`：覆盖数据根目录（自动化测试用）；`MANJI_DEBUG_PORT`：打开 CDP 调试端口；`MANJI_DEVTOOLS=1`：自动打开开发者工具。
- 打包版前端资源在 `resources/app.asar` 内；SQLite 数据库与照片在 asar 之外的用户目录，升级/重装 exe 不会丢数据。

## 已知限制

- 未购买代码签名证书，SmartScreen / 个别杀毒软件可能提示未知发布者。
- 数据仅保存在本机，多设备之间不同步；网页版与本地版数据也互不相通（导出/导入数据包功能后续再加）。
- 没有浏览过的图层、区域、缩放级别及地点搜索仍需联网。断网时请在已缓存范围内查看。
- 目前只打了 Windows x64（未构建 macOS / Linux）。
