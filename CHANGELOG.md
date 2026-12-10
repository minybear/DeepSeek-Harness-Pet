# Changelog

本仓库的所有重要变更都记录在此。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。

## [0.5.5-compat.10] - 2026-12-10

### Added
- **悬停暂停**：鼠标停在宠物身上时它立刻停下，不再乱跑，方便点击 / 拖拽，也让菜单里的
  🍗 / 🎾 / ⚙ 更容易点中。鼠标移到菜单或设置面板上同样保持暂停（否则点按钮时会继续移动）。
- 指针离开后延迟 `ROAM_RESUME_AFTER_HOVER_MS`（1.2 秒）才重新出发，留出"手滑移一下又挪回来"
  的容错；该延迟与漫游循环使用同一时钟（`Date.now()`），不会重现之前时钟混用导致的永久停驻。
- `test/roam.test.mjs` 新增断言：恢复延迟必须存在且足够长、离开时排队的截止时间在同一时钟上能正常到期。

## [0.5.4-compat.9] - 2026-12-08

### Fixed
- **喂食 / 玩耍按钮"消失"**。设置面板挂在菜单子树内，却继承了与菜单**完全相同的
  `left` / `top` / `zIndex: 30`，因此直接盖住了 🍗 / 🎾 / ⚙ 那一行按钮。
  - `placeFloatingPanel` 现在额外计算 `settingsLeft` / `settingsTop`：设置面板默认开在
    菜单**远离宠物的一侧**（菜单向右展开时设置在其右、向左展开时在其左），确保不遮挡操作行；
    该侧空间不足（贴屏幕边）时才改为叠放在菜单上，此时 `zIndex` 31 保证可交互。
  - 设置面板仍做视口钳制，超出屏幕时不会移出可视区。
- `test/roam.test.mjs` 新增回归：在左边缘、右边缘、底部中央三个位置下，
  设置面板矩形不得与菜单矩形重叠；被移开时必须仍在屏幕内；空间充足时必须确实开在菜单旁边。

## [0.5.3-compat.8] - 2026-12-07

### Fixed
- **宠物倒着走 / 转向抖动**。`stepRoam` 每帧用单次 `dx` 采样重算朝向，斜向或近垂直移动时
  `dx` 在 0 附近反复穿越，导致精灵帧左右翻转（表现为倒着走或抖动）。
  - 朝向改为**带惯性**：携带上一帧的 facing，仅当剩余水平位移超过
    `max(10px, 剩余距离 × 12%)` 时才转身；接近垂直的腿保持原朝向。
  - 循环把 `r.facing` 传入 `stepRoam`，不再每帧从零推导。
- **agent 忙碌时宠物仍在走动**。漫游循环原先只检查 `enabled/dragging/reduced`，没有检查
  agent 状态，因此运行时（Running / Needs input / Blocked / Ready）宠物一边显示状态一边满屏跑。
  循环新增 `busyRef`：忙碌时丢弃当前这一段的路线并原地停下，恢复空闲后才重新规划。
- `test/roam.test.mjs` 新增回归：近垂直腿不得翻转朝向（逐帧断言 400 帧）、
  明确的水平腿必须转身、无历史朝向时按行进方向建立朝向。

## [0.5.2-compat.7] - 2026-12-07

### Fixed
- **宠物走到边缘时菜单 / 设置面板被裁切**。面板原先作为子元素渲染在宠物的绝对定位容器里，
  容器贴在宠物位置，宠物靠边时面板就被 overlay 边界截断。
  - 菜单与设置面板改为 `position: fixed` 的独立浮层，坐标由 `placeFloatingPanel()` 按
    「宠物视口位置 + overlay 原点」计算（overlay 本身有顶部偏移，不叠加会跑到标题栏下）。
  - 面板默认朝屏幕空间较大的一侧展开（左半屏向右、右半屏向左），上方不够时自动翻到宠物下方，
    最后再做一次视口钳制。
  - 设置面板增加 `max-height: 70vh` 与纵向滚动，避免内容超出屏幕。
  - 状态气泡（Running / Needs input 等）增加 `max-width` 与省略号，靠边时不再溢出。
