# OpenClaw Model Log

当前版本：`0.0.1`。

一个面向 OpenClaw 的**模型运行用量日志插件**。它在每轮模型调用结束时，把 OpenClaw 公开暴露的运行数据落盘为 JSONL，并提供命令行 / 聊天命令查看：

- 输入 / 输出 token
- 缓存读 / 缓存写 token，命中率
- 每个会话的上下文构成：系统提示词、工具 schema、历史消息（用户/助手/工具调用/工具结果/运行时上下文）、当前 prompt 各消耗多少 token
- 本轮估算费用（USD），含输入、输出、缓存读、缓存写分项
- 每次上游模型调用的耗时、首字节时间（TTFB）、结果、错误类别、请求/响应字节数
- provider / model / session / agent / run 等归因信息
- 输出语言：英文、简体中文、繁体中文；展示货币：USD / CNY / TWD / HKD / EUR / JPY / GBP
- `sessions --select` 可用方向键选择会话
- 按模型 provider 自动接入官方账单/余额（DeepSeek、Moonshot、OpenRouter、OpenAI、Anthropic）

默认**不记录任何提示词或回复正文**，只记录指标与标识符。

> 适用于 OpenClaw 2026.11.5（插件 API 仍为 experimental，升级 OpenClaw 后请重新验证）。

## 快速开始

```bash
cd /path/to/model-log
openclaw plugins install --link . --force --accept-capabilities
openclaw plugins enable model-log
openclaw config set plugins.entries.model-log.hooks.allowConversationAccess true
openclaw model-log doctor

# 可选：设置默认语言/货币
openclaw model-log config --lang zh-CN
openclaw model-log config --currency CNY --rate 7.2
```

发一条普通消息后查看：

```bash
openclaw model-log
openclaw model-log sessions --since 7d
openclaw model-log sessions <session-key>
```

开发时直接：

```bash
npm run dev
```

> 本仓库按开发方式使用：`openclaw plugins install --link .`。修改源码后执行 `openclaw plugins reload model-log`，不需要重新安装。

下面按“安装 → 使用 → 开发调试 → 更新”展开。

## 安装

### 方式一：本地 link（开发时推荐）

```bash
cd /path/to/model-log
openclaw plugins install --link . --force --accept-capabilities
openclaw plugins enable model-log
```

`--link` 只登记路径，不复制源码；改完代码执行 `openclaw plugins reload model-log` 即可生效。

### 方式二：从本地目录复制安装

```bash
openclaw plugins install /path/to/model-log --force --accept-capabilities
openclaw plugins enable model-log
```

复制安装不会跟随源码变化；更新后需要重新执行安装命令（见文末“更新插件”）。

### 方式三：npm / ClawHub（发布后）

```bash
openclaw plugins install openclaw-model-log
# 或显式指定 ClawHub
openclaw plugins install clawhub:openclaw-model-log
```

| 安装方式 | 源码改动是否生效 | 更新方式 | 适用场景 |
| --- | --- | --- | --- |
| `--link` 本地目录 | 执行 `reload` 后生效 | `openclaw plugins reload model-log` | 本机开发、边改边用 |
| 本地目录复制 | 不跟随源码 | 重新 `install --force` | 固定版本、临时验证 |
| npm / ClawHub | 不跟随源码 | `openclaw plugins update model-log` | 正式分发 |

### 授予会话访问权限（必须）

`llm_input` / `llm_output` 属于会话内容钩子。非内置插件必须显式授权，否则不会记录任何轮次：

```bash
openclaw config set plugins.entries.model-log.hooks.allowConversationAccess true
```

等价的 `openclaw.json` 配置：

```json5
{
  "plugins": {
    "entries": {
      "model-log": {
        "enabled": true,
        "hooks": { "allowConversationAccess": true },
        "config": {
          "retentionDays": 90,
          "trackCalls": true,
          "charsPerToken": 4,
          "language": "en",
          "currency": "USD",
          "billing": { "enabled": true, "refreshMinutes": 30 }
        }
      }
    }
  }
}
```

配置修改会热加载；**代码修改**需要 `openclaw plugins reload model-log`。

### 安装后自检

```bash
openclaw model-log doctor
```

正常输出会列出：插件启用、会话钩子授权、日志目录可写、最近记录、上下文覆盖率、价格覆盖率。遇到“没有记录”先看这里。

示例输出（数字以实际环境为准）：

```text
Model Log doctor · 0.0.1 · 7d
Log dir: /Users/me/.openclaw/model-log

Checks
✓ plugin.enabled               enabled in config
✓ plugin.conversationAccess    llm_input/llm_output hooks are allowed
✓ plugin.trackCalls            call records are on
✓ log.dir                      /Users/me/.openclaw/model-log
✓ log.writable                 /Users/me/.openclaw/model-log
✓ records.recent               12 turn(s), 20 call(s)

Turns 12 · Calls 20 · Errors 0 · Unpriced 0 · Cache hit 93.4% · Cost $0.0123
Context coverage 10/12 turn(s) · Last record 2026-11-29 20:15:00 · Files 3 (220.4KB)

No warnings. Recording is healthy.

Official [O]: deepseek ¥88.00 CNY · moonshot $12.34 USD
```

也可以直接检查运行时注册：

```bash
openclaw plugins inspect model-log --runtime --json
```

应看到 `status: loaded`、`hookCount: 4`、`cliCommands: ["model-log"]`、`commands: ["model-log"]`。

### 第一次使用

给 agent 发一条普通消息（或跑一次 CLI 轮次）：

```bash
openclaw agent --agent main --session-key agent:main:demo -m "ping"
openclaw model-log
openclaw model-log sessions agent:main:demo
```

## 记录什么、不记录什么

