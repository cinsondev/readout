# Readout 架构说明

这份文档记录各模块的设计、不变量与历史取舍。动到某个模块前，请先读对应的一节。
环境搭建与提交要求见 [CONTRIBUTING.md](../CONTRIBUTING.md)。

## 项目概览

Readout 是一个 Tauri 2 桌面应用：把本地多个工程目录挂载进来，作为统一的 Markdown 文档阅读器。
工程归属于「空间」（一组相关工程的容器），空间同时是阅读时的当前上下文。
信息结构是一棵树：空间 → 工程 → 文档。工程列表**默认不常驻**：栏 2 顶部一条「空间 › 工程 ▾」面包屑，
点它或 ⌘O 居中弹出双栏切换框（与空间管理同一副开本；顶部跨空间搜索，左栏空间、右栏左栏那个空间的「全部工程」/ 最近 / 完整列表，底栏按键提示 + 添加工程 + 钉住）；
钉住（`railPinned`）后退回常驻的栏 1。栏 2 是一行头部（「文档 | 记忆」+ 视图图标）加文档条目的列表（平铺两行、树单行），
栏 3 正文（悬停才出现的右上角工具栏、可收起的右侧「目录 | 标注」面板），最下面一条贯穿全宽的底栏。
系统栏右段是多标签页，第一个标签的左边缘对齐「标签之外」那一栏的分割线（钉住时是栏 1，否则是栏 2）。
正文里能选中文字加高亮 / 批注，打开与读完会记成已读状态（栏 2 圆点 + 顶部进度）。
外加 ⌘K 全文搜索（默认只搜当前空间，可切到搜标注 / 记忆）与空间管理弹框（空间与工程的展示与编辑）。
正文（含记忆）可以 ⌘P 导出成 PDF。

技术栈：Rust（后端 + IPC）、React 19 + TypeScript + Vite 7（前端）、zustand（状态）、react-markdown + shiki + mermaid（渲染）。

## 常用命令

```bash
pnpm install                 # 依赖（必须用 pnpm，仓库有 pnpm-lock.yaml）

pnpm tauri dev               # 开发主命令：起 vite(1420) + 编译并拉起桌面窗口
pnpm dev                     # 仅 vite。注意：浏览器里所有 invoke 都会失败，只适合调纯 CSS
pnpm build                   # tsc 类型检查 + vite build（前端产物进 dist/）
pnpm tauri build             # 打包分发版
pnpm build:win               # 在 macOS 上交叉打包 Windows 安装包（NSIS），前置依赖见下

pnpm verify                  # 提交前的全部检查，CI 与 git 钩子跑的是同一个脚本；--fast 只跑几秒内能完成的
pnpm typecheck               # 单跑某一步，同理：lint、test、check:bundle、e2e（后两个要先 build）
```

Rust 侧（在 `src-tauri/` 目录下执行）：

```bash
cargo test                   # 全部单测 + e2e 链路测试
cargo test --lib scan::tests::skips_hidden_and_excluded_dirs   # 跑单个测试
cargo test --lib e2e         # 只跑端到端链路测试
cargo check                  # 快速类型检查，比 tauri dev 快得多

# 真实语料性能实测（默认 ignored）
READOUT_BENCH_DIR=~/code cargo test --lib bench_real_corpus -- --ignored --nocapture
```

Windows 包正式产物由 `release.yml` 在 Windows runner 上出（msi + nsis）。本机想先试一份，走 Tauri 的交叉编译：

```bash
brew install nsis llvm lld                  # NSIS 打安装包；llvm 提供 llvm-rc，lld 是独立包、提供 lld-link
export PATH="/opt/homebrew/opt/llvm/bin:/opt/homebrew/opt/lld/bin:$PATH"
rustup target add x86_64-pc-windows-msvc
cargo install --locked cargo-xwin           # 替代 cargo 做 runner，自动下载 Windows SDK 到工程目录
pnpm build:win                              # 产物在 src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/
```

只能出 NSIS（`.exe`）：`.msi` 依赖 WiX，WiX 只跑在 Windows 上，所以脚本里显式 `--bundles nsis`，
不然 `bundle.targets: "all"` 会连 msi 一起试而失败。交叉编译出的包没有签名，且 Tauri 官方把它定位为「CI / 虚拟机都不方便时的兜底」。
`XWIN_CACHE_DIR` 可以让多个工程共用一份下载好的 SDK。
打包末尾 bundler 会从 GitHub 拉一次 `nsis_tauri_utils.dll`（按 SHA1 校验）存到 `~/Library/Caches/tauri/NSIS/Plugins/x86-unicode/additional/`，
GitHub 不通时从镜像下载后放到这个路径即可，bundler 看到文件存在就不再下载。

**WebView2 不打进安装包**：`webviewInstallMode` 保持默认的 `downloadBootstrapper`，安装器先查本机，已有就跳过（Win11 自带，Win10 大多已有）。
曾有过嵌入离线安装器的离线包（`offlineInstaller`），已删除：每次发版多 215MB，而绝大多数机器用不上；
缺运行时又不能联网的机器单独装一次官方 Standalone Installer，之后升级只传 6MB。也别换成 `fixedRuntime`：内核不再随系统更新，安全补丁停在打包那天。

`tsconfig.json` 开了 `strict` + `noUnusedLocals` + `noUnusedParameters`，未使用的变量会让 `pnpm build` 直接失败。

检查分几层、各防什么、失败了怎么办见 [QUALITY.md](QUALITY.md)。CI（`.github/workflows/ci.yml`）只决定 `scripts/verify.mjs` 的哪几步在哪种机器上跑，
加检查改那个脚本，不要直接写进工作流。依赖的漏洞与许可证单独在 `.github/workflows/dependencies.yml` 查。
`.github/workflows/release.yml` 在推 `v*` tag 时构建 macOS（arm64 / x64）、Linux、Windows 四份产物，汇总到草稿 Release，确认后手动发布。

调试用户态数据：配置落在 `~/Library/Application Support/cn.cinson.readout/config.json`（macOS）。
产品原名 docspace，标识是 `com.cinson.docspace`；启动时 `config::adopt_legacy_dir` 会把同级的旧目录复制过来一次（新目录没有 config.json 时才搬，旧目录保留）。

## 架构要点

### 挂载：主路径是挂父目录，`discover.rs` 只是「拆分挂载」的备选

挂载的主路径是 `project_add_many`（单选多选都走它）：选目录，整个挂上。子目录里的文档由树视图分层，什么都不会漏。
`discover.rs` 是空间管理页「拆分挂载」按钮背后的按需工具，只在用户明确想把一个 monorepo
拆成几个并列工程时才跑。它带 `BUDGET`(4s) 的遍历预算，超时就停并返回 `truncated = true`，
选到 `~` 这种大筐时不会把整个家目录走完。