- `test/roam.test.mjs` 新增回归用例：四个角落 + 中心共五个位置下，面板四边都必须落在屏幕内；
  左右半屏的展开方向必须正确；overlay 有顶部偏移时面板必须避开该偏移。

## [0.5.1-compat.6] - 2026-12-07

### Fixed
- **拖到边上后宠物不再移动**。两个叠加缺陷：
  1. **时钟混用**：拖拽结束时用 `Date.now() + 2500` 设置停顿，而漫游的 rAF 回调用的是
     `performance.now()` 时间戳比较。两者没有共同纪元，`now < pauseUntil` 永远成立，
     宠物被永久停住（`Date.now()` 约 1.7e12，`performance.now()` 通常只有 1e3~1e6）。
     现在循环统一用 `Date.now()`，拖拽产生的休息改为「排队 2500ms，由循环在自己的时钟上换算」。
  2. **到达即等于原地**：从角落规划目的地时，若终点被钳制到当前位置，`stepRoam` 会
     每帧返回 `arrived`，形成「到达→停顿→立即到达」的空转。现在规划时传入真实位置，
     并保证每次到达后至少留一个最小停顿。
- 跳绳例程结束后未复位 `jumpRope`，会让动画卡在 jumping 帧直到下一次走到达；现以 ref 跟踪并在例程结束时清除。
- `test/roam.test.mjs` 新增回归用例：四个角落均必须规划出真实位移、走到完成必须换位、
  以及「混用时钟会让截止时间永不可达」的显式断言。

## [0.5.0-compat.5] - 2026-12-07

### Added
- **满屏漫游（Roam）**：宠物在 `shell.overlay` 层内自主走动，不再固定一角。
  - 随机目的地 + 停顿，约 32% 概率改为疾跑（132px/s vs 46px/s，随尺寸缩放），按方向播放
    `running-right` / `running-left`。
  - 空闲时有约 22% 概率触发**跳绳**例程（复用 `jumping` 行，1.5–2.4 秒），与"完成庆祝"用同一个动画但来源独立。
  - 拖拽时立即暂停漫游，放下后在原地休息 2.5 秒再继续。
  - 「减少动态」模式下自动停用漫游；设置面板新增 `满屏漫游（跑步 / 跳绳）` 开关，默认开启。
  - 状态优先级不变：agent 处于 running / waiting / failed / review 时宠物停在原地显示对应状态，
    漫游只在 idle 时发生。
  - 运动规则实现为纯函数（`planRoamLeg` / `stepRoam` / `nextRoamPause` / `shouldJumpRope`），
    新增 `test/roam.test.mjs` 覆盖边界钳制、朝向、速度差、零 dt、尺寸缩放与状态优先级。

## [0.4.4-compat.4] - 2026-12-04

### Fixed
- **`TypeError: w.getSnapshot is not a function`**（shell.overlay 再次崩溃，堆栈落在 ui-renderer 的 `bindSnapshotSelector`）：entry 级 hook 是**裸可观察源对象**，不是函数。渲染器执行 `const subscribe = fn => w.subscribe(fn)` / `const getSnapshot = () => w.getSnapshot()`，两个成员都是**脱钩调用**——必须是对象上的真方法，不能是丢失 `this` 的函数引用。
  - 新增 `createAgentErrorSource(ctx, sessionId)`，返回 `{ getSnapshot(), subscribe() }` 对象，写法对齐官方 `dsh-client-ui-goal` 的 `createGoalActivationSource`。
  - **绑定只在注册时捕获一次**，不再在渲染/订阅期间调 `ctx.sessions.binding()`（那里不是合法的服务访问点）；无会话时返回惰性源而非抛错，宠物在任何会话打开前也能挂载。
  - 删除失效的 `createSessionSnapshotHook`。
  - 测试改为**逐字复刻 `bindSnapshotSelector`** 并用脱钩引用调用 `getSnapshot` / `subscribe`，直接复现并锁死这次线上崩溃。

## [0.4.3-compat.3] - 2026-12-04

