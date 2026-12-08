# magpie-xdpool

把 `dsh-xdpool` 的账号池与 Magpie 已配置渠道汇总到一个只读插件页。

## 安装

```sh
magpie plugin add github:XDTrees/magpie-XD-Pool
```

完全退出并重启 Magpie 后，插件列表会出现 `XDPool Hub`。

## XDPool Hub 插件页

页面左侧是可搜索的渠道总览，同时包含：

- Magpie 已配置或已登录的 provider；
- DSH xdpool 账号池里的渠道和脱敏账号详情。

生成快照时只读取 `~/.config/magpie/plugin-providers.json` 的非敏感字段（`id`、`name`、`signedIn`、账号数、模型数），不会把 token、API Key、Cookie、access 或 refresh 写进页面。

页面本身是静态只读界面，不 fetch、不访问 Magpie API；数据来自随包提供的 `page/snapshot.js`。

## Provider

WorkBuddy 使用 Magpie 已有的原生 provider，本插件不再注册 `xdpool-workbuddy`。在 Magpie 供应商页登录 WorkBuddy 即可。

没有可靠原生入口的渠道仍由插件提供 provider，登录和账号槽继续由 Magpie 维护：

- `xdpool-accio`
- `xdpool-magicrew`
- `xdpool-marvis`
- `xdpool-qiniu`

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