**挂载范围不嵌套**（`project::covering` / `absorb`）：目录已在某个工程范围内则拒绝挂载；
反过来挂父目录会把已挂载的子工程吸收掉，阅读现场若停在子工程上会换算到父工程的路径。
`Config::migrate()` 启动时用 `merge_nested` 把老配置里的嵌套挂载合并掉。
理由是嵌套等于同一批文件扫两遍、搜出两份。

**凡是会让已有工程消失或换空间的，都先问用户**。`project::add_many` 把每个目录分到四种去向：
挂上（`added`）、会并入已挂载的工程（`pending`，默认只报告不动手，确认后带 `absorb = true` 重发）、
同一目录已挂在别的空间（`elsewhere`，可以移过来）、其余被拒的（`failed`）。前端三个入口
（空间管理、栏 1、拆分挂载）都经 store 的 `addProjects`，要拿主意的交给 `spaces/MountReview.tsx` 这一个确认框。
不需要问的自动处理：同一批里既选父又选子只挂父；并入之后才给父工程去重命名（否则先挂 `X/docs` 再挂 `X` 会叫「X 2」）。
「重新定位」（`set_path`）的新位置若包住别的工程则拒绝 —— 它只换目录，不合并工程。

划簇规则：只列目标目录下的**一级子目录**作候选，不递归下钻、不设文档数门槛（空目录也可以挂，用户可能就是想先占个位）；
想拆更细的，进到那一层再拆一次。之前有过按文档数与深度下钻的启发式（`MIN_DOCS` / `MAX_DEPTH`），已删除：划簇是启发式的，猜不如让用户点。

之前还有一条「盯着已挂载工程的邻居、主动提示漏挂」的逻辑，已删除：它每次启动和每次添加工程
都要遍历所有父目录，而「挂父目录」这条路根本不会漏。

`discover()` 入口必须 canonicalize：配置里存的是 canonical 路径，macOS 的 `/var` 是指向
`/private/var` 的软链，不对齐会把已挂载的簇误报成未挂载。

**统计必须复用 `scan::collect_within`**（为此它是 `pub(crate)`）。两套「什么算文档」的规则一旦分叉，
发现页说 24 篇、挂上去只扫出 20 篇，用户会以为工具在骗人。

### 布局：工程列表不常驻（`ProjectSwitcher` / `ProjectList`）

切工程是「选一次、读很久」的低频动作，常驻一列等于永久让出正文 13% 的宽度，所以默认收进切换器。
`ProjectList` 是栏 1 与切换框右栏共用的那份列表（分组、颜色、右键菜单、拖动排序），别各写一份。
**切空间与切工程只有切换框一处**（双栏样式 + 居中弹出与跨空间搜索）：钉住时栏 1 顶部点开的也是它，不另做空间下拉。
左栏选空间只是「正在看」（组件内的 `view`），不动 store；右栏选了工程才切，空间随之换 —— 之前「浮层里再套一层空间下拉、选了空间就被扔进它的第一个工程」两层菜单叠着，已删除。
搜索框有字时跨所有空间搜（当前空间的结果排前）；←→ 换左栏空间，此时默认高亮那个空间上次用过的工程，回车就回到那里的现场。
**指针进列表区就把焦点从搜索框挪到弹框本身**（`releaseInput`），别改回「焦点一直在搜索框」：macOS 上第三方中文输入法（微信输入法实测）在 WKWebView 里有文本框聚焦时会吃掉第一次鼠标按下，点工程第一下没反应。Playwright 的 WebKit 没有输入法，测不出来。
切换器选中工程时若侧栏收着 / 在专注模式，会顺手 `toggleSidebar()` —— 否则选完什么都看不见。
`selectProject` 自己处理跨空间（⌘K 搜到别的空间的工程）：**别先调 `selectSpace`**，它会落到新空间最近用过的工程（`recentProjects` 里属于该空间的第一个，没有才是第一个工程）、没开标签时还替它打开入口文档。

**「全部工程」**（`spaceAll`，落盘）：栏 2 把当前空间各工程的 `flat` 合并按 mtime 倒序（`SpaceAllList`），
数据是 `spaceScans`，由 `loadSpaceScans` 逐个调 `doc_scan`（并发 4，走 Rust 侧缓存）。
它在进入、切空间、获焦、以及**启动时停在它上面**时加载 —— 这是「启动不碰工程目录」的唯一例外，用户选了这个视图就是要它一开窗就在。
`currentProjectId` 照旧存在（记忆以它为准）；点具体工程会退出「全部工程」。停在它上面时栏 2 头部的「记忆」置灰（记忆按工程算），
不再是「点了就悄悄退回单个工程」—— 那样再点「文档」回不去，一对标签一去不回。
之前有过一版常驻栏 1 顶部的「最近改动」（`recent.rs`），因入口常驻却用得少删掉了；现在它只是切换器里的一项，不占常驻位置。

**右侧面板三种「不出现」**，判断统一在 store 的 `tocVisible`：专注模式（`focusMode`，⌘.）、用户明确收起（`tocHidden`，⌥⌘B，落盘）、
自动收起（`tocAuto`：停在目录段、标题 < 3 个且没有标注，或窗口窄于 1180px；由 `panes/useTocPanel.ts` 算好上报）。
自动收起的那篇点目录按钮 / ⌥⌘B 是对它临时展开（`tocPeekKey`，换一篇自然失效，不落盘）。开关只有正文工具栏最右那个单独的按钮和 ⌥⌘B，都走 `toggleToc`（设置 › 外观另有「工程列表常驻左侧」管 `railPinned`，与此无关）；
这个按钮在正文右侧留白放得下时常驻（`.cp-tools.pin`，`ContentPane` 用 ResizeObserver 量 `.cp-scroll` 算），平时去底色淡显，其余六个动作仍悬停才出现 —— 收起目录后它是唯一看得见的入口；留白不够时退回悬停，免得压住正文。面板里不放收起按钮（两处能关、一处能开，关掉后得去找另一处才开得回来）。
展开 / 收起是宽度过渡（`SidePanel` 外层 `.sp-slot` 0 ↔ tocW，内层定宽贴右、滑完才卸载），只在用户亲手切换时播（`animateToc` 给 body 挂 `toc-anim`、播完摘掉）—— 换篇时短文自动收起不播，否则每切一次标签右边都在动。

**栏 2 条目**（`DocRow`）：平铺 / 全部工程是两行（`twoLine`）—— 第一行标题独占全宽，第二行「工程 / 目录 · 时间」；树视图单行（位置由层级说明）。
列表里放什么按「挑文档时靠什么做决定」取舍：每行都有标题、位置、修改时间（`listTime`：今天给钟点、一周内给星期、今年给月日，不压成 2w）；
有才显示读到一半的进度环（没读过的不标，读完的标题变淡）、标注数；**不放字数 / 大小、文件图标、扩展名**（完整路径与读到多少进悬停提示）。
目录放不下时从开头省略（`direction: rtl` + `<bdi>`），保住末尾；标题在清单里完全同名（`duplicateTitles`）时第二行改给带文件名的路径 —— 同名的常在同一目录里。
标题默认截尾；只有开头 8 个字和清单里别的标题撞车（`clashingTitles`）时才中间省略、保住结尾 ——
人人都中间省略的话窄栏里每行都是「两三个字 … 几个字」。
**栏 2 没有过滤框**（曾有一个收成图标的标题过滤，⇧⌘F，已删除）：⌘K 默认就限在当前空间，标题、正文、记忆都能搜，两处入口做同一件事。
篇数不在栏 2 底部，在全宽底栏左段；底栏路径只显示工程内那段，单击走 `copy_abs_path` 复制完整路径。

