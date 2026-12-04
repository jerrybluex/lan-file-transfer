# LAN File Transfer 四项改进设计

日期：2026-12-04
状态：已获用户批准（含可选加固项）
基线：`main` 分支唯一 commit `Initial LAN file transfer app`（2026-06-17）

## 1. 背景与问题

用户报告四个问题。逐条核对代码后，成因如下（均已验证，非推测；唯一标注为推测的项见 §2.4）。

### P1 多文件不能累加

协议层本来就支持多文件：`src/main.js:636` 的选择对话框带 `multiSelections`，`uploadFiles`（`src/main.js:504`）按数组循环写 multipart，接收端 busboy 按多 part 处理。

真正的缺陷在渲染端：`setSelectedFiles`（`src/renderer/renderer.js:192`）是**整体替换** `state.files`，所以第二次选择会覆盖第一次。用户确认现象正是"不能累加，第二次选择覆盖第一次"。

### P2 接收端没有进度

接收端只在全部落盘后发一个 `completed` 事件（`src/main.js:213`），传输过程中不发任何字节计数事件。发送端有进度（`src/main.js:548`）。

### P3 界面被裁切，需手动拉窗口

用户描述：打开时右边挡住文件队列区域，手动调整窗口才能看全。

根因是固定轨道尺寸 + 无界高度：

- 横向：`.transfer-grid` 写死 `minmax(320px, 1fr) 360px`（`src/renderer/styles.css:343`），加侧栏 318px、workspace 内边距 56px、列间距 20px，最小需要 **1074px**；窗口默认宽 980px（`src/main.js:30`，且 Electron 默认 `width` 含边框，实际内容更窄）。`.workspace` 有 `min-width: 0`，所以网格列能收缩，但内部 `.transfer-grid` 溢出，被 `body { overflow: hidden }`（`styles.css:26`）裁掉——队列面板右侧约 66px 不可见。
- 纵向：`.app-shell` 只有 `min-height: 100vh` 没有 `height`（`styles.css:41`），网格行不被视口定界；默认 680px 高时内容约需 731px（内边距 56 + 顶栏约 62 + 两处间距 40 + 队列最小高 360 + 状态面板约 213），底部日志被裁。`.drop-zone` 与 `.queue-panel` 的 `min-height: 360px`（`styles.css:354`、`:390`）加剧这一点。

### P4 设备过一两分钟从列表消失，刷新无效

用户确认现象：刚打开能看到对方，过一两分钟就没了。

两个独立缺陷叠加：

1. 设备只在 mDNS `up` 那一刻写入 `lastSeen`（`src/main.js:432`），此后从不刷新；清理定时器在 `lastSeen` 超过 120 秒后删除设备（`src/main.js:443`）。
2. mDNS 不会周期性重发 `up`。已读 `bonjour-service` 源码核实：`Browser` 的响应处理对已存在服务走 `updateServiceSrv`/`updateServiceTxt`，内容未变即 `return`，既不重发 `up` 也不更新 `lastSeen`（`src/lib/browser.ts`）；发布端重播间隔按 3 倍递增：3s、9s、27s、81s、324s…上限 1 小时（`src/lib/registry.ts`，`REANNOUNCE_FACTOR = 3`、`REANNOUNCE_MAX_MS = 60*60*1000`）。81s 到 324s 之间没有任何事件，正好落在 120 秒清理窗口里。
3. "刷新"按钮只调 `getDevices()` 读内存（`src/renderer/renderer.js:158`），不触发任何重新扫描，所以刷新不回来。

## 2. 设计

### 2.1 P1：队列累加

- `setSelectedFiles` 改为 `addFiles(files)`：按 `path` 字符串完全相等去重（不做大小写归一、不做路径规范化）后**追加**到 `state.files`，保留加入顺序。
- 选择对话框与拖拽两条入口都走 `addFiles`。
- 每个文件项增加单项移除按钮（"×"）；"清空"按钮保留。
- 队列标题显示数量与总大小，例如"文件队列 · 3 个 · 12.4 MB"。
- 协议层、`files:pick`、`files:send` 均不改动。
- 发送成功后是否清空队列：**保持现状**（不清空），不在本次范围内改变既有行为。

### 2.2 P2：接收端进度

- `handleUpload`（`src/main.js:173`）对每个 part 的文件流累加已接收字节数，跨文件累计。
- 按约 150ms 节流发送 `transfer:event`：`{ direction: 'incoming', status: 'progress', receivedBytes, totalSize, deviceName, fileCount }`。
- 分母使用确认时保存的 `pending.request.totalSize`。
- 渲染端 `handleTransferEvent` 的 `progress` 分支同时处理两个方向，文案区分"正在接收 X%"/"正在发送 X%"，进度条复用现有那一条。
- **已知限制（有意保留）**：同一时刻既发又收时，单条进度条会被两个方向交替覆盖。不做双进度条，只在文案标注方向。

### 2.3 P3：布局自适应

