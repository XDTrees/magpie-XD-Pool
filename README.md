# magpie-xdpool

把 `dsh-xdpool` 的渠道和已登录账号接入 Magpie 的第三方适配插件。

## 安装

```sh
magpie plugin add github:XDTrees/magpie-xdpool
```

完全退出并重启 Magpie 后，插件列表会出现 `XDPool Hub`。

## XDPool Hub 插件页

安装后左侧 `插件` 下会出现 `XDPool Hub`，打开可看到「渠道总览」表格，包含渠道、provider id、登录状态、模型数和登录命令说明。页面顶部有搜索框，可按渠道名或 provider id 过滤。

页面是静态只读界面，数据来自随包提供的 `page/snapshot.js`，不会在页面里显示 token、API Key 或 Cookie。

## Provider

本插件按渠道注册多个 provider：

- `xdpool-workbuddy`
- `xdpool-accio`
- `xdpool-magicrew`
- `xdpool-marvis`
- `xdpool-qiniu`

登录、账号槽、刷新、故障转移和单渠道开关由 Magpie 原生维护。可以在 Magpie 的供应商页登录，也可以使用：

```sh
magpie plugin login xdpool-accio
```

## 账号同步

插件包含从 DSH 读取已登录账号并导入 Magpie 账号槽的实现：

- 只读取 DSH store，不修改 DSH 数据；
- 通过 `client.auth.set({ path, body })` 写入 Magpie；
- 快照与页面不包含凭据字段。

启用插件即表示你授权插件读取本机 DSH 账号数据并写入 Magpie。若不想启用账号同步，可不要启用本插件。

## 测试

```sh
npm test
```

## 许可

MIT