### 空间 → 工程 是严格树形

`Space` 只是组织概念，不含任何路径：`Project.spaceId` 指向它，一个工程只属于一个空间。
于是「删空间」「列出空间内工程」都不需要反向引用，扫描 / 路径解析那一层则完全不知道空间的存在 —— 它们仍然只认 `projectId + rel`。

空间参与的只有四件事：切换器 / 栏 1 列哪些工程、「全部工程」合并哪些工程、⌘K 的默认搜索范围（`search::Scope`）、管理弹框的分组。

配置版本 v1→v2 就是引入空间。`Config::migrate()` 把老配置里平铺的工程全部收进一个 id 固定为 `s_default` 的默认空间，
并在 `Config::load()` 里就地回写。**id 必须写死**：迁移结果若因写盘失败没落地，下次启动要能算出同一个 id，
否则 `uiState.lastSpaceId` 会指向一个不存在的空间。

**永远至少有一个空间**：首次启动（无配置 / 配置损坏）也走 `migrate()` 补上这个默认空间，`space::remove` 拒绝删最后一个。
新用户的第一步因此是「添加工程」而不是先弄懂空间；前端也就没有「零空间」这套引导。
添加入口按状态各一个：空间无工程时只有栏 1 空状态的按钮（底部 `+` 隐藏），有工程后只有底部 `+`；
空间管理页详情里的「添加工程 / 拆分挂载」与临时查看横幅的「挂载所在目录」各管各的场景。新建空间只在切换框左栏底部（建好后左栏转到它、不立刻切过去 —— 空空间没东西可读）。

工程名只在**同一空间内**去重（两个空间各挂一份「设计文档」是合理的），但挂载路径全局唯一 —— 同一目录挂两次会让阅读位置各记一份。

### 配置的真源在 Rust

`config.rs` 定义 `Config { spaces, projects, settings, uiState }`，`state.rs` 的 `AppState` 用 `RwLock` 持有它。
所有写操作必须走 `AppState::update()` —— 它在闭包返回后立刻原子落盘（写 `.tmp` 再 rename），失败则回滚内存，维持「内存 == 磁盘」这个不变量。

前端**不持久化任何东西**，拿到的永远是 `config_get()` 的快照。原因是扫描 / 校验全在 Rust，若让前端（如 tauri-plugin-store）也持有一份真源，两边必然漂移。

### 命令层是薄层

`commands.rs` 只做「参数校验 + 调 domain 模块 + 落盘」。业务逻辑全部在 `space.rs` / `project.rs` / `scan.rs` / `search.rs`，于是 `e2e.rs` 能不起 webview 就覆盖整条链路。**新增逻辑请放进 domain 模块，不要写在 `#[tauri::command]` 函数体里。**

**凡是碰文件系统或写配置的命令都标 `#[tauri::command(async)]`。** Tauri 2 对不带 `async` 的命令直接在主线程执行，
一次几秒的目录遍历就会让整个窗口无响应（macOS 彩球）；标了 `async` 的同步函数会被放到运行时线程池上跑。
`config_get` / `platform` 这种纯内存的可以不标。

### 路径安全边界（改动时最容易破坏的地方）

前端**只凭 `projectId + rel` 访问文件**（项目内相对路径，永远用 `/` 分隔）。前端手里的绝对路径（`Project.path`、
底栏显示的文件路径）只用于展示，任何命令都不接受绝对路径作参数。

- `scan::resolve_in_root(root, rel)` 是唯一的路径解析入口：先做语法检查（拒绝绝对路径、`..`、Windows 前缀），再 canonicalize 后比较前缀，同时挡住 `..` 与指向外部的软链。
- `reveal_in_finder` / `open_project_file` / `open_in_editor` 把「打开」动作本身放在 Rust 侧执行，因此 webview 无论如何都请求不到项目之外的文件。
- **「打开」不等于「执行」**：`open_project_file` 只直接打开 `launch.rs` 白名单里的类型（pdf、图片、压缩包…），其余（脚本、程序、无扩展名、目录）只在文件管理器里定位。
  挂载的可能是陌生仓库，一条指向 `setup.command` 的链接点下去就会运行。加类型前先确认它在三个平台上都不会被执行。
- 跨挂载点的链接（`../../x.md`）走 `link_resolve`（`links.rs`）：Rust 算出绝对路径后反查它落在哪个已挂载工程，返回的仍是 `(projectId, rel)`。前端只在链接不在当前工程清单里时才问它。
- **CSP**（`tauri.conf.json` 的 `app.security.csp`）是 sanitize 之后的第二道防线：`script-src` 只有 `'self'` 加 `'wasm-unsafe-eval'`（shiki 的正则引擎是 WASM），
  文档里的原生 HTML 即使绕过了 sanitize，内联脚本与事件属性也执行不了、调不到命令。`style-src` 带 `'unsafe-inline'`（shiki 的变量、mermaid 往 SVG 里写的 `<style>`、React 内联样式都要），
  为此 `dangerousDisableAssetCspModification` 关掉了 Tauri 对 `style-src` 的改写 —— 它会给样式加 nonce，而有 nonce 时浏览器就无视 `'unsafe-inline'`。
  `img-src` 放行 `http:` / `https:`（文档里的网络图片）与资源协议。CSP 只在打包后的应用里生效，`pnpm tauri dev` 走 vite 不经过它；`pnpm e2e` 给构建产物套上同一份 CSP，改完先跑它，再用 `pnpm tauri build --debug` 验。
- `src-tauri/capabilities/default.json` 刻意只开了 `dialog:allow-open`，**没有引入 fs 插件**。想让前端读文件，正确做法是加一个走 `resolve_in_root` 的命令，而不是放开 capability。

新增任何接触文件系统的命令，签名都应是 `(project_id, rel)` 并经过 `resolve_in_root`。

**根不只有工程**：`AppState::root_of(id)` 先查配置里的工程，再查 `opened.rs` 登记的**临时根**。
临时根来自系统「打开方式」（`tauri.conf.json` 的 `fileAssociations` 让 Finder 对 md 文件列出 Readout）：
Finder 送来的文件若不在任何已挂载工程内，就以它所在目录为根、文件名为 rel 登记进内存，
不写配置 —— 用户要的是看一眼，不是从此挂上。前端把它开成一个带 `externalDir` 的标签，正文挂一条横幅；
这类标签不落盘、滚动位置只记内存，栏 1 / 栏 2 也不跟着它切。`links::resolve` 因此改成接根表而不是 `Config`。

