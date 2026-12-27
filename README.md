# dsh-renderer-memory-guard（原 自研插件5-内存泄露修复）

面向 DeepSeek Harness 桌面版（Electron）的两个渲染进程内存治理件：

1. **dsh-flow-flatten**（DSH 插件，Web 侧注入）：把会话滚动容器 `[data-conversation-scroll]` 的 `overflow-y` 钉成 `hidden !important`，阻止 Chromium 为整段消息维护一张撑满全高的合成层 texture；再自己补回 wheel / PageUp / PageDown / Home / End / 方向键滚动。视觉与交互不变。
2. **mem-guard.mjs**（独立守护进程，CDP 驱动）：周期性对 renderer 发 `Memory.simulatePressureNotification{critical}` + `HeapProfiler.collectGarbage`，让 Chromium 把堆外光栅页还给操作系统；带卡死恢复、增长门控、单实例锁。

## 背景

长会话里 JS 堆通常只有 ~300 MB，但 renderer 私有内存可达 1.6 GB 以上。拆开看有两个来源：

- **合成层**：`overflow-y: auto` 让 Chromium 为整段高度建一张 texture，69 条消息约 43000px ≈ 259 MB，极长会话可达 1.15 GB。把 overflow-y 设为 hidden 后，实测合成层像素 9163 万降到 969 万（约 350 MB → 37 MB）。
- **堆外分配器页**：Blink / PartitionAlloc / Skia 的页只在有人主动要回时才归还 OS。实测对 renderer 发一次 critical 压力通知 + GC，私有内存从 1665.6 MB 降到 1122.7 MB，之后 30 秒没有回升。

两者正交互补：前者治「涨」，后者治「涨了不还」。

## 功能

### dsh-flow-flatten

- 客户端注入，改滚动容器样式，标记 `data-dsh-flow-flatten=on`。
- 自带滚动回退：先放行宿主滚动，setTimeout 检查 scrollTop 未变才自己滚。
- 不改宿主主程序文件，卸载即恢复。

### mem-guard.mjs

- `--cdp <port>` 直连已知调试端口；`--supervise` 自动发现 DSH 的 CDP 端口。
- 增长门控：`--min-growth`（默认 30 MB）与 `--force-every`（默认 3 分钟），避免对已经平坦的堆空转。
- 卡死恢复：CDP TIMEOUT 时让浏览器关掉 `dsh-app` target，由宿主重建页面（默认开启）。
- `--auto-revive` 默认 false：实测对 browser-level `Page.reload` 会让 renderer 一秒内崩溃。
- 单实例锁：同端口第二个守护会退出；可接管已死 PID 的陈旧锁。

## 目录结构

```text
dsh-renderer-memory-guard/
├─ dsh-flow-flatten/
│  ├─ index.js            Host 入口（ESM，导出 apply）
│  ├─ client.js           客户端注入：滚动容器压平 + 滚动回退
│  ├─ cordis.patch.yml    bundle patch，注册插件行
│  ├─ package.json        声明 dsh.bundle.patch 与 dsh.client
│  ├─ test/client.test.mjs  Cordis 生命周期与滚动回退回归测试
│  └─ README.md
├─ mem-guard.mjs          注入 CDP 的内存守护进程
└─ README.md
```

> 原项目还有两处对本机其他插件的运行时兼容补丁（把插件注册包进 try/catch 忽略重复条目）。它们是第三方插件文件的局部改动，不在本包内，发布时请勿附带第三方源码。

## 环境要求

- Windows / macOS / Linux 桌面版 DeepSeek Harness（Electron）。
- Node.js 18 及以上（dsh-flow-flatten 的 package.json 要求）。
- mem-guard 需要 DSH 启动参数带 `--remote-debugging-port=<port>`。

## 内核兼容

- `dsh-flow-flatten` 1.1.0 针对 `@deepseek-ai/dsh` **0.4.0-rc.1**（Cordis 4.3.0）核对：
  客户端模块入口 `window.__ModuleLoader__.load({ id, factory })` 与会话滚动容器选择器
  `[data-conversation-scroll]` 在该版本仍然存在；`index.js` 仍以普通 `export function apply() {}`
  形式加载，`ctx.effect()` 的清理语义不变。`engines.dsh` 为 `^0.4.0-rc.1`，旧内核请使用 1.0.x。
- 回归测试可用 `DSH_CORDIS_MODULE` 指向目标版本内核的 `@deepseek-ai/cordis/lib/index.js`。

## 安装

### dsh-flow-flatten

1. 整个目录复制到 DSH profile 的 `node_modules/dsh-flow-flatten/`。
2. 在 profile 的 `cordis.patch.yml` 末尾追加：

```yaml
- id: flow-flatten
  name: dsh-flow-flatten
```

3. 重启 DSH 生效。

### dsh-flow-flatten 开发测试

```bash
node --test dsh-flow-flatten/test/client.test.mjs
```

需要 Node.js 18+ 和已安装的 Cordis；默认读本机 DSH 内核，其他位置用 `DSH_CORDIS_MODULE` 指向 `@deepseek-ai/cordis/lib/index.js`。测试只替换 DOM，不加载真实 Electron 页面。

### mem-guard.mjs

```bash
node mem-guard.mjs --cdp 9439 [--interval 90] [--once] [--log <file>]
node mem-guard.mjs --supervise [--interval 90]
```

只有带了 `--remote-debugging-port` 才能连上；端口按实际启动参数替换。

## 实测数字（原机 2026-11）

- 合成层像素：9163 万 → 969 万（约 350 MB → 37 MB）。
- 一次压力通知 + GC：renderer 私有内存 1665.6 MB → 1122.7 MB（-542.9 MB），30 秒内未回升。
- 连跑两轮第二轮 171.4 → 171.1 MB，所以需要增长门控。

## 已知边界

- 只影响渲染进程内存，不解决宿主进程的内存占用。
- 高度依赖 Chromium 的 CDP 行为，Electron 升级后需回归验证。
- `Page.reload` 自动恢复默认关闭，启用前先确认不会触发 renderer 崩溃。

## 许可

MIT，见 LICENSE。