| 记录                                                                     | 默认不记录                             |
| ------------------------------------------------------------------------ | -------------------------------------- |
| provider / model / resolvedRef / harness                                 | 提示词正文（`capturePromptText` 关闭） |
| 输入、输出、缓存读、缓存写、总 token                                     | 模型回复正文                           |
| 缓存命中率、prompt token 总量                                            | 工具参数、工具结果                     |
| 上下文各组件的字符数与归因 token（system/tools/history/prompt）          | 上下文正文（只记录字符数）             |
| 费用（分项 + 合计）                                                      | API Key、认证信息                      |
| 每次模型调用的耗时、TTFB、outcome、错误类别、请求/响应字节数             | 图片、附件内容                         |
| sessionId / sessionKey / agentId / runId / callId / 上游 request-id 哈希 | 完整上游请求 ID                        |

如需记录提示词预览，显式开启并限制长度：

```json5
{
  "plugins": {
    "entries": {
      "model-log": {
        "enabled": true,
        "hooks": { "allowConversationAccess": true },
        "config": {
          "capturePromptText": true,
          "promptPreviewChars": 120
        }
      }
    }
  }
}
```

## 配置项

| 字段                 | 类型    | 默认值                     | 说明                                                              |
| -------------------- | ------- | -------------------------- | ----------------------------------------------------------------- |
| `logDir`             | string  | `<state-dir>/model-log`    | 日志目录。支持 `~`；相对路径按 OpenClaw state 目录解析            |
| `retentionDays`      | number  | `90`                       | 保留天数；`0` 表示永久保留。启动时和每 24h 清理一次旧日文件       |
| `trackCalls`         | boolean | `true`                     | 是否记录每次上游模型调用（耗时/错误/字节数）                      |
| `capturePromptText`  | boolean | `false`                    | 是否记录提示词预览；默认关闭                                      |
| `promptPreviewChars` | number  | `120`                      | 预览最大字符数（0–2000）                                          |
| `charsPerToken`      | number  | `4`                        | 上下文组件 token 估算的字符/token 比；最终会按实际 prompt token 缩放 |
| `language`           | string  | `"en"`                     | 默认输出语言：`en`、`zh-CN`、`zh-TW`                              |
| `currency`           | string  | `"USD"`                    | 默认展示货币：`USD`、`CNY`、`TWD`、`HKD`、`EUR`、`JPY`、`GBP`      |
| `currencyRates`      | object  | `{}`                       | 展示汇率，单位：每 1 USD 对应的目标货币数；覆盖内置近似汇率        |
| `pricing`            | object  | `{}`                       | 价格覆盖表，单位 **USD / 1M tokens**，键为 `provider/model` 或模型名 |
| `billing`            | object  | 见“官方账单与余额”         | 官方账单/余额自动刷新配置：`enabled`、`refreshMinutes`、`timeoutMs`、`include` |

`pricing` 示例（覆盖没有在 OpenClaw 配置里写价格的模型）：

```json5
{
  "plugins": {
    "entries": {
      "model-log": {
        "config": {
          "pricing": {
            "hongmacc/opus-4": {
              "input": 15,
              "output": 75,
              "cacheRead": 1.5,
              "cacheWrite": 18.75
            }
          }
        }
      }
    }
  }
}
```

## 语言与货币

默认语言是 `en`，默认展示货币是 `USD`。两者都可以持久化修改，也可以在单次命令上用参数覆盖。

### 查看 / 修改默认值

```bash
openclaw model-log config                       # 查看当前语言/货币/汇率/日志目录
openclaw model-log config --lang zh-CN          # 设为简体中文
openclaw model-log config --lang zh-TW          # 设为繁体中文
openclaw model-log config --lang en             # 设为英文
openclaw model-log config --currency CNY --rate 7.2   # 设为人民币并写入汇率
openclaw model-log config --currency USD        # 设为美元
```

等价的持久化配置：

```json5
{
  "plugins": {
    "entries": {
      "model-log": {
        "config": {
          "language": "zh-CN",
          "currency": "CNY",
          "currencyRates": { "CNY": 7.2 }
        }
      }
    }
  }
}
```

`currency` 的汇率含义是「1 USD = N 目标货币」。内置近似汇率：USD 1、CNY 7.2、TWD 32、HKD 7.8、EUR 0.92、JPY 150、GBP 0.79。正式对账请用 `--rate` 或 `currencyRates` 配置成自己的汇率。

### 单次命令覆盖

所有命令都支持：

```bash
openclaw model-log --lang zh-CN --currency CNY
openclaw model-log sessions --lang zh-TW --currency TWD
openclaw model-log sessions <key> --lang en --currency USD
openclaw model-log --lang zh-CN --currency CNY --rate 7.35
```

| 参数 | 说明 |
| --- | --- |
| `--lang <code>` | 本次输出语言：`en`、`zh-CN`、`zh-TW` |
| `--currency <code>` | 本次展示货币：`USD`、`CNY`、`TWD`、`HKD`、`EUR`、`JPY`、`GBP` |
| `--rate <number>` | 本次使用的汇率（每 1 USD 对应单位数），不写入配置 |

### 重要说明

- 记录本身始终以 **USD** 保存；货币只是展示层转换，不会改写历史数据。
- `--json` 输出里的 `cost` / `totals.cost` 仍是 USD；同时带有 `display` 元数据（语言、货币、汇率）。
- CSV 导出新增 `costDisplayCurrency`、`costDisplayRate`、`costDisplayTotal` 三列，`costTotal` 仍是 USD。
- `config --lang/--currency/--rate` 修改会写入 `plugins.entries.model-log.config`，配置热加载；无需重启 Gateway。
- CSV / JSON 字段名固定为英文，`--lang` 只影响人类可读文案；`--currency` 只影响展示金额与 `costDisplay*` 列。