macOS 的打开事件（`RunEvent::Opened`）在冷启动时**先于 `setup` 到达**，那一刻 `AppState` 还没注册，
所以原始路径进的是 builder 阶段就 `manage` 好的 `OpenQueue`；翻译成 `(projectId, rel)` 推迟到前端调
`open_pending` 时做。Windows / Linux 上文件在命令行参数里（`opened::files_in_args`），再次启动由 single-instance 插件转交给已开着的窗口 —— 两个进程各持一份配置会互相覆盖。
事件 `open-file` 只是「来拿」的信号，队列才是真源，冷启动由 `boot()` 末尾取一次。

### 扫描与缓存

`scan.rs` 是「哪些文件算文档」的唯一真源：跳过 `.` 开头目录 + `DEFAULT_EXCLUDE_DIRS`（node_modules / dist / target …），但规则只作用于挂载点的**下级**，挂载点自身叫什么都照扫。
一次遍历同时产出 `flat`（按 mtime 倒序，平铺视图）和 `tree`（目录树视图）两种投影，前端切视图不发 IPC。标题优先级：front matter `title` > 首个 H1（跳过代码围栏）> 文件名。

`index.rs` 按 project id 缓存 `ScanResult`，条目超过 `MAX_AGE`(20s) 才在非强制读取时重扫；前端在切换工程与窗口获焦时传 `force=true`。

### 没有文件监听：靠「获焦刷新 + 轮询 mtime」

之前用 notify 监听全部工程根，已删除。原因是 notify-debouncer-full 在 macOS 上的 `FileIdMap` 注册监听时
要把整棵树（含 node_modules / .venv，且跟随软链）走一遍并逐个 stat，实测单个工程 10 到 22 万条目，
冷启动 32 个工程要几十秒，而且这一切跑在主线程上。阅读器需要的只是「切回来时是新的」，不是 400ms 内刷新。

现在的刷新来源有三个，都在前端：

- **切换工程**：`selectProject` → `loadScan(id, { force: true })` 强制重扫。
- **窗口获焦**：`watchWindowFocus()` → `refreshCurrent()`，强制重扫当前工程（栏 2 停在记忆时连记忆一起，停在「全部工程」时重拉 `spaceScans`）。1 秒内只刷一次。
- **正文打开期间**：`ContentPane` 每 `POLL_MS`(3s) 调 `doc_mtime` 问一次，变了才重读，**并保留滚动位置**；窗口不可见时不问。

`contentTick` 现在只服务正文悬浮工具栏的「重新读取」按钮。**启动时 `setup` 只读配置，不碰任何工程目录**；健康检查（`project_health`）挪到打开空间管理页时才做。

### agent 记忆（`memory.rs`）

栏 2 顶部「文档 | 记忆」切到记忆模式：该工程的全部记忆按修改时间倒序平铺（MEMORY.md 固定在最前，可在设置里隐藏），
底部列出仓库里的说明文件。点一条在正文里读，改动交给编辑器。

**刻意只做「列出 + 阅读」**。之前有过变化追踪（看过快照 + 逐行 diff）、过时检查（git / 文件证据）、待复核、栏 1 打点，
已整体删除：一个只读功能背了十来个概念，用户真正要的只是方便地翻到所有记忆文件。**不做文档与记忆的关联**（已明确否掉）。
配置目录下旧版留下的 `memory/<projectId>.json` 快照不再读写。

- **发现**：Claude Code 的记忆在 `~/.claude/projects/<编码路径>/memory/`，编码是把路径里非字母数字全换成 `-`，
  不可逆（`my-note` 本身带连字符）。只做正向匹配：挂载路径编码后比前缀，剩余部分沿真实子目录逐段对上（`match_rest`）。
  挂父目录时子目录的记忆按 `workdir` 归到这个工程。其余 agent 目前只认仓库里的说明文件（AGENTS.md / GEMINI.md / .cursor/rules），软链去重。
- **配置目录**：同一时刻只认一套，优先级「设置里指定（`MemorySettings.claude_dir`）> 进程环境的 `CLAUDE_CONFIG_DIR` > `~/.claude`」，不做多账号合并。
  要能指定，是因为从 Dock 启动拿不到 shell 的环境变量，账号切换工具又是每个会话临时注入，Readout 推断不出「当前」。
  指定只走 Rust 侧选择框（`memory_claude_dir_pick`，目录下必须有 `projects/`），`settings_patch` 整份替换记忆设置时保留原值 —— 绝对路径不从前端进来。
  指定的目录后来不见了也不退回默认。Codex 等暂不需要：它们只读仓库里的说明文件，与配置目录无关。
- **访问边界**：记忆在工程目录之外，前端只拿不透明的 key（`agent|workdir|file`）。每个 `memory_*` 命令都重新算记忆目录，
  再走 `resolve_in_root`；复制路径也在 Rust 侧直接进剪贴板。Readout 不写记忆文件。
- **标题**：MEMORY.md 里 `[标题](file.md)` 给的名字 > frontmatter `name` > 文件名。
- **加载时机**：只在栏 2 切到记忆（`setListView`）、或停在记忆时切工程 / 获焦才扫，启动不碰记忆目录。
- **搜索**：⌘K 的「记忆」范围走 `memory_search`（`memory::search`，标题 > 描述 > 正文，跳过 frontmatter 与 MEMORY.md），打开时切到记忆模式。
- 记忆标签：`Tab.memory = true`，`rel` 是记忆 key，正文换成 `memory/MemoryPane.tsx`；落盘的 `OpenTab.memory` 同理。
  旧版 `rel` 为空的「记忆概览」标签在 `boot` 时丢掉。子工程并入父工程时，记忆标签换算的是 key 里的 workdir 而不是给 rel 加前缀。
- 实测：`READOUT_MEMORY_ROOT=~/code/x cargo test --lib memory::real -- --ignored --nocapture`。

### 高亮批注与已读（`marks.rs` / `lib/marks.ts` / `lib/readState.ts`）

数据只是 `UiState` 上两张按文档记的表：`marks_by_doc`、`read_by_doc`，与 `scroll_by_doc` 同构（`projectId -> [(rel, …)]`），
跟着 config.json 原子落盘。`marks.rs` 只做命令层不该管的校验：工程必须在配置里（**临时根不落盘**，重启后 id 失效的记录只会堆垃圾）、
文本非空且 ≤ `MAX_TEXT`(2000) 字、颜色只认 `COLORS`、状态只认 `reading` / `done`。每篇上限 `MARK_KEEP`(200)，
**到上限直接拒绝**，不让 `remember_mark` 悄悄丢最旧的 —— 丢掉的可能是带批注的；空批注统一存 `None`。

