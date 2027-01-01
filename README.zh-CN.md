<div align="center">

# specialist-subagents

换了 MCP 客户端，仍能让同一个 subagent 接着做上次的任务。每个座位保留任务和交接记录。通过 run ID 可以查看派单时选了哪个模型、实际尝试过哪些后端，以及最终用了多少 token。

![Node >= 22.19.0](https://img.shields.io/badge/Node-%3E%3D22.19.0-339933) ![Zero npm deps](https://img.shields.io/badge/npm_deps-0-blue) ![Windows · macOS · Linux](https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-blue) ![Code license: MITNC-1.0](https://img.shields.io/badge/code_license-MITNC--1.0-green)

**`简体中文` · [`English`](./README.md)** · [v0.3.0 · 更新日志](./CHANGELOG.zh-CN.md) · 需求以 `doc/PRD.md` 为准（[查看](./doc/PRD.md)）

**[从智能体到组织](https://homura-tokido.com/from-agents-to-organizations.html)**　·　[English](https://homura-tokido.com/from-agents-to-organizations-en.html)<br>
把一百份 PDF 陆续交给同一位专家。到了第一百零一份，它会反过来提醒我什么？

<img src="./doc/wall-preview.webp" width="880" alt="实时岗位墙：长驻 specialist 座位与后端控制">

</div>

> [!TIP]
> 如果这套跨客户端编排方案对你的工作流有帮助，欢迎在右上角顺手点一个 **Star**，让更多人看到它。

## 快速开始

以下安装命令适用于全新安装。使用已有派生版本时，请在原有副本中按其本地说明操作，先核对 `preferences.json` 和数据目录。

### 让 AI agent 安装

把下面这段话复制给能在本机执行命令、配置 MCP 的编程 agent。你也可以[手动安装](#手动安装)。

```text
请把 https://github.com/HomuraTokido/specialist-subagents 接入我们正在用的 MCP 客户端。
按 doc/connect.zh-CN.md 检查本机环境，优先复用已有安装和已登录的后端。
服务还没启动就启动它，配置客户端时保留我已有的其他 MCP 服务。
需要我登录或重启客户端时，告诉我具体怎么做。
接好后，从当前客户端调用 role_list，告诉我返回了哪些岗位。
这次只验证连接，执行 demo 或实际派单前先问我。
```

### 派出第一单

打开一个你想了解的项目，把下面这段话发给 agent。**这一步会让模型执行真实任务，可能消耗付费额度。**

```text
请用 specialist-subagents 的 seat_start 给 explorer 派一单只读调查。
把 cwd 设为当前项目的绝对路径。请它找出启动入口，说明主要模块如何协作，
并标出对应的文件路径和行号。
任务完成后，汇总调查结果，附上 run ID。
根据最终执行记录告诉我实际用了哪个后端和模型，无法确认的部分注明未知。
```

### 手动安装

你需要 **Git**、**Node.js >= 22.19.0**，以及已登录的 `codex`、`claude`、`agy`（Antigravity）或 `grok` CLI。也可以安装 `pi` 并配置 `DEEPSEEK_API_KEY`。本仓库无需 `npm install`。CLI 订阅与按量使用均可能产生费用。

```bash
git clone https://github.com/HomuraTokido/specialist-subagents.git
cd specialist-subagents
node src/role-contract.mjs
node bin/specialist-subagents.mjs start
```

保持这个终端打开，`start` 会在前台监听。打开 **http://127.0.0.1:43130** 查看实时岗位墙。在另一个终端进入**同一个仓库目录**，检查服务状态并接入客户端。以下命令适用于 Bash 或 PowerShell 中的 Claude Code，其他客户端见[接入指南](./doc/connect.zh-CN.md)。

```bash
node bin/specialist-subagents.mjs status
claude mcp add -s user specialist-subagents -- node "$PWD/bin/specialist-subagents.mjs" mcp
```

请当前客户端调用 `role_list`。能列出岗位就说明 MCP 已接通。要验证后端能否完成任务，可以用上面的「派出第一单」。

- **本地自检**　`node src/role-contract.mjs` 只检查岗位合同，不启动 daemon。`node --test "tests/scenarios/*.scenario.mjs"` 使用模拟后端和临时数据验证场景，无需模型凭据。这些检查只覆盖部分 PRD 需求。
- **可选的 CLI 演示**　`node bin/specialist-subagents.mjs demo` 会另起临时服务，让模型执行真实任务，可能产生费用。它需要已登录的后端或已配置的 runtime 和 API key，整个过程独立于你的 MCP 客户端。
- 向具备写入或 shell 权限的岗位派单前，请先阅读[安全与权限边界](#安全与权限边界)。

### 引导与本地 runtime 配置

交互引导会询问是否安装可选 `pi` 到 `../runtimes/pi`，或跳过（默认）。有订阅 CLI 时，跳过选择写入 `.data/onboarding.json`，以后不重复询问；`pi` 安装失败也可继续使用该 CLI。无订阅 CLI 时，拒绝安装或安装失败会阻止激活。命令存在不代表已登录；`pi` 安装成功也不代表密钥齐备，派单前仍需配置 `DEEPSEEK_API_KEY`。

非交互 `start` 从不读取 stdin，缺后端时打印警告并允许看门狗启动，不会阻塞等待输入。非交互 `demo` 在未检测到订阅 CLI、也没有 `pi` 与密钥组合时退出。daemon 启动成功不代表模型一定能接单。

在仓库根目录新建已 gitignore 的 `.runtime.json`，指定 `pi` 入口、可选 `hskills` 路径与称呼：

```json
{
  "runtime": "../runtimes/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
  "skills": "../hskills",
  "caller_title": "operator"
}
```

手动安装 `pi` 可使用与引导相同的固定版本：

```bash
npm --prefix ../runtimes/pi install @earendil-works/pi-coding-agent@1.5.2
```

### `web_researcher` 联网与可选 `hwiki`

搜索使用 `node tools/web-search.mjs "查询"`，在 `.runtime.json` 配置 `agentWebSearch`；密钥为 `TAVILY_API_KEY` / `BRAVE_API_KEY`。优先 Tavily，失败后按配置回退 Brave。读原页与站点结构使用另行安装且已认证的 `tvly`：`tvly extract`、`tvly map`、`tvly crawl`。

装有 `hwiki` 时，岗位先检索本地笔记，新查到的材料通过 `hwiki ai-note` 写回。未安装时直接交回结论和来源链接，缺少 `hwiki` 不列入未完成。

daemon 在 PATH 找到 `hwiki` 时，需要选择能通过 CLI 写入笔记的后端。Codex 的只读沙箱和 Grok 的领域工作目录都无法保证写回，此时首选和回退均跳过这两家。如果岗位授权范围内没有兼容后端，服务会在开座位前说明原因。没有 `hwiki` 命令时，Codex 仍可在只读沙箱里使用原生搜索。只注册 MCP 服务不会安装 CLI。

## 为什么用 specialist-subagents？

| 需求 | 服务如何处理 |
| --- | --- |
| 换客户端继续工作 | 服务通过共享的 SQLite 台账，按目录（`cwd`）或领域（`domain`）找到原来的座位。 |
| 把独立任务交给专岗 | [Fresh Mode](#fresh-mode) 让专家这一单跳过历史。岗位、选档规则和权限保持不变。 |
| 核对实际使用的模型 | 将 `seat_start.initial_route` 与 `task_result` 中的后端尝试记录和用量报告对照。 |
| 管理长会话 | 上下文占用达到 50% 时，岗位墙提示拆分。达到 80% 时，由完成任务的模型在原会话中写交接。 |
| 查询历史结果 | 一次性任务结束后，座位自动归档，仍可凭 run ID 查询报告。 |
| 减少 Codex 额度不足导致的失败 | 派单前检查 Codex 五小时和每周用量。剩余额度不足时，优先尝试其他后端。认证或订阅受限时暂停使用该后端 30 分钟。额度耗尽且重置时间已知时，等重置后再用。 |
| 安装服务 | 服务使用 Node.js 内置的 SQLite 和 HTTP 模块，无需安装 npm 依赖。后端 CLI 需要单独安装。 |
| 用验收反馈改进 skill | 服务可根据困难记录和返工情况生成改进建议，审核后再启用。未配置 `hskills` 时可只用岗位合同，也可以按岗位设置 `skill_loop: false`。 |

## 架构

<img src="./doc/specialist-flow.webp" width="880" alt="MCP 客户端经本地 daemon 共享长驻 specialist、后端调度与可选 skill 闭环">

标准 MCP stdio 壳转发到本地 HTTP daemon。持久身份与记录保存在客户端进程外的 SQLite 台账，切换后端仍可保留座位记录。Claude Code、Codex、Antigravity、OpenCode 等 MCP 客户端可以共享同一服务。

本仓可独立使用，也可按需搭配 [HomuraTokido/hskills](https://github.com/HomuraTokido/hskills)，获得岗位 skill 演化与跨客户端规则编译；搭配 [HomuraTokido/hwiki](https://github.com/HomuraTokido/hwiki)，获得本地知识存储、带防泄密筛查的检索索引与混合检索。基础派单无需这两个可选仓库。

## 岗位与后端

### `roles.json` 中的 9 个岗位

<table>
  <tr>
    <td align="center"><img src="./assets/roles/leader.png" width="168" alt="leader"><br><b><code>leader</code></b><br><sub>组长编排</sub></td>
    <td align="center"><img src="./assets/roles/explorer.png" width="168" alt="explorer"><br><b><code>explorer</code></b><br><sub>只读摸底</sub></td>
    <td align="center"><img src="./assets/roles/web_researcher.png" width="168" alt="web_researcher"><br><b><code>web_researcher</code></b><br><sub>联网查证</sub></td>
    <td align="center"><img src="./assets/roles/coder.png" width="168" alt="coder"><br><b><code>coder</code></b><br><sub>定点实现</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="./assets/roles/tester.png" width="168" alt="tester"><br><b><code>tester</code></b><br><sub>独立验证</sub></td>
    <td align="center"><img src="./assets/roles/librarian.png" width="168" alt="librarian"><br><b><code>librarian</code></b><br><sub>知识归档</sub></td>
    <td align="center"><img src="./assets/roles/refiner.png" width="168" alt="refiner"><br><b><code>refiner</code></b><br><sub>skill 提炼</sub></td>
    <td align="center"><img src="./assets/roles/handyman.png" width="168" alt="handyman"><br><b><code>handyman</code></b><br><sub>零碎杂活</sub></td>
  </tr>
</table>

| 岗位 | 能力（`grant`） | 寻址 | 合同 |
| --- | --- | --- | --- |
| `explorer` | `read` | 目录（`cwd`） | 只读调查调用链与改动边界。 |
| `web_researcher` | `read`、`web`、`shell` | 领域（`domain`） | 联网查证与原页提取。 |
| [`product`](./dispatch/zh-CN/product.md) | `read` | 目录（`cwd`）或一次性 | 按需从用户看得到的材料出发，把一条使用路径写成可验证的验收用例。 |
| `coder` | `read`、`write`、`shell` | 目录（`cwd`） | 按组长定死的改法实现。 |
| `tester` | `read`、`shell` | 目录（`cwd`） | 独立测试，不改源码。 |
| `librarian` | `read`、`write` | 目录（`cwd`） | 整理知识笔记，自动本地 `commit`，可选 `sync_remote`。 |
| `refiner` | `read`、`write` | 服务内部派发 | `skill_refiner: true`，按困难证据提炼岗位 skill 候选。 |
| `handyman` | `read`、`write`、`shell` | 目录（`cwd`） | 无对应专岗的通用杂活。同目录可续接，`skill_loop: false`。 |
| `leader` | `read`、`write`、`shell`、`dispatch` | 目录（`cwd`） | 只走 `claude / codex / antigravity`；`timeout_minutes: 240`；`skill_loop: false`。 |

**什么时候派给 Product？** 用户看到「导出完成」却找不到文件时，把操作步骤和界面提示交给 `product`，让它提出一条能验证用户是否找得到文件的用例。调用方决定采纳哪些用例，可再交给 `tester` 实际验证。其他任务无需经过 Product。

新增岗位需补齐 `roles/<role>.md`、匹配的 `roles/<role>.VERSION` 和 `roles.json` 条目。缺合同或版本不一致时，daemon 在绑定端口前拒绝启动。

**语言说明：** `roles/*.md` 提示词合同刻意保持中文，作为真实生产工程样本。Web UI（`?lang=en|zh`）、CLI、MCP instructions、`dispatch/*.md` 与 `doc/connect.md` 默认英文；`SPECIALIST_SUBAGENTS_LANG=zh` 提供中文模式，网页顶栏 `EN / 中文` 可切换。中文指南位于 `dispatch/zh-CN/` 与 `doc/connect.zh-CN.md`。

岗位墙默认用 **PR** 表示 Product。可以添加 `assets/roles/product.png` 自定义立绘。8 张默认演示立绘位于 `assets/roles/<role>.png`，由作者用 `GPT Image 2.5` 制作；`leader.png` 三位模型拟人形象设定致谢 [ZipZipPipe](https://space.bilibili.com/4168597)。用自己的图片覆盖同名文件、刷新浏览器即可生效，无需重启。立绘与 `doc/wall-preview*.webp` 截图不在根目录 MITNC-1.0 许可范围内，单独限定非商业用途，见[许可](#许可)、[NOTICE](./NOTICE) 与 [assets/roles/LICENSE.md](./assets/roles/LICENSE.md)。

代码字体优先使用已安装的 Maple Mono CN，或 `assets/fonts/maple/` 下的 `MapleMono-CN-Regular.ttf` / `MapleMono-CN-Medium.ttf`，缺省回退系统等宽字体。`assets/fonts/maple/*.ttf` 已 gitignore，干净克隆不带这些字体。

### 执行后端与水位调度

`src/cli-runner.mjs` 支持订阅 CLI `codex`、`grok`、`claude`、Antigravity 的 `agy`；按量 DeepSeek 经 `src/seat-runner.mjs` 调用 `pi`。`SPECIALIST_AGY_BIN` 可覆盖 `agy` 路径，显式空值或不存在的路径均不回退。

[presets.json](./presets.json) 定义后端顺序、`standard` / `max` 型号、思考档位、上下文容量、压缩参数和各岗位 `best`。当前例子：Codex `gpt-6.1-sol`、Antigravity 标准档 `gemini-4-hydrogen-medium`、高档 `claude-opus-5-5-high`。岗位墙可选最佳默认、指定后端及闪电（`max`）档，本机覆盖存于 `.data/backend-prefer.json` 和 `.data/presets.json`。最佳默认按岗位适配与能力选择，不按成本偏好选择；实际调度仍考虑健康与配额。获准联网的岗位可用 Codex 原生搜索，无需在 shell 中另开网络访问。Codex 高阈值压缩（`compact.codex` / `model_context_window`）及待端到端实测说明见 [doc/impl/compaction.md](./doc/impl/compaction.md)。

派单前，`src/presets.mjs` 结合 `.data/backend-health.sqlite`（缺库时只读兼容旧 `.data/backend-health.json`）与本地 Codex rollout 最新 5 小时 / 周配额水位。认证或订阅受限冷却 **30 分钟**；配额耗尽按已知重置时间冷却，未知时兜底 **15 分钟**；启动故障冷却 **5 分钟**。高压时 Codex 后移；用户显式点名可保留高压首选，但满额或冷却时仍避让。

Codex 每单按会话用量的增量记账，含收尾请求。无法核实增量时用量记为未知。五小时和周额度按报告中的周期长度区分，缺少的额度不显示。

成本报告按岗位和模型显示可计价单数与总单数。每采用一单的成本等于全部可计价任务的费用除以其中直接采用的单数。用量或价格未知的任务保留验收结论，费用和分母都不计入。按量估算使用记录中的金额。API 标价折算优先采用已有折算值，缺失时按具体型号查[价目表](./src/pricing.mjs)。实际扣费以账单为准。

岗位的最佳默认先读 `presets.json`，再应用 `preferences.json`，最后使用 `.data/presets.json` 中本机保存的有效选择。

后端在**动手前**失败可顺延下一家；**动手后**失败则保留现场、列出已改文件并停止自动重试。唯一例外：`model_refusal*` 安全过滤事件允许一个不带历史的新会话接手一次，记为 `takeover`。

带 `dispatch` 的岗位由 `cli-runner` 挂载本服务 MCP，并注入 `SPECIALIST_CALLER_SEAT` / `SPECIALIST_CALLER_DISPATCH`。`leader` 只见派单、结果、验收工具，普通岗位不能继续派人。

## 仓库偏好设置

仓库根目录可选用 `preferences.json`。文件缺省时下列三个开关均关闭，显式设置的环境变量 `1` 或 `0` 优先。修改文件后重启相应进程。

| 字段 | 用途 |
|---|---|
| `refineByAge` | 启用按时间触发的改进。对应 `SPECIALIST_SUBAGENTS_REFINE_BY_AGE`。 |
| `compactContext` | 精简普通成员上下文。对应 `SPECIALIST_SUBAGENTS_COMPACT_CONTEXT`。 |
| `windowsUserEnvironmentFallback` | 只在 Windows 默认安装的 Antigravity 使用 Gemini 且未继承密钥时，允许从当前 Windows 用户环境恢复。显式指定 CLI 路径或自定义服务地址时不读取。对应 `SPECIALIST_SUBAGENTS_WINDOWS_USER_ENVIRONMENT_FALLBACK`。配置里只写开关，不写密钥。 |

可用 `"language": "zh"` 或 `"language": "en"` 指定本副本的默认语言。环境变量 `SPECIALIST_SUBAGENTS_LANG` 优先。

例如 `{"compactContext": true}` 仅启用上下文精简。格式错误、未知字段或非布尔开关会明确报错。维护时可调用 `archivePlan(db, { includeLegacy: true })` 识别已改为按领域寻址的历史目录座位。日常归档不会启用这一条件。

### 单独调整岗位

把 `roles` 放进根目录的 `preferences.json`。键名使用已注册的岗位 ID。以下示例让 Explorer 继续使用已有 skill，关闭该岗位自动生成改进候选的功能。

```json
{
  "roles": {
    "explorer": {
      "preferredBackend": "codex",
      "preferredLevel": "standard",
      "backends": ["codex", "claude", "deepseek"],
      "skillLoop": false,
      "useSkill": true
    }
  }
}
```

- `preferredBackend` 和 `preferredLevel` 分别设置最佳默认后端和档位。档位为 `standard` 或 `max`。本机保存值只覆盖对应岗位，单次指定档位和健康重排仍然有效。
- `backends` 是有顺序的非空名单，不能重复、不能扩大岗位原有范围。`deepseek` 会结束回退链，使用时放在最后。设置页只提供允许的选项。旧选择已不在名单内时，该岗位回到可用的默认后端，保留有效档位。
- `skillLoop` 控制是否参加自动改进。`useSkill` 单独控制标准执行器是否在记忆之前附带岗位 skill。未配置的字段继续使用仓库默认值。
- 这五个字段是全部可调项。不能在这里覆盖授权、合同、命令或任意启动参数。改完偏好后重启相关进程。可用 `node src/role-contract.mjs` 在启动前检查。

## 派生版本只新增文件

需要保留上游完整实现时，在派生仓库新增 `PUBLIC_BASE`，单独一行记录已合入的上游 commit 完整 ID。没有启用该约定的独立仓库无需创建此文件。

- `npm run check:shared` 检查基准中的全部受跟踪文件。`npm test` 和 CI 也会运行这项检查。独立仓库会显示未配置基准。
- 允许在任何目录新增文件，已有路径不能修改、删除、改名、改变类型或执行位。工作区和 index 分别检查。配置了指向本地副本的 `upstream` 时还会比对上游工作区和实际文件。
- 检查不会联网。派生仓库的本地 Git 历史必须包含基准。更新时先合入所需的上游 commit，解决与新增文件的同名冲突，将 `PUBLIC_BASE` 更新到对应上游版本，用 `git add PUBLIC_BASE` 暂存后再检查。基准必须已合入或在本次合并中，且自身不含派生标记。离线检查无法验证来源，选取基准时还要核对上游身份。

## MCP 工具与宿主差异

`seat_start` 可用 `level: "standard"` 或 `"max"` 指定单次档位，不改变全局设置或下一单。设置页展开时显示完整模型目录，已保存但暂时不在目录里的模型也会保留。需要输入其他名称时，选择列表末尾的“自定义模型…”。

MCP 握手识别到 Antigravity 或非 WSL 环境（Windows 原生、非 WSL Linux、macOS）的 Codex 后会隐藏 `task_wait`，直接调用也会被拒绝。运行在 Linux WSL 内的 Codex 客户端（含 `full`、`core` 与 Leader）保留 `task_wait`：完成通知登记成功时仍优先通知并按原 run 调用 `task_result`，未登记通知时可用 `task_wait` 按原 run 等待报告或稍后用 `task_result` 取回。按 `seat_start.next` 操作。Antigravity 使用后台 CLI 等待。其他客户端可在工具可见时使用阻塞等待。

开启 `SPECIALIST_SUBAGENTS_CODEX_NOTIFY=1` 后优先使用 Desktop 工具管道。Linux 没有该管道时，MCP 可经本机 Codex App Server 的私有 socket 将任务完成事件交回已加载的原会话。此方式需要服务端支持 `turn/start.toolOutput`，并装有 Node 的可选模块 `ws`（Debian 软件包 `node-ws`）。更新后请在 Desktop 新会话中使用。投递被拒绝或结果不明时不会自动重发。

服务环境变量取 `1` 开启、`0` 关闭。`SPECIALIST_SUBAGENTS_COMPACT_CONTEXT` 精简普通成员的上下文，保留项目规则。`SPECIALIST_SUBAGENTS_REFINE_BY_AGE` 每小时检查低频岗位，至少 2 条新困难且最早已满 14 天时也可派出 refiner，可能增加模型调用。条数和天数分别由 `SPECIALIST_SUBAGENTS_REFINE_MIN_COUNT`、`SPECIALIST_SUBAGENTS_REFINE_MAX_AGE_DAYS` 调整。两项默认关闭，原有 5 条触发规则保留。

如需恢复上一份备份，可用 `node bin/specialist-subagents.mjs rollback <岗位> --reason "原因"` 或 `skill_rollback`。没有备份时拒绝恢复。现行文件有手工改动时先核对，再决定是否用 `--force` 跳过当前文件校验。

`src/mcp-stdio.mjs` 不自持状态；握手时读取 [dispatch/team-leader.md](./dispatch/team-leader.md) 作为 MCP `instructions`。`dispatch_guide` 按需提供总纲或单岗指南。公开工具名、CLI 名与 `seat-coder-16` 等标识保持稳定；座位表示持久 specialist 身份。

`seat_start.initial_route` 显示派单时首选的后端、模型、档位和推理强度。使用该单的 `run` 调用 `task_result` 或 `task_wait`，核对实际尝试的顺序和最终用量报告。自行选择模型的程序返回 `initial_route: null`。

| 分组 | 工具 | 用途 |
| --- | --- | --- |
| 派单与结果（4） | `seat_start`、`task_wait`、`task_result`、`task_cancel` | `seat_start` 立即返回座位号与 run 号，接受 `cwd`、`domain`、`topic`、点名 `seat` 与 `fork: "context" \| "fresh"`。`task_wait` 阻塞等报告；`task_result` 取结果；`task_cancel` 终止进程树，保留座位与台账。 |
| 岗位与座位（7） | `role_list`、`seat_list`、`seat_show`、`seat_rename`、`seat_close`、`seat_merge`、`seat_split` | 实时岗位、后端与水位信息；名录、详情、改名、归档、合并并交接、按主题拆分。 |
| 验收与记忆（3） | `seat_verdict`、`memory_write`、`memory_read` | `accepted` / `revised` / `rejected`，后两者进入困难账本。记忆单条 4000 字符，注入预算 4096 字节；`fact` 优先于 `lesson` / `note`。 |
| 困难与演化（5） | `difficulty_report`、`difficulty_decide`、`candidates`、`candidate_decide`、`skill_rollback` | 查看、裁决困难；审阅 skill 候选 diff，执行 `enable` / `reject` / `defer` / `supersede`。`--profile core` 隐藏并禁用此组。 |
| 派活指南（1） | `dispatch_guide` | 读取组长指南或 `dispatch/<role>.md`。 |

## Fresh Mode

先选岗位，再判断历史能否帮上忙。比如同一目录的 `coder` 只看本单和当前文件就能改好文案。调用 `seat_start` 时，把示例目录换成项目的绝对路径。

```json
{"role":"coder","cwd":"/project","fork":"fresh","task":"只把 src/Save.tsx 的按钮文字从「保存」改成「保存草稿」，报告改动行。"}
```

只靠现场就能独立完成的任务，无论规模大小，都可用 `fork: "fresh"`。独立复核也适用。分身保留岗位合同、已启用的技能、岗位通用记忆和工作目录，跳过专家的会话、报告、交接、专长与待办。分身与专家共享文件，避免并行修改同一批文件。完成后分身关闭，报告归档，原会话保持不变。

要沿用此前的决策或调研结果时，省略 `fork`。专家正忙会自动开带历史的分身，空闲时要这样做可传 `fork: "context"`。首次指定目录或领域会建立常驻专家。目录岗位既不点名也不传 `cwd` 时只在临时目录跑一单。

## 核心机制

上下文占用达到 50% 时提示拆分，达到 80% 时才在业务结束后自动写交接。此前发生过压缩也会提示拆分。交接沿用实际完成任务的后端、模型和会话。无法续接时不换模型重跑，等下次成功完成业务再判断。每个座位在该阈值只成功交接一次。优先读取最近一次请求的用量，没有数据时按正文估算。60,000 字符只用于装载历史。

Codex 压缩旧会话后，座位仍可按原线程 ID 续接。服务会查找台账中的 `.jsonl` 文件及同名 `.jsonl.zst`，两者并存时优先使用普通文件。文件由 Codex 管理，无需手动解压或修改台账。

已有专家的会话文件缺失或不可读时，服务优先查找已登记的报告，其次按旧任务编号查找磁盘报告，最后查找该任务在台账中的输出末段。下一单会收到标明来源、任务编号和状态的简短摘录，以及已有的专长说明和待办。恢复过程不改写旧记录。选择空白分身（`fork: "fresh"`）时仍不带历史。

- **连续性与分身**（`src/exec.mjs`、`src/closing.mjs`）：每次 run 记录续接会话、装载记录或全新对象等方式。任务附带近期记录、`SPECIALIST_SEAT_HANDOFF_FILE` 与目录变化摘要；合同 / skill 变更通过 `resume-notice.md` 增量告知。座位正忙或显式 `fork` 时派生并行分身，结束后记录归回主座位、关闭分身。超长任务经 `task.md` 透传，避开命令行长度限制。
- **异步进程树清理与孤儿接管**（`src/proc.mjs`）：Windows 异步执行 `taskkill /PID <pid> /T /F`，POSIX 按进程组终止，不阻塞事件循环。daemon 重启后接管台账中仍存活的进程并完成统一收尾。
- **困难豁免与审核门**（`src/skill-loop.mjs`、`src/expected-traces.mjs`）：累计 5 条困难触发 `refiner` 条件检查。`expected_traces` 豁免 `tester` 测出代码失败、`coder` 查旧引用零命中等正常岗位现象；越界、异常报错、连续重复重试进入证据账本。候选 `SKILL.md` 经人工 / 组长 `enable` 后才写入配置的 skills 仓库。未配 `hskills` 可用纯合同模式；`skill_loop: false` 关闭单岗提炼。

## 安全与权限边界

### 明确非目标与关键提示

- 本服务负责本地编排，不提供托管模型或 OS 沙箱。交互式 `start` / `demo` 需要至少一家已安装且已登录的支持 CLI，或 `pi` 加 `DEEPSEEK_API_KEY`；检测到命令不代表认证有效。
- `web_researcher` 可用 shell；Antigravity 路径使用 `agy --dangerously-skip-permissions`。Windows 上这些路径没有 OS 级写拦截，包括 `tester` 顺延到 Antigravity 的情形。
- `commit_after_run` 岗位（如 `librarian`）会暂存 **cwd 内全部尚未 commit 的改动**，包括本单以外的工作。
- 默认绑定 `127.0.0.1:43130`。多用户主机需设 `SPECIALIST_SUBAGENTS_TOKEN`；浏览器来源校验无法认证其他本地进程。

### 详细约束与 HTTP 控制面规则

`deny_intent: ["write"]` 在启动门禁中约束工具白名单，不授予 `edit` / `write`。具备 `bash` 的岗位需要沙箱与合同共同约束，白名单无法限制任意 shell 命令的全部副作用。默认联网岗位 `web_researcher`、以及顺延到 Antigravity 的 `tester`，可用 shell 并以 `agy --dangerously-skip-permissions` 启动。Antigravity 在 Windows 上无法阻断 `cwd` 外写入，这些路径的禁写边界依赖岗位合同，**没有 OS 级写拦截**。

`commit_after_run` 岗位结束后，服务会暂存并在本地 commit **座位 `cwd` 内全部尚未 commit 的改动**，范围包括本单以外的文件。只有暂存区出现 `cwd` 外改动时，才拒绝 commit 并撤回本次暂存。此类任务应避开混有未完成手工改动的目录。

Hwiki 自身的 CLI / MCP 工具只做本地 commit，不联网同步。但 `librarian` 默认 `sync_remote: true`。目标仓库显式设置 `git config --local claude.allowPush true`，即授权本编排服务在 `librarian` 整理前后执行 pull 与 `git push`。Hwiki 防泄密筛查保护的是检索索引（`document-index`），不拦截文件写入或本地 git commit。

HTTP 控制面校验 `Host`，只接受 `127.0.0.1`、`localhost`、`[::1]`。非 GET / HEAD 请求携带 `Origin` 时，必须严格匹配本端口的 `http://127.0.0.1` 或 `http://localhost`；携带 `Sec-Fetch-Site` 时仅接受 `same-origin` / `none`。非空 JSON 请求体需使用 `Content-Type: application/json`；`POST /shutdown` 可用空 body。 请求体超过 1 MiB 时返回 HTTP 413。

`Origin` / `Sec-Fetch-Site` 只拦截浏览器跨站请求。未设 `SPECIALIST_SUBAGENTS_TOKEN` 时，同机非浏览器进程不带这两个头即可访问 `/seat/start`、`/presets`、`/shutdown`，并利用当前用户 CLI 登录态派发带 shell 的岗位。多用户主机、共享服务器或存在不可信本地脚本的机器应设 token。

设置 `SPECIALIST_SUBAGENTS_TOKEN` 后，除 `GET /health` 外均需 `Authorization: Bearer <token>`。daemon 与 CLI / MCP 客户端配置相同值，CLI / MCP 自动附带该头；直接访问岗位墙及自写 HTTP 客户端也需提供该头。普通浏览器地址栏无法附带它，需使用已认证的本地代理或客户端。

## CLI 清单

`--help` / `-h` 显示完整帮助；全局 `--port <number>` 覆盖环境变量端口；`start --non-interactive` 禁止询问，`start --reset-onboarding` 清空已保存的引导选择。

```text
node bin/specialist-subagents.mjs <start|status|stop|seats [state]|pool|wait <seat|run> [--timeout s]|refine <role>|mcp|demo>
```

| 命令 | 行为 |
| --- | --- |
| `start` / `status` / `stop` | 启动、查看或优雅停止本机 daemon。已装看门狗时，`stop` 后会在一分钟内按新 `src/` 或 `roles.json` 拉起；停止前需检查活跃任务。 |
| `seats [state]` | 查看座位名录，可按状态筛选。 |
| `pool` | 一行显示执行中的任务数和近 30 天活跃专家数。服务不可用时显示未知，不阻塞。 |
| `wait <seat\|run> [--timeout s]` | 等待结束，打印与 `task_result` 相同的结果。默认 6 小时，上限 24 小时；退出码 `0` 完成、`1` 异常结束、`2` 用法错误、`3` 超时。 |
| `refine <role>` | 请求检查指定岗位是否符合 skill 提炼条件。 |
| `mcp` | 薄 stdio 转发壳；`--profile core` 隐藏并禁用 5 个 skill 提炼工具。只连接现有 daemon，不自行拉起。 |
| `demo` | 引导检查后进行真实模型派单。 |

近 30 天接过业务的未归档目录或领域专家计入活跃数，排除交接、一次性座位、分身和 Refiner。`GET /pool` 的 `text` 保留分岗位统计，另提供 `running`、`active_30d` 和 `summary`。

一次性任务结束、自动 Refiner 完成候选处理和审核后，座位自动归档。服务定期检查 24 小时未接单的空座位和退役岗位。若有在途任务、未完成事项、待交接或待审候选，则保留该座位。普通专家不因闲置归档。归档后仍可按 run 查询结果、报告和验收意见。

写交接时，服务提供原座位的专长、未完成项、上一次成功业务的报告节选和对应验收意见。原报告缺失时使用其余材料，无需读取工作目录外的文件。交接不完整时保留原座位。切换后端时，若原会话缺失或超长，服务会在原有历史预算内附上已有交接摘要。服务写交接时跳过 Git 同步、自动 commit 和移动计划。恢复会话时优先使用座位自己的最新摘要，一次性交接只附一次。

## HTTP 路由、配置与看门狗

### 本地 HTTP 接口

`src/daemon.mjs` 绑定 `127.0.0.1`，认证与来源规则见[安全与权限边界](#安全与权限边界)。岗位墙通过 `/events/wait` 长轮询增量刷新。

| 接口组 | 路由 |
| --- | --- |
| 岗位墙与健康 | `GET /`（HTML 岗位墙）、`GET /wall`（JSON API）、`GET /pool`、`GET /health`、`GET /backend/health`、`GET /assets/<file>`、`POST /shutdown` |
| 座位与派单 | `GET /roles`、`GET /seats`、`GET /seats/<id>`、`GET /run`、`POST /seat/open`、`POST /seat/bind`、`POST /seat/close`、`POST /seat/record`、`POST /seat/verdict`、`POST /seat/start`、`POST /seat/rename`、`POST /task/cancel`、`POST /seat/merge`、`POST /seat/split` |
| 记忆、成本、演化 | `POST /memory/write`、`GET /memory/read`、`GET /costs`、`GET /difficulties`、`POST /difficulties/decide`、`GET /candidates`、`POST /candidates/decide`、`POST /skill-loop/refine`、`GET /reminders` |
| 后端与预设 | `GET /backend`、`POST /backend`、`GET /presets`、`POST /presets`、`GET /settings`、`GET /models`、`GET /events`、`GET /events/wait` |

### 环境变量与本地文件

| 配置 | 含义 |
| --- | --- |
| `SPECIALIST_SUBAGENTS_PORT` | daemon 端口，默认 `43130`。 |
| `SPECIALIST_SUBAGENTS_LANG` | 覆盖本副本的语言设置。以 `zh` 开头的值启用中文，缺省为英文。网页 `?lang=en\|zh` 优先于 daemon 默认语言。 |
| `SPECIALIST_SUBAGENTS_TOKEN` | 可选 Bearer 认证；daemon 与客户端值相同。 |
| `SPECIALIST_AGY_BIN` | `agy` 精确路径；未设时先查家目录默认路径再查 PATH，显式覆盖后不回退。 |
| `SPECIALIST_SUBAGENTS_DB` | 台账路径，默认 `.data/ledger.sqlite3`。 |
| `SPECIALIST_SUBAGENTS_MAX_CONCURRENCY` | 默认 `10`，超限 HTTP 429，不排队。 |
| `SPECIALIST_SUBAGENTS_RUNTIME` | `pi` CLI 入口，也可设 `.runtime.json` 的 `runtime`。 |
| `SPECIALIST_SUBAGENTS_SKILLS` / `SPECIALIST_SUBAGENTS_HSKILLS` | 外部 skills 仓库，环境变量优先，再读 `.runtime.json` 的 `skills` / `hskills`。均未设则为 `null`，不探测个人目录，合同模式照常可用。 |
| `.schedules.json` | 已 gitignore 的本机定时配置，每分钟检查。 |

### 开机看门狗

daemon 寿命由 OS 管理，避免客户端 Job Object / cgroup 结束时连带终止活跃座位。看门狗另行安装：

- Windows：`pwsh -File tools/install-watchdog.ps1 -Install` 注册登录项 `specialist-subagents-watchdog.lnk`，每分钟检查 `/health`，不可达时拉起 daemon。
- macOS：`bash tools/install-watchdog.sh` 注册 LaunchAgent。
- Linux：`bash tools/install-watchdog-linux.sh --install` 注册 systemd 用户服务 `specialist-subagents-watchdog.service`；`--remove` 卸载。

## 测试、需求权威与 PRD 验收

需求以 [doc/PRD.md](./doc/PRD.md) 为准（已取代 `doc/REQUIREMENTS.md`）。只有 `node tools/prd-check.mjs` 决定需求状态；`npm test` 运行可移植测试套件，不能替代 PRD 检查器。端到端场景验行为，零件测试用于定位失败。

零副作用只读自检：`node src/role-contract.mjs` 只检查岗位合同，不启动 daemon；`node --test "tests/scenarios/*.scenario.mjs"` 使用假后端与临时测试状态，无需模型凭据（不代表整份 PRD 已验收）。

8 项 `LOCAL_ONLY` 依赖本机证据：**H-1、H-2**（宿主配置）、**H-4、O-2**（宿主注入与通知）、**C-6**（真实台账数字）、**B-2、K-1、K-4**（真实知识库 commit 与同步）。干净克隆缺少这些证据时退出码为 **1**，这些检查标记为 `需要本机`。这不新增需求终态，须与可移植测试结果分别说明。

```bash
node src/role-contract.mjs
node --test "tests/scenarios/*.scenario.mjs"
node tools/prd-check.mjs
node --test --test-concurrency=4 "tests/**/*.test.mjs"
```

## 许可

代码与文档采用 [MITNC-1.0](./LICENSE)。作者用 `GPT Image 2.5` 制作的默认立绘（`assets/roles/*.png`）及 `doc/wall-preview*.webp` 中的岗位肖像不在根目录 MITNC-1.0 许可覆盖范围内，具体条款与致谢以 [assets/roles/LICENSE.md](./assets/roles/LICENSE.md) 为准（亦见 [NOTICE](./NOTICE)）：**仅供非商业界面演示**，`leader.png` 角色形象设定致谢 [ZipZipPipe](https://space.bilibili.com/4168597)；商业分发或二次打包须替换或移除。