## 官方账单与余额

插件会根据当前 `models.providers` 自动识别支持的 provider，并在 Gateway 后台定期拉取官方账单/余额，作为**独立于每轮估算**的官方数据源。

```bash
openclaw model-log billing              # 查看已缓存的官方快照
openclaw model-log billing sync         # 立即请求官方 API
openclaw model-log billing sync --provider deepseek
openclaw model-log billing sync --json
openclaw model-log billing sync         # 立即刷新
```

`openclaw model-log` / `doctor` 的末尾也会显示一行：

```text
Official [O]: deepseek ¥88.00 CNY · openrouter $5.67 USD (used $1.23 / credits $6.90)
```

### 自动接入的 provider

| Provider | 官方来源 | 数据 | 凭据 |
| --- | --- | --- | --- |
| DeepSeek | [`GET /user/balance`](https://api-docs.deepseek.com/api/get-user-balance/) | 余额、赠金、充值余额 | 现有 provider Key |
| Moonshot | [`GET /users/me/balance`](https://platform.kimi.ai/docs/api/balance) | 可用/赠金/现金余额 | 现有 provider Key |
| OpenRouter | [`GET /credits`](https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits) | 总 credits、已用、剩余 | 现有 provider Key |
| OpenAI | [Organization Costs API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs) | 最近 30 天组织花费 | `OPENAI_ADMIN_KEY` |
| Anthropic | [Organization Cost Report](https://platform.claude.com/docs/en/api/admin/cost_report/retrieve) | 最近 30 天组织花费 | `ANTHROPIC_ADMIN_KEY` |

未列出的 provider（如 z.ai、MiniMax、Hongmacc 等）没有稳定公开的账户级 API，`billing` 会标记为 `unsupported`，不会伪造数据。

### 配置

```json5
{
  "plugins": {
    "entries": {
      "model-log": {
        "config": {
          "billing": {
            "enabled": true,          // Gateway 后台自动刷新
            "refreshMinutes": 30,     // 0 关闭后台自动刷新
            "timeoutMs": 8000,
            "include": []             // 额外探测的 provider id
          }
        }
      }
    }
  }
}
```

- `billing.enabled` 默认 `true`；后台服务在 Gateway 启动约 5 秒后首次刷新，之后每 30 分钟一次。`refreshMinutes: 0` 关闭后台刷新，仍可用 `billing sync` 手动刷新。
- OpenAI / Anthropic 的 Admin Key 只从环境变量读取，**不会**使用推理 Key，也不会写入日志：
  - `OPENAI_ADMIN_KEY` 或 `OPENAI_ADMIN_API_KEY`
  - `ANTHROPIC_ADMIN_KEY` 或 `ANTHROPIC_ADMIN_API_KEY`
  - 也可以用 OpenClaw 配置注入：
    ```bash
    openclaw config set env.vars.OPENAI_ADMIN_KEY sk-admin-...
    openclaw config set env.vars.ANTHROPIC_ADMIN_KEY sk-ant-admin-...
    ```
- 余额类接口使用 OpenClaw 已解析的 provider 凭据，不额外保存密钥。
- 官方快照写入 `billing-YYYY-MM-DD.jsonl`，与每轮 `usage-*.jsonl` 分开；保留期与日志一致。

### 边界

- OpenAI / Anthropic 是**组织级、最近 30 天**花费，不是单会话/单轮费用，不能直接分摊到 `session`。
- 官方账单可能有延迟、补扣、赠送额度、折扣、税费；余额类接口只反映当前余额。
- 每轮 `cost` 仍保持本地价格估算 `[E]`；官方数据只标 `[O]`，不混入 `turn.cost`。
- 官方金额按 provider 返回的原币种展示（如 DeepSeek CNY、OpenRouter USD），不使用 `--currency` 的展示汇率换算，避免二次换算失真。
- 后台刷新失败会写一条 `status: "error"` 的快照，`billing` 会显示错误，`openclaw model-log` 汇总不展示失败项。

## 使用

### 常用命令

```bash
openclaw model-log                          # 最近 24h，按模型汇总
openclaw model-log --since 7d --by day      # 最近 7 天，按天
openclaw model-log sessions                 # 会话列表：token/缓存/费用/上下文
openclaw model-log sessions <key>           # 单会话详情
openclaw model-log sessions <key> --context # 只看上下文构成
openclaw model-log sessions --select        # 方向键选择会话
openclaw model-log recent                   # 最近轮次
openclaw model-log recent calls             # 最近上游调用
openclaw model-log billing                  # 官方账单/余额快照
openclaw model-log billing sync             # 立即刷新官方账单/余额
openclaw model-log export --format csv --since 30d --out usage.csv
openclaw model-log config                   # 查看当前配置
openclaw model-log config --lang zh-CN --currency CNY --rate 7.2
openclaw model-log doctor                   # 自检
```

`--since` 支持 `90m`、`24h`、`7d`、`2w`、`today`、`all`、`YYYY-MM-DD`。

### 输出示例

```text
Model log · 24h · 2026-11-29 00:00 → 2026-11-30 00:00
Turns 12 · Calls 20 · Errors 0 · Unpriced turns 0
Log dir: /Users/me/.openclaw/model-log
Context sent: system 21% · tools 78% · history 1% · prompt 0% (12 turn(s) with breakdown) [C]

MODEL[M]   TURNS[M]  INPUT[P]  OUTPUT[P]  CACHE_R[P]  CACHE_W[P]  HIT%[D]  COST[E]  CALLS[M]  ERR[M]  P50[M]  P95[M]
deepseek/deepseek-flash  12  14.0k  3.2k  220.4k  0  94.0%  $0.0123  20  0  1.2s  3.4s
TOTAL                   12  14.0k  3.2k  220.4k  0  94.0%  $0.0123  20  0  1.2s  3.4s

COST is an estimate in USD from local model pricing (cache reads and writes priced separately).
Official [O]: deepseek ¥88.00 CNY · moonshot $12.34 USD
[P] ... · [E] ... · [D] ... · [M] ... · [C] ... · [O] official provider billing/balance
```

### 聊天命令

只注册一个聊天命令：

```text
/model-log
/model-log 7d
/model-log sessions
/model-log sessions <session-key>
/model-log sessions <session-key> context
/model-log recent
/model-log recent calls
/model-log billing
/model-log config
/model-log doctor
```

### 交互式选择会话

`sessions` 不带 key 时默认输出会话列表；加 `--select` 进入方向键选择：

```bash
openclaw model-log sessions --select
openclaw model-log sessions --select --json   # 输出候选 JSON
```

- `↑/↓` 移动，`Enter` 确认，`Esc` 取消
- 非 TTY、CI 或 `--select` 下没有 TTY 时自动打印候选列表和下一步命令

### 命令参数

| 参数 | 适用命令 | 说明 |
| --- | --- | --- |
| `--since <range>` | `model-log`、`sessions`、`recent`、`export`、`doctor` | 时间范围 |
| `--by <dimension>` | `model-log` | `model`、`provider`、`agent`、`session`、`day` |
| `--context` | `sessions <key>` | 只显示上下文构成 |
| `--select` | `sessions` | 无 key 时弹出方向键选择器 |
| `--calls` | `recent` | 显示上游调用而不是轮次 |
| `--limit <n>` | `sessions <key>`、`recent` | 返回条数 |
| `--lang <code>` | 所有命令 | 本次语言；在 `config` 上表示修改默认值 |
| `--currency <code>` | 所有命令 | 本次货币；在 `config` 上表示修改默认值 |
| `--rate <number>` | 所有命令 | 本次汇率；在 `config` 上表示写入默认汇率 |
| `--json` | 所有命令 | 机器可读 JSON |
| `--provider <id>` | `billing` / `billing sync` | 过滤或刷新单个 provider |

## 命令参考

以下示例使用默认英文 / USD；加 `--lang zh-CN --currency CNY` 可切换语言和货币。为便于阅读，示例省略了末尾的 `[P]/[E]/[D]/[M]/[C]/[O]` 图例行；实际输出一定会附带。

### 1. `openclaw model-log`

默认汇总最近 24h，按模型分组。

```bash
openclaw model-log
openclaw model-log --since 7d --by day
openclaw model-log --json
```

参数：`--since`、`--by`、`--lang`、`--currency`、`--rate`、`--json`。

### 2. `openclaw model-log sessions [session]`

一个命令覆盖会话列表、会话详情和上下文构成：

```bash
openclaw model-log sessions                    # 列表
openclaw model-log sessions agent:main:demo    # 详情
openclaw model-log sessions agent:main:demo --context
openclaw model-log sessions --select           # 方向键选择
```

```text
Session: agent:main:demo
Agent main · Models deepseek/deepseek-flash · Turns 12 · Calls 20 · Errors 0
Range 2026-11-01 08:00:00 → 2026-11-29 20:15:00

Tokens: input 14.0k · output 3.2k · cacheRead 220.4k · cacheWrite 0 · prompt 220.4k [P]
Cache hit 94.0% · Cost $0.0123 [D/E]
Context window: 220.4k / 1.00m (22.0%) [P]

Context composition (12 turn(s) with breakdown) [C]
COMPONENT        TOKENS  SHARE   CHARS
System prompt      4.6k  20.8%   18.4k
Tool schemas      17.0k  77.1%   68.0k
...
```

### 3. `openclaw model-log recent [kind]`

合并原来的 `tail` 和 `calls`：

```bash
openclaw model-log recent                 # 最近轮次
openclaw model-log recent calls           # 最近上游调用
openclaw model-log recent --calls         # 同上
openclaw model-log recent -n 20
openclaw model-log recent calls --since 24h --json
```

`recent --json` 返回 `{ kind, records, provenance }`。

```text
20:57:29  deepseek/deepseek-flash  in 9.9k [P]  out 3.2k [P]  cache 24.6k [P] (71.4% [D])  $0.006927 [E]  elapsed 17.38s [M]

20:57:29  deepseek/deepseek-flash  ok [M]  9.63s [M]  ttfb 190ms [M]  49.0KB→17.3KB [M]
```

### 4. `openclaw model-log billing [sync]`

官方账单/余额。默认只读缓存；`sync` 立即请求官方 API。

```bash
openclaw model-log billing
openclaw model-log billing sync
openclaw model-log billing sync --provider deepseek
openclaw model-log billing sync --json
```

```text
Official provider billing
PROVIDER[O]  TYPE[O]  CURRENCY[O]  BALANCE[O]       SPEND / USAGE[O]  UPDATED[M]           STATUS[O]
deepseek     balance  CNY          ¥88.00 CNY      —                 2026-11-30 09:30:00  ok
moonshot     balance  USD          $12.34 USD       —                 2026-11-30 09:30:00  ok
openai       spend    USD          —                $1.20 USD / 30d   2026-11-30 09:30:00  ok
```

### 5. `openclaw model-log export`

导出 JSONL / CSV；CSV 含上下文列和展示货币列。

```bash
openclaw model-log export --format csv --since 7d --out /tmp/model-log.csv
openclaw model-log export --format jsonl --since all > /tmp/model-log.jsonl
```

```text
Wrote 42 records to /tmp/model-log.csv
```

### 6. `openclaw model-log config`

查看或修改默认语言、货币、汇率；日志目录、保留天数、账单刷新也会显示。

```bash
openclaw model-log config
openclaw model-log config --lang zh-CN
openclaw model-log config --currency CNY --rate 7.2
openclaw model-log config --json
```

```text
Model Log config
Current language: en
Current currency: USD ($, 1 USD = 1 USD)
Log dir: /Users/me/.openclaw/model-log
Retention: 90 day(s)
Billing: on, refresh every 30 min
```

### 7. `openclaw model-log doctor`

检查 hook 授权、日志目录、最近记录、上下文覆盖、账单状态。

```bash
openclaw model-log doctor
```

```text
Model Log doctor · 0.0.1 · 7d
Log dir: /Users/me/.openclaw/model-log

Checks
✓ plugin.enabled               enabled in config
✓ plugin.conversationAccess    llm_input/llm_output hooks are allowed
✓ log.dir                      /Users/me/.openclaw/model-log
✓ log.writable                 /Users/me/.openclaw/model-log
✓ records.recent               12 turn(s), 20 call(s)

Turns [M] 12 · Calls [M] 20 · Errors [M] 0 · Unpriced [M] 0 · Cache hit [D] 93.4% · Cost [E] $0.0123
Context coverage [C] 10/12 turn(s) · Last record [M] 2026-11-29 20:15:00 · Files [M] 3 (220.4KB)

No warnings. Recording is healthy.
Official [O]: deepseek ¥88.00 CNY · moonshot $12.34 USD
```

## 费用是怎么算的

价格单位统一为 **USD / 1M tokens**，与 OpenClaw 的 `models.providers.<provider>.models[].cost` 一致：

```
cost = input × input_rate + output × output_rate
     + cacheRead × cacheRead_rate + cacheWrite × cacheWrite_rate
```

价格来源优先级（低 → 高）：

1. agent 目录下的 `models.json`（OpenClaw 的模型目录快照，含内置目录价格）
2. `openclaw.json` 中的 `models.providers.*.models[].cost`
3. 插件配置里的 `pricing`

字段说明：

- `cost.status = "complete"`：四个分项都有价格。
- `cost.status = "partial"`：部分分项缺价格或缺 token，合计为已定价部分之和。
- `cost.status = "recorded"`：本地没有价格，回退到 OpenClaw 会话记录里的 `assistant.usage.cost`；`recordedCost.scope = "last-call"` 表示它只覆盖该轮最后一次模型调用，不等于整轮费用。
- `cost.status = "unavailable"`：完全无法定价（记录仍保留 token 指标）。
- 有本地价格时，`cost` 按整轮 `usage` 计算；`recordedCost` 仅作参考，二者在工具循环多调用时可能不同。
- `cost.rates` 会随记录一起落盘，便于事后核对当时使用的价格。
- 模型配置了阶梯价（`tieredPricing`）时，`cost.tiered = true`，合计按基础档位估算。

缓存命中率定义：

```
cacheHitRate = cacheRead / (input + cacheRead)
promptTokens = input + cacheRead + cacheWrite
```

`input` 是未命中缓存的输入 token（与 OpenClaw 会话记录中的语义一致）。

## 数据来源与真实性

### 直接来自 OpenClaw / provider

| 字段 | 来源 | 性质 |
| --- | --- | --- |
| `usage.input` / `output` / `cacheRead` / `cacheWrite` / `total` | `llm_output` hook 的 `usage`（OpenClaw 对 provider usage 的归一化结果） | provider 上报，插件不解析原始响应 |
| `contextUsedTokens` | `lastAssistant.usage.contextUsage.promptTokens` | 最后一轮模型调用的真实 prompt 占用 |
| `contextTokenBudget` | `llm_output` / 会话运行时 | 模型上下文窗口 |
| `durationMs` / `timeToFirstByteMs` / `requestPayloadBytes` / `responseStreamBytes` | `model_call_ended` | OpenClaw 传输层测量 |
| `outcome` / `errorCategory` / `failureKind` | `model_call_ended` | OpenClaw 传输层分类 |
| provider / model / resolvedRef / harnessId / sessionId / agentId / runId | hook event 与 ctx | 宿主归因元数据 |
| `lastAssistant.usage.cost` | OpenClaw 会话记录 | 宿主记录；可能是 core 按价格表估算，也可能是 provider 返回的计费字段，插件标记为 `host-recorded` |
| `billing-*.jsonl` 的官方账单/余额 `[O]` | provider 官方账单/余额 API | 账户/组织级；与每轮 `cost` 分开 |

### 本地计算或估算

| 字段 | 算法 | 性质 |
| --- | --- | --- |
| `cacheHitRate` | `cacheRead / (input + cacheRead)` | 由 provider token 派生，非 provider 直接指标 |
| `cost` | token × 本地价格（USD/1M） | **估算**，不是账单 |
| `cost.rates` / `cost.source` | 实际使用的价格表快照 | 可审计 |
| `recordedCost` | 宿主记录的 `assistant.usage.cost` | 通常只覆盖最后一次模型调用（`scope: "last-call"`） |
| `contextBreakdown` | `llm_input` 字符数 `/ charsPerToken`，再按比例缩放到真实 prompt token | **估算**，适合看占比 |
| `images` | `llm_input` 图片块数量 | 只计数，不估算视觉 token |
| 会话/按天/按模型汇总 | 对上述记录求和 | 派生数据 |
| 展示货币金额 | USD × 本地汇率 | 展示层换算，不是 provider 账单 |

### 输出中的真实性标记

所有人类可读输出（model-log 汇总 / sessions / recent / doctor / billing / 会话候选列表）都会带短标记或末尾说明行：

| 标记 | 含义 |
| --- | --- |
| `[P]` | OpenClaw 转发的 provider 上报值（token、上下文窗口） |
| `[E]` | 本地价格估算（费用） |
| `[D]` | 由上报 token 派生（缓存命中率） |
| `[M]` | 宿主实测/记录（耗时、TTFB、字节数、轮次/调用计数） |
| `[C]` | 按字符估算并分摊的上下文拆分 |
| `[O]` | provider 官方账单/余额（由 provider 官方 API 返回） |

表格列头会带对应标记；表格/报告末尾会再打印一行简短图例：

```text
[P] provider-reported via OpenClaw · [E] local-price estimate · [D] derived from reported tokens · [M] host-measured/recorded · [C] estimated context split · [O] official provider billing/balance
```

`sessions` 报告还会在具体行上直接标注：

- `Tokens: ... [P]`
- `Cache hit ... [D] · Cost ... [E]`
- `Context window: ... [P]`（最后一轮调用的窗口占用）
- `Context composition ... [C]`

机器可读输出：

- `--json` 顶层带 `provenance` 对象。
- JSONL 的每条 `turn` / `call` 记录带自己的 `provenance`。
- CSV 带 `usageSource`、`costSource`、`costStatus`、`ctxAttribution` 等列。

### 已知边界

- provider 未返回 usage、流中断、请求失败时，token 可能缺失或为 0；插件不会编造数字，字段为 `null` 或 0，并保留错误信息。
- `llm_output` 是一轮 attempt 的聚合（工具循环内多次模型调用会求和）；`model_call_ended` 是单次上游请求。两者不能简单一一对应，单次调用的 token 拆分不可得。
- 多调用轮次里，`contextBreakdown` 以轮次开始时的上下文快照按比例分摊聚合 prompt token；工具循环中途新增的工具结果不会出现在该轮快照里。
- `cost` 依赖本地价格表；订阅套餐、折扣、长上下文附加价、阶梯价、税费都不会自动反映。阶梯价会标记 `cost.tiered`，但合计仍按基础档位估算。
- 汇率是本地配置的近似值；`currency` 只改变展示，不改变记录中的 USD 费用。
- 日志写入失败时该条记录缺失；读取时损坏行会被跳过并在 `doctor` 中报告。
- 插件默认不记录提示词/回复正文，只记录字符数、token、耗时、费用和标识符。

### 如何核验

```bash
# 1) 导出原始记录，核对 usage / cost.rates / recordedCost
openclaw model-log export --format jsonl --since 24h --out /tmp/model-log.jsonl

# 2) 与会话报告交叉核对
openclaw model-log sessions <key> --json

# 3) 对比 provider 后台的 token/账单
#    token 应接近 provider 的 usage 上报；费用可能因本地价格表不同而有差异

# 4) 检查数据流健康度
openclaw model-log doctor
```

## 数据文件

默认目录：`~/.openclaw/model-log/`（`openclaw model-log config` 和 `doctor` 会显示该路径）。日志按 `retentionDays` 自动清理；需要立即清理可直接删除 `usage-*.jsonl` / `billing-*.jsonl`。

按本地日期分文件，权限 `0600`：

```
usage-2026-11-29.jsonl
usage-2026-11-30.jsonl
```

每行一个 JSON 对象，`kind` 为 `turn` 或 `call`。

`turn` 字段（节选）：

```json
{
  "v": 1,
  "kind": "turn",
  "ts": "2026-11-29T14:45:07.139Z",
  "runId": "787d...",
  "sessionId": "1f52...",
  "sessionKey": "agent:main:demo",
  "agentId": "main",
  "provider": "deepseek",
  "model": "deepseek-flash",
  "resolvedRef": "deepseek/deepseek-flash",
  "harnessId": "openclaw",
  "reasoningEffort": null,
  "fastMode": null,
  "usage": { "input": 7275, "output": 2, "cacheRead": 14720, "cacheWrite": 0, "total": 21997 },
  "promptTokens": 21995,
  "cacheHitRate": 0.669243,
  "cacheReadShare": 0.669243,
  "cost": {
    "currency": "USD",
    "status": "complete",
    "input": 0.0021825,
    "output": 0.0000024,
    "cacheRead": 0.00008832,
    "cacheWrite": 0,
    "total": 0.00227322,
    "source": "config",
    "rates": { "input": 0.3, "output": 1.2, "cacheRead": 0.006, "cacheWrite": 0 }
  },
  "recordedCost": { "total": 0.00227322, "source": "host-recorded", "scope": "last-call" },
  "provenance": {
    "usage": "provider-reported",
    "timing": "host-measured",
    "cost": "local-price-estimate",
    "cacheHitRate": "derived",
    "context": "estimated-chars-scaled"
  },
  "elapsedMs": 691,
  "contextTokenBudget": 1000000,
  "contextUsedTokens": 21994
}
```

`call` 字段（节选）：

```json
{
  "v": 1,
  "kind": "call",
  "ts": "2026-11-29T14:45:07.114Z",
  "runId": "787d...",
  "callId": "787d...:model:1",
  "provider": "deepseek",
  "model": "deepseek-flash",
  "api": "openai-completions",
  "transport": "auto",
  "durationMs": 613,
  "timeToFirstByteMs": 231,
  "outcome": "completed",
  "errorCategory": null,
  "failureKind": null,
  "requestPayloadBytes": 85112,
  "responseStreamBytes": 705,
  "provenance": {
    "timing": "host-measured",
    "outcome": "host-measured",
    "usage": "not-in-call-event"
  }
}
```

`turn` 还会带上 `contextBreakdown`（从 `llm_input` 采集，只有字符数与 token 归因，不含正文）：

```json
{
  "contextBreakdown": {
    "source": "llm_input",
    "attribution": "proportional",
    "charsPerToken": 4,
    "actualPromptTokens": 21994,
    "estimatedPromptTokens": 62817,
    "totalChars": 251269,
    "messageCount": 1,
    "toolCount": 51,
    "images": 0,
    "components": [
      { "id": "system", "label": "System prompt", "chars": 52587, "tokens": 4603, "share": 0.209284 },
      { "id": "tools", "label": "Tool schemas", "chars": 197184, "tokens": 17260, "share": 0.784759 },
      { "id": "history.user", "label": "History · user", "chars": 0, "tokens": 0, "share": 0 },
      { "id": "prompt", "label": "Current prompt", "chars": 117, "tokens": 10, "share": 0.000455 }
    ]
  }
}
```

- `contextTokenBudget` 是该轮使用的模型上下文窗口；`contextUsedTokens` 是该轮最后一次模型调用的 prompt token（真正占用窗口的值）。没有这两个字段的记录会省略上下文窗口行。
- 一条 turn 可能对应多条 call（工具循环、重试）。汇总时 token/费用来自 turn，耗时/错误来自 call。

### 官方账单快照

官方账单/余额单独写入 `billing-YYYY-MM-DD.jsonl`，不混入 `turn.cost`：

```json
{
  "v": 1,
  "kind": "billing",
  "billingKind": "balance",
  "ts": "2026-11-30T01:30:00.000Z",
  "provider": "deepseek",
  "source": "deepseek-balance",
  "status": "ok",
  "currency": "CNY",
  "balance": 88.0,
  "grantedBalance": 5,
  "toppedUpBalance": 83.0,
  "available": true
}
```

- `billingKind`: `balance`（DeepSeek/Moonshot）、`credits`（OpenRouter）、`cost`（OpenAI/Anthropic 官方 30 天花费）。
- `status`: `ok` / `error`；`error` 记录经过脱敏，不含密钥。
- 与 `usage-*.jsonl` 分开保留，`billing` 命令和 `openclaw model-log` / `doctor` 的 `[O]` 行使用最新快照。
- `--json` 输出中的费用字段固定为 USD，并附带 `display: { language, currency, rate, costUnit }`；需要展示货币金额时用 `cost * rate`。
- CSV 导出新增 `costDisplayCurrency`、`costDisplayRate`、`costDisplayTotal`，原有的 `costTotal` 保持 USD。

## 每个会话的上下文消耗

```bash
openclaw model-log sessions --since 7d
```

```
SESSION                          TURNS  INPUT  OUTPUT  CACHE_R   HIT%      COST  SYSTEM  TOOLS  HISTORY  PROMPT
agent:main:demo             12   14.0k    3.2k   220.4k  94.0%  $0.0123    4.6k  17.0k      400      20
```

```
openclaw model-log sessions agent:main:demo
```

```
Cache hit 94.0% · Cost $0.0123
Context window: 220.4k / 1.00m (22.0%)

Context composition (12 turn(s) with breakdown)
COMPONENT            TOKENS  SHARE   CHARS
System prompt          4.6k  20.8%   18.4k
Tool schemas          17.0k  77.1%   68.0k
History · user           32   0.1%     368
History · assistant      43   0.1%     485
Runtime context         242   0.5%    2.8k
Current prompt           20   0.0%     235
```

归因方式与边界：

- 采集时机：每轮 `llm_input`，记录 system prompt、工具 schema、历史消息、当前 prompt 的字符数，并统计图片块数量。
- token 估算：`chars / charsPerToken`，再按比例缩放到该轮 provider 实际报告的 prompt token（`input + cacheRead + cacheWrite`），因此各组件之和 = 真实 prompt token。
- 这是**按字符占比的归因**，不是 provider 的分组件账单；适合看“谁占大头”，不适合做精确计费。
- 上下文快照取该轮开始时的状态；工具循环中新增的工具结果会体现在下一轮快照里。
- 会话报告同时给出 `contextTokenBudget` 对标：该会话历史最大 `contextUsedTokens`（最后一轮模型调用的 prompt token） / 模型上下文窗口；没有 `contextUsedTokens` 的记录不显示该行。
- 图片只统计块数，不估算视觉 token；其实际 token 会分摊到文本组件，`images` 字段可作提示。
- 缓存命中由 provider 按请求返回，只有请求级总量，**无法拆分到单个上下文组件**；会话级/轮次级缓存命中率是准确的。
- `openclaw model-log export --format csv` 会附加 `ctxSystem`、`ctxTools`、`ctxHistory*`、`ctxPrompt`、`ctxImages`、`ctxPromptTokens`、`ctxAttribution` 等列，方便在表格/BI 里按会话分析。

## 实现说明

- 通过 OpenClaw 公开的 typed hooks 采集：`llm_input`、`llm_output`、`model_call_ended`，不读取 SOUL/会话正文，也不 hook 网络层。
- `llm_input` 只统计字符数与图片块数，正文不会写入日志；`contextBreakdown` 中不含任何消息内容。
- 写入策略：`appendFile` 串行队列，单行 JSON；hook 同步返回，不阻塞模型轮次。
- 写入失败只记插件 warning，不影响 agent 运行。
- 损坏行（写入中断）在读取时跳过并计数，不会让命令崩溃。
- 日志目录默认 `0700`，文件 `0600`。
- 语言/货币只影响展示层：记录里的费用固定为 USD，表格按所选货币换算；JSON 的 `cost` 仍是 USD，CSV 同时提供 `costTotal`（USD）和 `costDisplayTotal`（展示货币）。
- 官方账单/余额由 Gateway 内的 `model-log-billing` service 定期刷新，写入独立的 `billing-*.jsonl`；不进入 `turn.cost`，也不写入使用统计。

## 兼容性

- OpenClaw `2026.11.5` 验证通过（Gateway 热加载、CLI、真实模型轮次）。
- 插件 API 属于 experimental；升级 OpenClaw 后请运行 `openclaw plugins lint --root .`、`openclaw plugins inspect model-log --runtime --json` 并做一次真实轮次验证。
- 不同类型 runtime（如 Codex harness）暴露的字段可能不同；缺失字段会记录为 `null`，不会编造。

## 开发与调试

无运行时依赖，纯 ESM JavaScript。日常循环：

```bash
npm test            # 53 个单元测试
npm run lint        # openclaw plugins lint --root .
npm run doctor      # openclaw model-log doctor
npm run dev         # 监听源码：测试 → lint → reload → inspect → doctor
npm run dev:once    # 只跑一轮，不进入 watch
```

`npm run dev` 需要 `openclaw` 在 `PATH` 中，按 `Ctrl+C` 停止 watch。它的行为：

1. 监听 `index.js`、`src/`、`test/`、`openclaw.plugin.json`、`package.json`；
2. 有改动先跑单测；单测失败**不会** reload，避免把坏代码推进 Gateway；
3. 单测通过后执行 lint、`openclaw plugins reload model-log`、运行时 inspect、doctor；
4. 打印一条冒烟测试命令，方便继续验证真实轮次。

手动循环（等价）：

```bash
npm test
openclaw plugins lint --root .
openclaw plugins reload model-log
openclaw plugins inspect model-log --runtime --json
openclaw model-log doctor
```

### 调试常用命令

```bash
# 另开一个终端跟随 Gateway 日志（插件加载、hook 被拦截、reload 失败都在这里）
openclaw logs --follow --plain

# 只看最近日志
openclaw logs --limit 200 --plain | grep -i "model-log\|hook"

# 提高日志级别后运行 CLI 命令
openclaw --log-level debug model-log doctor

# 触发一次真实轮次并立即查看
openclaw agent --agent main --session-key agent:main:demo -m "ping"
openclaw model-log recent -n 5
openclaw model-log sessions --since 1h

# 直接看原始记录（JSONL）
tail -n 3 ~/.openclaw/model-log/usage-$(date +%F).jsonl
```

### 常见问题

| 现象 | 原因 / 处理 |
| --- | --- |
| `doctor` 报 `conversation-access` | 执行 `openclaw config set plugins.entries.model-log.hooks.allowConversationAccess true` |
| `doctor` 报 `no-records` | Gateway 没加载插件、没发生新轮次，或插件被禁用；先 `openclaw plugins inspect model-log --runtime --json` |
| 有 turn 但没有 `contextBreakdown` | `llm_input` 未被采集（例如 hook 被拦截）；确认授权后重新产生一轮 |
| `reload` 超时 / 提示 retained work | 有正在运行的 turn 持有旧插件实例；等它结束再 reload |
| 改了代码但行为没变 | 代码修改不会随配置热加载；执行 `openclaw plugins reload model-log` |
| 价格显示 `—` / `unpriced` | 模型没有本地价格；在 `plugins.entries.model-log.config.pricing` 或 `models.providers.*.models[].cost` 补价格 |

### 目录结构

```
index.js              插件入口（注册 hooks / CLI / 聊天命令）
openclaw.plugin.json  清单（config schema、cliCommands）
scripts/dev.mjs       开发循环（watch + test + reload + doctor）
src/
  recorder.js         hook → 记录
  context.js          上下文组件测量与 token 归因
  pricing.js          价格索引与费用计算
  usage.js            usage 归一化与缓存指标
  store.js            JSONL 读写 / 轮转清理
  stats.js            时间范围、聚合、分位数、会话汇总
  format.js           表格与人类可读格式（表格宽度感知 CJK）
  i18n.js             en / zh-CN / zh-TW 文案
  money.js            货币、汇率与金额格式化
  display.js          单次语言/货币/汇率解析
  prompt.js           会话候选列表与方向键选择器
  width.js            CJK 显示宽度计算
  doctor.js           安装/记录自检
  settings.js         语言/货币配置持久化
  cli.js              openclaw model-log 命令树
  command.js          /model-log 聊天命令
test/                 node:test 单元测试
```

## 更新插件

| 安装方式 | 更新命令 | 是否需要重装 |
| --- | --- | --- |
| `--link`（当前开发方式） | `openclaw plugins reload model-log` 或 `npm run dev:once` | 不需要 |
| 本地目录复制 | `openclaw plugins install /path/to/model-log --force --accept-capabilities` | 需要 |
| npm / ClawHub | `openclaw plugins update model-log` | 不需要 |

### link 安装（开发）

```bash
# 修改源码后
npm run dev:once
# 或
openclaw plugins reload model-log
```

不需要重新 install。改 `openclaw.plugin.json` 的 `configSchema` / 命令元数据后，同样 reload。

### 复制安装 / npm / ClawHub

```bash
# 本地目录重新安装（覆盖）
openclaw plugins install /path/to/model-log --force --accept-capabilities

# npm / ClawHub 已跟踪安装
openclaw plugins update model-log
```

### OpenClaw 升级后

OpenClaw 二进制/服务升级后，先重启 Gateway 服务，再检查插件：

```bash
openclaw daemon restart
openclaw plugins lint --root /path/to/model-log
openclaw plugins reload model-log
openclaw model-log doctor
```

插件 API 仍是 experimental；升级后建议再跑一次真实轮次，确认 hooks 和字段仍然可用。

## 卸载

```bash
openclaw plugins disable model-log
openclaw plugins uninstall model-log
```

日志文件不会自动删除；确认不再需要后手动删除 `~/.openclaw/model-log/`。

## 许可

MIT