- **锚点是文本，行号只是提示**：`Mark { line, text, offset }` 不存 DOM 引用（文档外部改动后 DOM 全重建）。
  `lib/marks.ts` 重建 Range 时先去 `data-line` 那个顶层块按文本找，找不到退到全文、取离原行号最近的一处；
  同段重复文字靠 `offset` 选。比较前两边空白都折叠成单空格（选区文本里的软换行是空格，DOM 里仍是 `\n`）。
  Range 允许跨文本节点（`<strong>`、shiki token）。画法与页内查找一样走 CSS Custom Highlight API（`::highlight(readout-marks-<color>)`）。
- **内存索引不在 store 里**：`marksMemo` / `readMemo` 是模块级 Map，`boot` 时从配置 `seed`，增删改后自己发信号给订阅者
  （标注面板、计数）。`marks.ts` 的索引挂在 `import.meta.hot.data` 上，否则开发时热更新会把它换成空的。
- **写操作只走 `lib/marksOps.ts`**：内存即时改 → 重画 → 落盘，失败回滚并 toast。工具条、气泡、标注面板共用，别各写一份回滚。
- **交互**：`components/HighlightBar.tsx` 是选区工具条 —— 跨顶层块的选区给一句说明而不是存一条永远重建不出来的记录，
  压在已有高亮上的不叠加，`externalDir` 标签不给高亮（这两种情况工具条只剩「复制引用」）。`NoteBubble.tsx` 是点高亮弹出的批注气泡（回车 / 失焦保存，Esc 连颜色一起还原）。
  `panes/SidePanel.tsx` 把「目录 | 标注」放在同一位置（`sidePanel`，⇧⌘M 切，宽度落盘 `tocW`）；`MarksPanel.tsx` 按文档顺序而不是时间排，
  单击滚过去不弹气泡、双击开气泡、其余走右键菜单，失效的灰显并给一键清理。
- **复制给 agent**（`lib/agentPrompt.ts`）：标注的主要去处是 coding agent，复制出来的是「路径:行号（章节）+ 引用块原文 + `批注：`」。
  入口三个：选区工具条「复制引用」（不落盘，所以跨段落 / 临时查看也能用）、批注气泡 ⌘回车（保存并复制）、标注面板（单条右键；列表底部「复制 | 档位 | 预览」批量复制当前筛选，档位是「修改 / 提问 / 上下文」三档指令，会话内记住；
  预览 `components/AgentPreview.tsx` 显示将进剪贴板的原文、可在里面换档位再复制，条目在打开那一刻算好，预览与复制是同一份）。
  **行号在复制时从 DOM 现算**，不用 `Mark.line`：先取选区两端最内层元素的 `data-line` / `data-line-end`（Renderer 的行号插件两个都写，自定义容器也要带），
  再到这几行原文里只比字母数字把范围收窄 —— 引用是渲染后的文字，agent 拿它 grep 常对不上，行号才是主锚点。失效的标注不丢，单列在末尾说明。
  路径形式由设置 `refPath` 决定（默认绝对路径，可选相对仓库根），由 Rust 的 `doc_ref_path`（`refpath.rs`）算，找不到仓库时仍给绝对路径。
- **已读**：打开即 `reading`，滚到底 `done`，`done` 不回退（Rust 侧保证）；进度跨过 10% 整数阈值才写一次（`readState.ts` 去抖）。
  栏 2 的圆点读的是 `readMemo` 外部 Map，滚动中不会立刻刷新，下次切工程 / 获焦时同步 —— 这是有意的，别为它把 Map 搬进 store。
- ⌘K 的「标注」范围走 `marks_list`（按工程 / 空间筛、按时间倒序），量级只有几百条，列表一次拉下来在前端过滤，不走 Rust 搜索；
  打开结果时 `pendingJump.markId` 让正文按那条高亮定位，比行号准。

### 导出 PDF（`export/`、`src/print/`）

不走 `window.print()`（要过系统打印框、印的是主窗口、mermaid 颜色写死在 SVG 里改不回亮色），也不自己排版（渲染规则会分叉）。
做法是 `export_pdf` 先在 **Rust 侧**弹保存框（绝对路径不经前端），再建一个**不显示的窗口**（标签 `print-N`），
用 `initialization_script` 塞进 `window.__READOUT_PRINT__`（`PrintSpec`：projectId + rel + 是否记忆 + 标题），
`main.tsx` 见到它就只渲染 `print/PrintView.tsx`。前端渲染稳住后调 `print_ready`，Rust 再调平台接口写临时文件、
用 lopdf 盖页码（`export/pdf.rs`）、原子落盘，最后销毁窗口。同一时刻只做一份（`Exports::begin`）。

- **平台接口**（各在一个子模块，签名一致、阻塞到写完）：macOS `WKWebView.printOperation` + `NSPrintSaveJob`
  （必须 `runOperationModalForWindow` 加代理回调，同步的 `runOperation` 出空白页）；Windows WebView2 `PrintToPdf`；
  Linux WebKitGTK 打印到「Print to File」虚拟打印机（名字是本地化的，用 gtk30 翻译域现查）。
  纸张边距统一在 `export::LAYOUT`。页眉页脚一律不用平台自带的，页码由 `pdf.rs` 盖，三家同一个样子。
- **打印页与正文共用 `Renderer`**，差异都在 `print` 这一层：固定亮色（store 的 `dark = false`，mermaid 跟着变）、
  站内链接退成纯文本（只有外链保留 href）、长代码块展开并折行（`print.css`）、`<details>` 全摊开、
  高亮由 `printMarks.ts` 包成真 `<mark>`（`::highlight` 在打印路径里不可靠；打印页渲染一次就关，改 DOM 不怕 React）。
  批注、顶部元信息行不印；front matter 卡片印。
- **「什么时候可以印」靠轮询 DOM**（`PrintView` 的 `pending`）：高亮器忙（`highlighterBusy`，含按需加载的语言）、
  `.md-img-pending`、mermaid 空盒、未加载完的图（隐藏窗口里懒加载永远不触发，轮询时顺手改成 eager）。连续几拍无待办才算稳，30 秒封顶。
  **拍子由 Rust 打**：每 150ms `eval` 一次 `__readoutPrintTick`，页面里不用 setTimeout —— 隐藏窗口的定时器会被节流
  （WebKit 几秒后就停摆，WebView2 压到 1 秒一次），曾导致超过一两秒才画完的文档全部超时。
- 上次保存的目录记在 `UiState.export_dir`；「显示文件」走 `export_reveal`，路径由 Rust 记着。

### 自定义资源协议

`protocol.rs` 注册 `readout-asset` 协议，路径是 `<project_id>/<rel>`，供 markdown 里的相对图片使用。
不用 Tauri 内置 asset 协议的原因：它的 scope 在 `tauri.conf.json` 里静态声明，而项目路径是运行时才知道的，只能开成 `**/*` 等于放开整个文件系统。
前端拼 URL **必须经 `convertFileSrc`**（`src/lib/path.ts` 的 `assetUrl()`）：WebView2 不支持自定义协议，Windows 上它在 `http://readout-asset.localhost/` 下，
手写 `readout-asset://localhost/…` 在 Windows 上一张图都出不来。`convertFileSrc` 连 `/` 一起编码，Rust 侧先整体解码再拆。

