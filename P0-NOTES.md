# P0 Step 0 吸收与契约来源

- Step 0 报告已完整落盘并只读吸收（39,906 bytes，连续两次检查大小/mtime 不变），无 `STEP0_PENDING`。
- 已确认：
  - 主网关不支持挂载自定义 HTTP 路由；插件应监听独立回环 `127.0.0.1:3477`，保留 `default { id, server }` 入口。
  - `accounts checkin` CLI 只支持 WorkBuddy 全局签到，不支持 provider/account 参数；签到 scope 固定标注 `global`。
  - `client.auth.set` 在非账号作用域以固定 providerId 写入会覆盖已有登录态；多账号槽分配依赖宿主 `inScope`，因此真实 live import 默认关闭（`liveImportEnabled: false`）。
  - `/v1/magpie/quotas?kept=1` 为读取 Magpie 保留视图（Magpie 自身 statusline 也使用 `/v1/magpie/quotas?kept=1&holds=0`）；被动读取用 `kept=1`，手动刷新传 `kept: false`（HTTP 省略 `kept` 参数触发实时拉取），服务端保留 single-flight + 60s 冷却防刷保护。
  - 原生额度没有 `checkinState` 字段；HTTP 是否恒带 `permanent/expiresAt` 未证实，缓存明确存在 `until/resetSecs/renew` 等线索。
- P0 起始说明：prompt 中给出的 Bridge 40 位写法在 SHA-256 仓中不是完整对象；实际 `origin/feat/xdpool-magpie-bridge` 为 `b31781b70a3b5045d507c3a23d5314012b37c38653bc5842b41fce607f21a27e`（前缀 `b31781b` 匹配），已据此建分支并移除 origin。
- 包 A 契约来源：`D:\Personal\Temp\xdpool-bridge-pkg-a`，commit `03fe7bb4b697b5944db99b2f057178cc41d7e264`，逐文件 SHA-256 见 `CONTRACT-PROVENANCE.json`。
