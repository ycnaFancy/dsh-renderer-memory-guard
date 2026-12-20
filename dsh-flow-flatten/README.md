# dsh-flow-flatten

把 DSH 会话滚动容器压平：阻止 Chromium 为整段消息维护一张撑满全高的合成层。
长会话里省 250–950 MB 堆外光栅内存。

## 装法

整个目录复制到 DSH profile 的 `node_modules/dsh-flow-flatten/`：

```
<profile>/node_modules/dsh-flow-flatten/
```

然后在 `<profile>/cordis.patch.yml` 末尾追加：

```yaml
- id: flow-flatten
  name: dsh-flow-flatten
```

重启 DSH 生效。

## 原理

`[data-conversation-scroll]` 原本是 `overflow-y: auto`，Chromium 因此在合成器里为整段高度建一张 texture。
69 条消息约 43000px ≈ 259 MB；长会话可达 1.15 GB，而 JS 堆通常只有 320 MB —— 差额全在堆外光栅。

本插件把 `overflow-y` 改成 `hidden !important`，并补上 wheel / 键盘滚动回退，视觉与交互不变。

实测合成层像素 `9163 万 → 969 万`（约 350 MB → 37 MB）。

## 文件

- `index.js` 插件入口（Node 侧）
- `client.js` 客户端注入（改 CSS + 滚动回退）
- `cordis.patch.yml` bundle patch，注册插件行
- `package.json` 声明 `dsh.bundle.patch` 与 `dsh.client`

## 开发验证

在仓库根目录运行：

```bash
node --test dsh-flow-flatten/test/client.test.mjs
```

测试用真实 Cordis 生命周期驱动客户端模块，只在 Node 里替身 DOM。覆盖首启、dispose 清理、同一缓存模块再次激活、激活后的 wheel / PageDown 回退，以及宿主已处理滚轮时不重复滚动。默认加载本机 DSH 内核的 `@deepseek-ai/cordis/lib/index.js`；其他安装位置用 `DSH_CORDIS_MODULE` 指向该文件。

`apply` 的卸载清理会把模块闭包里的 `disposed` 置真并移除监听与样式；再次激活必须先把 `disposed` 清零，否则 Cordis 仍会调用 `apply`，但样式和按键回退全部早退。

## 卸载

删 `node_modules\dsh-flow-flatten\` 目录，并摘掉 `cordis.patch.yml` 里那两行注册项。
不删的话内存爆满会立刻复发。