### Windows 路径：一律 `dunce::canonicalize`

`std::fs::canonicalize` 在 Windows 上返回 `\\?\C:\…` 这种 verbatim 路径。它进了配置，复制路径、底栏、编辑器、
记忆目录的编码（`\\?\` 也会被编码进去，对不上 `~/.claude/projects/` 下的目录名）全跟着错。所以非测试代码一律用 `dunce::canonicalize`
（能去掉前缀时去掉，别的平台等同 std）；老配置里存下的 verbatim 路径由 `Config::migrate()` 用 `dunce::simplified` 还原并回写。

### 搜索

搜索范围由 `search::Scope { projectId, spaceId }` 决定，两者都为 None 才是搜全部；`projectId` 优先。
前端默认传 spaceId —— 空间就是用户此刻的工作上下文，搜「部署」不该被另一个空间里同名的文档淹掉。

`search.rs` 是**并行内存扫描 + 子串匹配**，不是索引库。理由写在模块头注释里：语料量级（数百篇 / 几 MB）不值得 tantivy 的重依赖，而 SQLite FTS5 的 trigram 分词要求查询词 ≥3 字符，「部署」「登录」这类中文两字词直接搜不到。
片段拆成 `before / matched / after` 三段返回，前端直接拼渲染，避开 Rust 字节索引与 JS UTF-16 索引之间的换算。切片必须走 `char_indices` 边界，否则中文会 panic。
匹配字段由 `search::Fields { title, body, filename }` 决定，前端 `searchFields` 多选；范围、字段、搜索对象（`searchKind`：文档 / 标注）都存在 store，关掉再开仍是上次的选择。
请求带序号，晚到的旧响应直接丢 —— 中文输入法下按键很密，不丢会「结果闪回上一个词」。

## 前端约定

### IPC 只在一处

`src/api/index.ts` 是唯一调用 `invoke` 的地方；`src/types.ts` 与 Rust 的 serde 模型一一对应（Rust 侧统一 `rename_all = "camelCase"`）。

**新增一个命令要同步改四处**：`commands.rs` 写函数 → `lib.rs` 的 `generate_handler!` 注册 → `types.ts` 补类型 → `api/index.ts` 补封装。漏掉哪处都要到运行时才炸，所以由 `tests/contracts/ipc.test.ts` 核对命令、参数名与模型字段。

Rust 的 `Error` 序列化成**裸字符串**（见 `error.rs` 的自定义 `Serialize`），所以前端 `catch` 到的就是可直接展示的文案（已按界面语言选好），用 `errText(e)` 取出。

### 单 store + 强制 selector

`src/store/index.ts` 是唯一的 zustand store。纪律：组件里永远 `useStore(s => s.某个字段)`，绝不 `useStore()` 整体取 —— 重渲染边界由 selector 决定，不由 store 数量决定。

高频 UI 状态（拖列宽）在前端去抖后再调 `uiStatePatch`；`ui_state_patch` / `settings_patch` 都是 partial patch，每个字段可选，只覆盖传了的。

**没有路由，只有三栏一个界面**，其余交互都是浮层。三栏内的导航状态只有
`spacesOpen` + `spacesDetailId`（空间弹框停在空间列表还是某个空间的详情）、`picker`（叠在其上的
文档簇勾选器）、`mountReview`（挂载确认框）、
`listView`（栏 2 是文档还是记忆；不落盘，启动回到文档）、`spaceAll`（栏 2 停在「全部工程」）、`sidePanel`（右侧目录 / 标注）、
`switcherOpen`（空间 / 工程切换框）、`settingsOpen`、`paletteOpen` 和 `findOpen`；布局开关是 `railPinned`、`sidebarCollapsed`、`tocHidden`（三者落盘）
与 `focusMode`（不落盘）。栏 1 最小宽度 `RAIL_MIN`（160px）。

没开标签时正文区是 `panes/Welcome.tsx`：当前空间「继续阅读」（`readMemo.inProgress`，进度 > 0 的才算）+ 当前工程 / 全部工程「最近修改」各 5 条，底部快捷键提示。
正文右上角是悬浮工具栏，鼠标在正文上才出现（目录开关例外，见「右侧面板」）：查找 / 导出 PDF / 复制路径 / 编辑器 / 访达 / 重新读取全部平铺（不收进「⋯」），目录开关单独一块放在最右。
底栏（`layout/StatusBar.tsx`）贯穿全宽：左段是栏 2 的篇数 / 记忆条数，然后是「工程名 / 工程内路径」（悬停给绝对路径、单击复制），右段主题与设置。
全局快捷键集中在 `App.tsx` 的一个 keydown 里：
⌘K 搜索（也搜工程名）、⌘O 空间 / 工程切换框、⌘, 设置、⌘B 收起左侧栏、⌥⌘B 收起右侧目录、⌘. 专注阅读、
⌘F 页内查找（大小写 / 全字 / 正则）、⌘E 编辑器、⇧⌘M 目录 / 标注、
⌘1–9 / ⌃Tab / ⇧⌘[ ] 切标签、⌘= / ⌘- / ⌘0 缩放正文字号、⌘P 导出 PDF（没有正文时也吞掉，否则 WebView2 会弹自己的打印预览）。
字号缩放（`zoomFont`）先改内存里的配置、落盘去抖，顶部浮出 `components/FontHud.tsx` 提示条。
「点了却没发生什么」（链接指向未挂载目录、编辑器没找到）用 `ui/Toast.tsx` 提示，不弹框。

**正文由标签页决定**：`tabs` + `activeKey`，栏 1 / 栏 2（`currentSpaceId` / `currentProjectId`）只是浏览上下文，
两者可以不同 —— 点工程只换栏 2，不动已开的标签；切到别的工程的标签时栏 1 / 栏 2 跟过去（`revealDoc`）。
一个标签都没开时，切工程才自动打开它的入口文档。组件取当前标签用 `activeTabOf(s)`，高频的列表项按 `activeKey === tabKey(...)` 比较。

**打开文档只有一个入口 `openDoc(projectId, rel, opts?)`**，`selectDoc` 只是它在当前工程内的简写。
预览标签规则（与 VS Code 一致）：单击占唯一的预览位（标题斜体），下一次单击原位替换它；
`opts.pin`（双击 / ⌘+单击 / 中键）开固定标签，已是预览的就地转正；在正文里滚轮滚动也会转正。
它还负责切空间 / 工程、展开目录链、设置 `pendingJump`（搜索结果带来的行号与关键词，
正文据此滚到 `data-line` 最接近的块并把关键词交给 ⌘F 查找条）。别绕过它直接改 `tabs`。
标签栏整份落盘到 `UiState.tabs` / `active_tab`（去抖）；标签名以 `doc_read` 返回的 `title` 为准（与扫描同一套规则）。
每篇文档的滚动位置由 `lib/scrollMemo.ts` 记（内存即时、落盘去抖），键是 `projectId:rel`，与 Rust 的 `UiState.scroll_by_doc` 对应。
正文只渲染当前标签那一篇，切标签靠 scrollMemo 落回原处 —— 不为每个标签各挂一份 DOM（mermaid / 高亮太重）。

页内查找用 CSS Custom Highlight API 画高亮而不是往 DOM 里插 `<mark>`：正文 DOM 归 React 管，
手动拆文本节点会让 React 下次更新时找不到自己的节点而崩。

弹框统一走 `src/ui/Modal.tsx`：**尺寸固定**（`--modal-w` / `--modal-h`），不随内容伸缩 ——
内容一变高度就跳、按钮跟着漂，固定住之后 body 区自己滚动，新增弹框自动是同一副开本。
头部不是标题栏的弹框（空间 / 工程切换框的头是搜索框）用底下那层 `ModalFrame`（只有遮罩 + 框），别另写定位与尺寸。
弹框里的字号只从 `Modal.css` 的 `--modal-fs-*` 五档里取（标题 / 条目 / 正文 / 说明 / 小标题），别写死数值；
切换框右栏复用栏 1 的 `ProjectList`，字号在 `.psw-pop` 下按弹框档位覆写。
框内的输入框按 Esc 必须 `stopPropagation()`，否则「放弃这次编辑」会连带把弹框关掉（Modal 在 window 上听 Esc）。
空间没有颜色字段：栏 1 顶部、面包屑与切换框左栏里的标识块由 `src/ui/SpaceMark.tsx` 按空间 id 哈希到 8 色之一，首字做图标，
同一空间在任何机器上颜色都一样，也不用在管理页多一个要人去设的东西。
右键菜单统一走 `src/ui/ContextMenu.tsx`（自绘，贴着指针出现、放不下就翻面），不用 Tauri 原生菜单 —— 后者跟不上明暗主题。
条目三种：命令、分隔线（`"sep"`）、一行色板（`palette`）；危险动作用 `danger` + `confirm`（再点一次才执行，菜单收起即取消），不另弹确认框。
现有几处用它：标签栏、标注面板，以及工程列表（栏 1 与切换器共用 `ProjectList`：颜色 / 上方分组 / 就地重命名 / 移除）。分组记在 `Project.divider` + `dividerLabel` 上，
移到别的空间时清掉。有名字只显示文字小标题（不再画线），无名分组画细线；
第一个工程上方不画线（紧挨着切换器的底边线），但有名字照样显示。分组标题与线都能双击改名、右键弹分组菜单。
工程排序只在工程列表里拖（栏 1 或切换框右栏，过滤时不能拖；空间管理页不再能拖）：分组标题是「能放不能拖」的一项，拖完由 `regroup` 按位置重新分配标记 ——
标题停在原位、落到它下面紧挨的工程上，而不是跟着被拖的工程走；顺序与标记经 `project_reorder` → `project::arrange` 一次落盘。
拖动排序只有一个实现 `ui/Sortable.tsx`（`SortableList` + `useSortableItem` / `SortableItem`），标签栏、栏 1 的工程、空间列表都用它：
单轴、不出父容器、位移用 Translate、松手后的那次 click 由它吞掉、拖动期间 `body.sorting` 关掉子元素的指针事件。
**条目 CSS 里别写 `transition: transform`**，会和它的内联过渡叠在一起让被拖项抖动（空间卡片当年就是这么抖的）。
dnd-kit 会往列表容器里塞隐藏的无障碍节点，别用 `:last-child` 选标签。

**selector 不能返回新数组**。zustand v5 走 `useSyncExternalStore`，`useStore(s => s.config.projects.filter(...))` 每次都是新引用，会被判定成「状态一直在变」而死循环。
按空间筛工程一律用 `projectsOf(config, spaceId)` 配 `useMemo`，或订阅稳定引用（`spacesOf(config)`）后在组件里算。

### Markdown 渲染

`markdown/Renderer.tsx` 通过 react-markdown 的 `components` 映射处理三件事（不做 DOM 后处理）：相对图片 → 资源协议；相对 `.md` 链接 → 应用内 `selectDoc`，非 md 文件 → `openProjectFile` 交系统应用；` ```mermaid ` → `Mermaid` 组件。外链一律 `openUrl()` 走系统浏览器，绝不在 webview 内跳转。