- `.transfer-grid` 两列都改为弹性轨道 `minmax(0, …fr)`，去掉 320px/360px 固定下限，任何宽度下都不再横向溢出。
- `.app-shell` 改用 `height: 100vh` 给网格定界；`.workspace` 补 `min-height: 0`。
- `.drop-zone`、`.queue-panel` 的 `min-height` 归零，`.file-list` 补 `min-height: 0`，让文件列表和活动日志在**内部**滚动，而不是把下方面板顶出窗口。
- `.file-item`、`.device-item` 的文本列改 `minmax(0, 1fr)`，防止长文件名撑破轨道。
- 默认窗口尺寸提到 1120×720；`minWidth: 820` / `minHeight: 560` 保持不变（布局弹性化后才真正安全）。
- 窄窗口（≤900px）堆叠布局保留；堆叠时 `.app-shell` 恢复 `height: auto; min-height: 100vh` 并允许页面滚动。
- 不给网格子项加 `overflow: hidden`（会让 auto 行塌陷）。

### 2.4 P4：发现可靠性

采用 **HTTP 存活探测**方案（用户已在 A/B/C 三方案中选定 A）：

- 新增 `probeDevices()`：每 20 秒对每台已知设备 `GET /identity`（3 秒超时，并行）。成功则刷新 `lastSeen`、失败计数归零；失败则计数 +1，连续 3 次失败才从列表移除。每轮结束统一 `emitDevices()`。
- 每 30 秒调用 `state.browser.update()` 重发 mDNS PTR 查询（`Browser.update()` 是公开方法，已核实源码），补捞丢失的 announcement 与后启动的对端。
- 移除原来基于 `lastSeen` 的 120 秒清理定时器，由探测失败计数取代。
- 保留 mDNS `down` 事件的即时移除。
- 新增 IPC `devices:rescan`：触发 `browser.update()` + 立即一轮探测，返回最新列表。"刷新"按钮改调它（不再只读内存）。
- **可选加固（用户已同意）**：`normalizeService`（`src/main.js:280`）目前取第一个 IPv4 地址，装有 WSL/VMware/VPN 虚拟网卡时可能选到不可达地址。改为优先选与本机某个 IPv4 同网段（/24）的地址，否则回退第一个。**此项为推测性加固**：用户未报告该症状，未实测复现。

理由：探测把"设备在列表里"和"设备真的能收文件"统一成同一件事，正对应用户被迫手填 IP 的痛点。

## 3. 不在本次范围内

以下是读代码时注意到、但与本次四个问题无关的既有缺陷，**不动**：

- 传输中途对端断开时，`handleUpload` 可能不触发 busboy `finish`，响应不结束，且下载目录里留下半截文件。
- 发送端进度统计的是从磁盘读出的字节（`stream.on('data')`），不等于已送达字节，背压时会略微超前。
- 单条进度条被收发两个方向共用（见 §2.2 已知限制）。

## 4. 验证

`npm run check` 只做语法检查与文件名编码检查，覆盖不到这四个问题。新增**不启动 Electron 的协议测试**：用 stub 顶替 `electron` 模块（`app`/`BrowserWindow`/`dialog`/`ipcMain`/`shell`），在 loopback 上跑两个真实实例，通过捕获到的 IPC handler 驱动真实代码路径。

stub 的约定行为：`dialog.showMessageBox` 一律返回 `{ response: 0 }`（自动接受）；`dialog.showOpenDialog` 返回测试指定的路径；`app.getPath('downloads')` 指向测试自建的临时目录；`app.whenReady()` 立即 resolve；`ipcMain.handle` 把 handler 收进一张表供测试直接调用；`BrowserWindow` 为空壳，`webContents.send` 把事件收进数组供断言。生产代码不为测试新增任何配置开关。

断言：

1. **P1/多文件**：一次发送两个文件（含中文名与长文件名），接收端下载目录里两个文件都存在且字节与源文件一致。
2. **P2/接收端进度**：接收端在 `completed` 之前收到多个 `direction: 'incoming'`、`status: 'progress'` 事件，`receivedBytes` 单调递增且终值等于 `totalSize`。
3. **P4/存活**：设备被发现后，经过 150 秒（超过原 120 秒清理阈值）仍在列表中；对端服务停止后，设备在 3 轮探测内被移除。此条按**真实经过时间**断言，是一个约 3 分钟的慢测试，单独成条、不与其他断言混跑。
4. **P4/刷新**：`devices:rescan` 会触发 mDNS 重查询与一轮探测（可通过 stub 计数断言）。

P3 布局无法自动化验证（Electron GUI 需在真机运行），由用户在真机上确认：默认窗口打开即完整显示队列面板与底部状态面板，拉长文件名与增加文件数量时列表内部滚动、面板不被顶出窗口。

### 需要用户配合的前提

- `npm install`：本会话被权限策略拦截，需用户自行执行（可在输入框用 `! npm install`）。
- 真机双机验收（Windows ↔ macOS）由用户执行。
- 工作副本为已下载的源码副本并 `git init`；本会话 git 无法连通 GitHub（curl 可通），改动以本地 commit/patch 交付，push 由用户决定。

## 5. 交付顺序

1. P1 队列累加（纯渲染端，独立可验）
2. P2 接收端进度（main + renderer）
3. P4 存活探测与真刷新（main + renderer）
4. P3 布局与窗口尺寸（css + main）
5. 协议测试补齐并跑绿；用户真机验收
6. 更新 README 的功能描述与故障排查段落（多文件累加、接收端进度、发现机制变化）