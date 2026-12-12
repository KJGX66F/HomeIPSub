# HomeIPSub · 家宽链式订阅（Cloudflare 版）

打开网页 → 一键导入 Clash → 选「家宽自动」→ 家宽 IP 上网。无软件、无 exe。

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/KJGX66F/HomeIPSub)

## 它怎么工作
- Worker 每 30 分钟（或按需）抓 VPN Gate 清单，筛疑似住宅 TCP 节点；
  同时抓免费前置池（默认 Global Access / zmxoo.xyz 公益订阅，备用 Free-Nodes）。
- 生成 Mihomo 链式订阅：家宽节点 `dialer-proxy` 指向「前置自动」组（url-test 选最快），
  「家宽自动」组 fallback 断线切备用（健康检查 60 秒），「家宽钉死」组锁死一条不换 IP。
- CF 只生成订阅、不经手流量；拨号在用户自己的 Clash Verge / FlClash 完成。
- 订阅参数：`?cc=JP` 只要某国；`?front=<你的Clash订阅>` 用自己的机场当前置（现抓不保存）。

## 部署（三步）
1. Cloudflare 控制台 → Workers → 创建 Worker，把 `worker.js` 全文粘贴进去，部署。
2. （可选）绑定 KV 命名空间，变量名 `SUB_KV`，做生成缓存；不绑也能跑（内存缓存）。
3. （可选）设置 Cron 触发器 `*/30 * * * *` 预热；环境变量 `SUB_TOKEN` 可给订阅加令牌。

## 订阅链接长久有效（设计原则）
- **链接本身不变**：路径固定 `/sub`，节点更新全在服务端完成，用户导入一次长期用，
  客户端按 `Profile-Update-Interval` 每小时自动拉新。
- **绑自己的域名**：部署后在 Worker 设置里绑自定义域名（如 `sub.你的域名`），
  以后换 Worker、换账号只要域名还在，订阅链接就不变；不要只发 workers.dev 地址给观众。
- **令牌一旦发布不轮换**：`SUB_TOKEN` 设了就别改，改了旧链接全失效。
- **源站挂了也不断订阅**：家宽清单 4 个镜像、前置池 4 个源轮流兜底；
  全挂时发 KV/内存里的旧缓存（保留 7 天），订阅永不返回错误页。
- **参数向后兼容**：`?cc=`、`?front=`、`?token=` 语义只增不改。

## 诚实边界
- 这是订阅版，不是本机守护版：没有预热，断线恢复是分钟级（健康检查粒度），
  已有连接会断一次；换来的是零软件、零病毒嫌疑、手机电脑都能导入。
- 免费前置池稳定性未验证；自己的机场前置是已验证路径（用户真机实测链式可通、直连不通）。
- VPN Gate 志愿者节点会掉线、IP 会变，服务端保留约 2 周日志，不要登重要账号。