- **shiki**：`highlighter.ts` 是单例，只预载 10 种核心语言，其余在 `CodeBlock` 里按需 `loadLanguage` 后重渲染那一块。用双主题 + `defaultColor: false`，只输出 `--shiki-light/dark` 变量，**切主题是纯 CSS，不重新高亮**。
- **mermaid**：会自行改写 DOM，故渲染进一个 React 不管的 div。主题在 `initialize` 期决定，切暗色**必须重新 initialize 并重绘**，这就是 store 里 `dark` 字段存在的理由。
  initialize 是全局的，所有渲染都经 `mermaidRender.ts` 排成一条队（正文用暗色、导出用亮色交错时不串台）。
  每张图悬停出「复制源码 / 复制为图片 / 全屏」，双击也进全屏（`MermaidViewer.tsx`，store 的 `diagramView`，整篇的图可 ← → 翻）。
  缩放改 SVG 宽高而不是 CSS scale（WebKit 下后者放大会糊）。复制为图片固定亮色白底、标签不用 foreignObject（会污染 canvas），
  像素经原始二进制请求体交给 `clipboard_write_image`（arboard）。
- **原生 HTML**：`rehype-raw` + `rehype-sanitize`（白名单在 Renderer），顺序是 raw → sanitize → slug → 行号；sanitize 给 id 加的前缀会破坏标题锚点，所以 slug 必须在它之后。
- **front matter**：`FrontMatter.tsx` 渲染成正文开头的元信息卡（有 H1 时排在 H1 之后），原文经 vfile 从 remark 传到 rehype，不另写正则抽取。
- **`[[维基链接]]`**：`wikiLinks.ts` 只在语法树上打 `data-wiki` 标记，落到哪篇在 MdA 里按清单现算（同目录优先，其次全工程唯一），正文 memo 不受清单刷新影响。
- **标题折行用 `text-wrap: pretty`，别改回 `balance`**：中文每个字都是断点，balance 为了两行等长会把词劈开（「跨 / 仓库契约」）。
- **表格**：`tableLayout.ts` 按列的显示宽度（CJK 算 2）在渲染时定折行规则：短的「标签列」整列不折，长列折行并带最小宽度；溢出时冻结短首列，可全屏（`TableViewer.tsx`）。
- **长代码块**：超过 30 行折到 20 行；查找、搜索跳转、标注定位在量位置前都要先调 `lib/fold.ts` 的 `revealFolded`，否则滚过去看不见。
- **相对链接**：react-markdown 生成 href / src 时会把中文、空格、**反斜杠**转成百分号编码，取路径一律走 `lib/path.ts` 的 `linkPath`，别直接 `split("#")`。
  它与 Rust 的 `links::target_forms` 都是**先解码、后把 `\` 换成 `/`** —— 反过来的话 `..%5Cimg%5Ca.png` 认不出 `..`，Windows 写法全部失效。
  落到哪篇由 `docLinks.ts` 按「原样 → 补 `.md` → 目录的 README / index → 大小写与 NFC 折叠」在清单里找；越界或清单里没有的问 `link_resolve`（`links.rs` 同一套候选），最后才按文件名找挪走的那篇。
- **图片**（`MdImage.tsx`）：外链 / `data:image` 原样给 webview；工程内相对路径直接拼资源协议，加载失败再问 `asset_resolve`；
  越出挂载点的、本机绝对路径（`C:\x`、`\\server\x`、`file:///…`，`isLocalAbsolute` 判断）先问 `asset_resolve` 再渲染。
  `/x` 按约定相对挂载根，找不到时 Rust 再当 macOS / Linux 绝对路径试。绝对路径只换算成 `(工程, rel)`，读文件仍走协议的边界校验。
  显示不出来的一律换成占位，写明「文件不存在 / 不在任何已挂载的工程内 / 网络图片加载失败」，悬停给原始路径 —— 所以 `asset_resolve` 返回三态而不是 Option。
  为了让绝对路径活到组件里，sanitize 的 `protocols` 放行了 `file` 与单字母（盘符会被当成协议 `C:` 拦掉），`urlTransform` 同理。
