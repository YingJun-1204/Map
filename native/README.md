# 漫迹桌面版

最新的万条足迹测试见 [地图渲染复测](LARGE-MAP.md)。在仓库根目录运行 ` .\native\preview-large.ps1 ` 可打开独立测试册。启动前请退出其他漫迹 Tauri 预览窗口。

桌面版使用 Tauri 2、Rust 和系统 WebView2。网页版、Electron 和 Tauri 共用同一份 Vue 3 组件。原来的 Electron 构建脚本仍可使用。

## 正式构建与更新

正式构建使用 tauri.prod.conf.json，预览使用 tauri.conf.json。先按下节安装依赖和 Rust 目标。仅在发布进程中提供 Tauri 要求的 TAURI_SIGNING_PRIVATE_KEY 和 TAURI_SIGNING_PRIVATE_KEY_PASSWORD，执行 npm run stable --prefix native。不要把私钥、密码、用户配置或数据库写入仓库。正式包在 native/target/release/bundle/nsis 下。

在仓库根目录执行 node native/bench.mjs stable，以隔离数据运行 1.1.6、正式版、1.1.6，检查迁移、照片内容和回退。可用 MANJI_STABLE_EXE 指定待测程序，版本默认与 tauri.prod.conf.json 一致。测试其他版本时用 MANJI_EXPECT_VERSION 指定预期版本号。MANJI_EXPECT_UPDATE=downloaded 用于验证低版本的下载和验签，not-available 用于验证当前版本。测试不调用安装器。

正式产品名固定为「漫迹」，版本号只写入 version。发布时将安装包和签名分别重命名为 `漫迹.exe` 和 `漫迹.exe.sig`，放到官网 `/download/manji/tauri/<版本号>/` 下，核对校验值后原子替换禁用缓存的 `/download/manji/tauri/latest.json`。平台字段 windows-x86_64 包含安装包的 HTTPS 地址和 .sig 文件的签名文本。保留 Electron 的 latest.yml。签名供 Tauri 更新器验证，不等同于 Windows Authenticode。

## 本地预览构建

在仓库根目录执行。使用 Node 24、Rust MSVC、Windows C++ 构建工具和 WebView2。打包时 Tauri 会校验并缓存 NSIS 工具。

```powershell
npm ci --prefix client
npm ci --prefix server
npm ci --prefix native
rustup target add wasm32-unknown-unknown
npm run bundle --prefix native
node native/bench.mjs preview
Start-Process -FilePath (Resolve-Path -LiteralPath native/target/release/manji-preview.exe).Path
```

- 预览程序的默认数据目录为 `%APPDATA%\cn.yingzhengyu.manji.preview`。preview 只在该目录不存在时复制 11 条示例记录和 6 张照片。直接启动新程序会建立空册。预览程序不会查找或修改正式版数据。
- 正式版从 Electron 1.1.6 复制本地库并做完整性检查，保留旧目录。关闭偏好及个人地图 Key 随库迁移，浏览器本地存储的主题等偏好需重新设置。正式版测试指定 MANJI_DATA_DIR 后，只从该目录的 Manji 子目录导入到同目录下的 library，禁止指向真实用户目录。
- 桌面版没有 Express 进程。SQLite 写入采用事务，原图和缩略图使用随机文件名，读取时验证当前足迹册和照片归属。桌面照片始终保留在本机。底图缓存沿用 256 MiB 上限、过期时间和离线副本规则。访问新区域需要网络。
- 默认使用 Photon。可以在设置中验证并保存个人高德 Web 服务 Key，也可以在进程环境提供 AMAP_KEY 或 DEFAULT_AMAP_KEY。开启自动位置识别会把候选点坐标发给地图服务。不要将个人配置或数据目录提交到 Git。
- 预览版不启用更新，也不访问正式数据。
- Rust 距离内核位于 geo.rs。修改后用 node native/build-geo.mjs 更新前端的 WASM 文件，打包命令也会自动执行此步骤。加载失败保留原 JS 实现。TypeScript 目前只覆盖桌面桥接与 WASM 加载。

## 验证

运行前退出预览程序。脚本仅使用临时测试数据，测试窗口开启临时本地调试端口。对照程序默认位于相邻目录 Map/desktop/release/win-unpacked/漫迹.exe，可用 MANJI_ELECTRON_EXE 指向同一版本的已解包程序。

```powershell
npm test --prefix native
node --test scripts/*.test.mjs native/geo.test.mjs
node client/node_modules/typescript/bin/tsc --noEmit --target es2022 --module esnext --allowJs --strict --skipLibCheck --moduleResolution bundler client/src/geo.ts client/src/native.ts
node scripts/performance-ui-check.mjs
node native/bench.mjs smoke
node native/bench.mjs compat
node native/bench.mjs bench 3 11,1000,10000
```

bench 会打印每次测试的原始 JSON 和临时结果目录。smoke 覆盖真实界面与本地 IPC，compat 使用 Electron 建立的独立目录副本，并检查缓存复用、托盘和单实例唤醒。仅在本机测试，不需要连接正式服务。