### Fixed
- **`useSessionSnapshot is not a function`**（浏览器实际报错，PetOverlay / BridgeOverlay 均崩）：上一版把 hook 挂到了 `ctx.slots.register(...).inject(...)` 的链式返回值上，但宿主 `SlotRegistry.register()` 返回的是**清理函数** `() => void`，没有链式注册句柄，`inject` 必须作为 `register()` 的**选项字段**声明（与官方 `dsh-client-ui-goal` 的 `inject: sessionId => ({ hooks })` 写法一致）。链式写法导致 `props.useSessionSnapshot` 为 `undefined`，渲染即抛错。
  - 恢复为 `register({ name, id, order, label, inject: (sessionId) => ({ hooks }) }, Component)`。
  - 新增防御层 `useAgentError()`：`useSessionSnapshot` 缺失时退化为「无错误」，用恒等 no-op hook 占位以保证 React hook 调用顺序不变——宿主契约再变化也只会少一个错误状态，不会让整个条目崩掉。
  - 测试桩改为**与宿主完全一致的接口**（`register()` 返回 disposable、`inject` 是选项），并新增「缺少该 prop 时不得抛错」的回归断言。上一版测试桩返回了可链式句柄，掩盖了真实缺陷。

## [0.4.2-compat.2] - 2026-12-04

### Fixed
- **宠物不显示的根因修复**：`shell.overlay` 是 root 作用域插槽，渲染器给它的 hook 上下文是 slot 级注入（本插件的 `inject()` 不含 `hooks`，因此为 `undefined`）。原来把 `sessionSnapshot` 写成 slot 级 `inject.hooks` 工厂，`bindSlotHookFactories` 会以 `factory(standard, undefined)` 调用它，工厂把它当成 selector 用，抛 `TypeError: selector is not a function`，条目被错误边界捕获后渲染成空占位，宠物永远不出现。
  - 改为通过 `ctx.slots.register(...).inject((sessionId) => ({ hooks }))` 挂载，工厂签名为 `(source, hookContext)`：有上下文时返回 `hookContext(source)`，否则回落到插件自带的 `useSessionSnapshot`；同时 `binding()` 每次读取时才调用，晚出现的会话也能被接上。
  - `test/client-contract.test.mjs` 改为模拟真实注册链 `register().inject()`，并断言 hook 工厂能产出可用的 Hook。

## [0.4.1-compat.1] - 2026-12-04

### Fixed
- **适配 DSH 0.2.x**（本地 fork，非上游发布）：原 0.4.0 声明 `dsh-client-runtime` / `dsh-client-ui-slots` 为 `^0.1.0-rc.6` 的 peer，在本机 DSH 0.2.2-rc.1 上被插件管理器判定为 `incompatible-version` 并禁用。
  - 清单改为声明 `engines.dsh: ^0.2.2-rc.1`，移除两个已并入运行时的旧 client 包 peer；`@deepseek-ai/cordis` 放宽到 `^4.1.0`，`react` 保持为唯一运行时 peer。
  - 浏览器半改走 0.2.x 的 slot 标准 kit：`useSessions`（会话列表）与 `useSessionStatus`（running / pendingInteraction / completionUnread）取自 root roster；不再把 `sessionsService` 当作自定义 prop 传进组件。
  - 「当前会话」改按 `retainedBy.mainView > 0` 推导（0.2.x 的会话列表没有 `current` 字段）；`lastAgentError` 改由条目级 `inject.hooks` 工厂订阅 session face，错误变化能触发重渲染。
  - `test/client-contract.test.mjs` 同步为 0.2.x 契约：断言 `inject.hooks.sessionSnapshot`、`currentSessionIdOf` 推导规则，且不再出现 `sessionsService` / `useSessions` 等注入 prop 名。

## [0.4.0] - 2026-08-18