- **路径带空格没编码**（`![](a b.png)`）：CommonMark 不认、整段显示成文字，Typora / Obsidian 却认。`looseLinks.ts` 在解析失败留下的文本节点里补认，
  目标必须以扩展名结尾，免得把正文里普通的「[x](y z)」误认成链接。
- **链接悬停预览**：`components/LinkPreview.tsx` 只认 `data-doc-pid/rel` 属性，摘录由 `lib/excerpt.ts` 从源文本抽，不走 Renderer。
- **TOC**：`panes/Toc.tsx` 从渲染后的 DOM 抓 `h2/h3/h4[id]`（id 由 rehype-slug 生成），而不是二次解析 markdown —— 两套解析规则一旦不一致点击就会跳错。

### 主题与样式

明暗两套颜色**只在 `src/styles/tokens.css` 定义**，组件里一律用 `var()`。`--c-fg-dim` 对所有底色保持 ≥ 4.5:1（它大量用在 11.5px 小字上），调色时用 WCAG 公式验一遍。
主题落到 `<html data-theme>`，平台落到 `<html data-platform>`（由 Rust 的 `platform()` 命令报告，决定系统栏给窗口按钮留白的方向 —— macOS 在左、Windows 在右）。

**尺寸也走 token，别写死**：字号五档 `--fs-xs/sm/md/lg/xl`（10.5 / 11.5 / 12.5 / 13 / 15，按角色取档：计数 kbd / 元信息 / 按钮菜单 / 列表主条目与面板标题 / 大标题）；
图标按钮三档 `--hit-lg/md/sm-{w,h}`（28×26 主操作、24×24 栏内、20×20 行内），对应的 lucide 尺寸是 `ui/iconSize.ts` 的 `ICON_LG/MD/SM`（15 / 14 / 12），两处配对改。
例外（正文排版跟 `--content-font` / em、元信息里 11px 的小图标、面包屑箭头、品牌图形、空状态大图）就地注释。弹框的 `--modal-fs-*` 自成一套，整体比主界面大半档。

**快捷键与平台用语**：源码里一律按 Mac 写法（⌘K、⌥⌘B），显示前过 `lib/keys.ts` 的 `kbd()`，Windows / Linux 上变成 Ctrl+K、Ctrl+Alt+B；「访达」用 `FILE_MANAGER`。
平台在那里用 userAgent 同步判断，不读 `data-platform`（后者异步写入，首轮渲染的提示会定格成 Mac 写法）。

**后台刷新不闪**：获焦重扫多半几十毫秒就完，「在忙」一律经 `lib/useDelayedFlag.ts`（持续 400ms 才算）。底栏有上次结果就一直显示那个数，忙的信号只有栏 2 头部的圆点。

窗口用 `titleBarStyle: "Overlay"` + `hiddenTitle`，`layout/TitleBar.tsx` 自绘系统栏并提供 `data-tauri-drag-region` 拖动区。
系统栏左段宽度按 `railW - 1`（钉住）或 `listW - 1`（不钉）算，第一个标签的左边缘因此对齐那一栏的分割线；左侧收起（`sidebarCollapsed`，⌘B）或专注模式下左段缩成按钮宽度。
收起 / 展开有过渡：左侧各栏包在 `.side` 里整块用负 `margin-left` 滑出，系统栏左段同步改宽度；过渡只在 `toggleSidebar` 给 body 挂上 `sidebar-anim` 后才开（启动时从配置落位不播动画），拖列宽期间（`body.resizing`）关掉。
系统栏自己不画竖线：标签之间只有一截居中的短分隔线，当前标签是一张坐在底部的圆角卡片（正文底色 + 描边，盖住系统栏底边线，底部两角用伪元素画向外弯的弧线接到正文区），
标题溢出用渐隐而不是省略号，关闭按钮浮在渐隐带上不占布局。滚出视野时两端渐隐并露出「全部标签」按钮。

macOS 上 `menu.rs` 换掉了 Tauri 默认菜单：默认菜单把 ⌘W 绑在「关闭窗口」上，而菜单快捷键先于 webview 被消费，
前端收不到。现在 ⌘W 是「关闭标签页」（发 `close-tab` 事件给前端），关窗口是 ⇧⌘W。其他平台由前端的 keydown 处理 Ctrl+W。

### 界面语言（`src/i18n/`、`src-tauri/src/i18n.rs`）

源语言是英文，中文是语言包。设置项 `language`（system / en / zh-CN）由 Rust 换算成实际语言，前端启动时用 `ui_language` 问一次。

- **前端**：`tr("English {0}", x)`，键就是英文原文，`zh-CN.ts` 的键集合即参数类型，漏译过不了 `tsc`。
  语言在 `main.tsx` 里先定好、再动态加载 App：很多文案在模块顶层求值，切语言因此是重新载入窗口。**别在 `main.tsx` 静态 import 界面模块**，否则它们会先按英文求值。
- **Rust**：`l10n!("EN" | "中文", …)` 与 `bail!` 的同款写法。`setup` 里先按系统语言定一次（首次启动要给默认空间起名），读到配置后再定一次，并重建 macOS 菜单。
- 日志与 `expect` 一律英文。单测跑在默认的英文下，断言写英文文案。

## 语言约定

给用户看的文案必须走本地化（见上）。代码注释中英文都可以，写「为什么这样选」而非「这段在做什么」；现有注释以中文为主。
