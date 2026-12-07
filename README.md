# magpie-xdpool

将本机 `dsh-xdpool` 的聚合模型池接入 Magpie 的第三方适配插件。

## 安装

```sh
magpie plugin add github:XDTrees/magpie-xdpool
```

## 使用

1. 先启动 `dsh-xdpool`，确认本机网关可用（默认 `http://127.0.0.1:3425/v1`）。
2. 在 Magpie 中启用本插件，会看到 `xdpool` provider。
3. 登录入口填写网关地址，留空则使用默认地址。
4. 为 Agent 选择 `xdpool/<模型名>`。

模型列表从网关的 `/v1/models` 动态读取；若网关未启动，模型列表为空。

## 状态

这是让插件能被 Magpie 加载的最小骨架。账号池管理、凭据续期、路由组和用量看板尚未适配，后续会按 Magpie 的 provider 插件规格逐步补充。

## 许可

MIT