### Added
- **养成数值系统**（Tamagotchi 风，本插件扩展能力）：🍖 饱食 / 😊 心情 0–100，按**墙钟时间**衰减（关闭浏览器也计时；饱食约 8h、心情约 6h 见底），🍗 喂食 +30 饱食、🎾 玩耍 +25 心情。
- 菜单新增两条数值进度条；待机且某项 <20 时宠物冒「🍖 饿了 / 🎾 想玩」提示气泡（会话状态优先，不打断工作/等待/报错显示）。
- `pet-core` 新增纯函数 `decayStats / feedStats / playStats / statHint`（含 parity 一致性覆盖与 10 组边界单测）。

## [0.3.0] - 2026-08-18

### Added
- **两只鲸鱼形象**：`graywhale`（灰鲸，DeepSeek Harness logo 造型，灰色 #8b95a5）与 `bluewhale`（蓝鲸，DeepSeek 官方 logo 造型，品牌蓝 #4d6bfe）。
- 新增 `drawWhale` 侧视鲸鱼绘制：身体椭圆 + 头部 + 尾鳍，idle 呼吸喷**水柱**、工作中冒**气泡**、waving 举**胸鳍**、jumping 是**跃出水面**、running-left 整体镜像。
- `BUILTIN_PETS` 条目新增 `shape` 字段（`blob` / `whale`），`buildDefaultAsset` 按 shape 分派绘制。
- `render-atlas.mjs` 同步鲸鱼 SDF 端口（椭圆距离场），`--all` 现在渲染全部五只宠物。

## [0.2.0] - 2026-08-18

### Added
- **BridgeOverlay**：headless `shell.overlay` 注册项，把当前会话的 `running / waiting / completed / error` 状态变化 POST 到 `http://127.0.0.1:8765/pet-state`，供 `dsh-pet-desktop` 桌面浮窗消费（A 阶段桥接）。
- **状态存活期（ambient.rs 复刻）**：Running 3min / Failed 1h / Waiting 24h / Review 7d 后回退 idle（`decaySignals` + 首见时间戳）。
- **拖拽方向动画**：拖动时按水平方向播放官方 `running-right` / `running-left` 行走行。
- **会话切换打招呼**：切换/打开会话时播放 `waving`（对应 Codex SessionStart）；同一会话重复选中不会重复挥手（`shouldWave` 去重）。
- **减少动态模式**：跟随系统 `prefers-reduced-motion`，设置面板可手动锁定，启用时固定 idle 第一帧。
- **多宠物**：内置 Dee（青绿）/ Amber（琥珀）/ Berry（莓紫）三只配色宠物，设置面板切换。
- **自定义宠物导入**：设置面板导入标准 Codex 宠物包（`pet.json` + 图集图片），校验后存 localStorage，可切换/删除。
- 官方状态标签对齐 ambient.rs：`Running / Needs input / Ready / Blocked`。
- 测试：新增 `test/parity.test.mjs`（client.js 内联副本与 pet-core 全量行为一致性）、`test/wave.test.mjs`（wave 去重）。
- 文档：新增 `docs/差距分析.md`（与 Codex 官方能力逐项对照）。

### Fixed
- 修复 `pet-core.js` 与 `client.js` 内联副本状态机分叉（`completed→review` 此前仅存在于 client）。
- 修复 React hooks 顺序违规：`useRef`/`useState` 曾在 `if (!asset) return null` 之后，asset 异步加载后必然崩溃。
- 修复 `scripts/verify-install.mjs` 硬编码的 `C:/Users/redtea/...` 路径。
- `npm test` 现在跑全部测试（pet-core / client-contract / parity / wave）。

### Changed
- `render-atlas.mjs` 配色参数化，`--all` 渲染三只内置宠物并自检。
- `demo.html` 增加 wave / 换宠物 / 减少动态演示按钮。

## [0.1.0] - 2026-08-14

### Added
- 首个可用版本：Codex 9 状态 V1 图集、`pet.json` 解析、状态机、`shell.overlay` 浮窗、拖拽换位、🍗 喂食 / 🎾 玩耍、尺寸/透明度设置（localStorage 持久化）、`dsh plugin add` 自注册安装、离线 `deploy/install.ps1`。

[0.2.0]: https://github.com/minybear/DeepSeek-Harness-Pet/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/minybear/DeepSeek-Harness-Pet/releases/tag/v0.1.0
