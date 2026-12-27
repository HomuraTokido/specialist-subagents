# 更新日志

**[English](./CHANGELOG.md) · 简体中文** · [使用说明](./README.zh-CN.md)

## [0.3.0](https://github.com/HomuraTokido/specialist-subagents/releases/tag/v0.3.0) — 2026-12-27

### 新增

- 派生仓库可通过 `PUBLIC_BASE` 和 `npm run check:shared` 检查所有上游文件是否原样保留。
- 岗位的首选后端、档位、后端名单、自动改进和 skill 注入可在 `preferences.json` 分别设置。设置页与派工遵守相同的后端范围。
- 新增只读岗位 [Product](./dispatch/zh-CN/product.md)（1.1.0），按需把用户看得到的操作步骤和结果写成验收用例，由调用方决定是否采纳。
- Web Researcher 1.4.3 增加视频原件、活动条件与实测数据的核对要求。
- 支持用 `preferences.json` 配置成员上下文、低频改进和 Windows 用户环境恢复。
- 每单可单独指定档位。模型选择器始终列出完整目录，并提供单独的自定义入口。
- 联网岗位支持 Codex 原生搜索。新增可选的低频改进、精简上下文和手动回滚。
- Codex 与 Antigravity 按宿主使用完成通知或后台等待。Codex Desktop 通过 SSH 连接 Linux 时，如果已开启通知且 Linux 端的 app server 仍载有原对话，任务完成后可唤醒该对话。
- Windows 登录启动改用 `-Install` 创建无窗口快捷方式，`-Remove` 停用。

### 变更

- 之前采用 MIT 的代码和文档改用 [MIT + NO CLAUDE（MITNC-1.0）](./LICENSE)。素材另有授权条款，见 [NOTICE](./NOTICE)。
- Codex 新开和续接任务共用内置岗位说明，明确交互主会话专属规则的适用范围。
- 岗位墙和名录复用未变化会话的拆分提示，文件或上下文上限改变后重新计算。
- `web_researcher` 明示联网工具已有的 shell 能力，实际工具清单不变。

### 修复

- Codex 的 `.jsonl` 原文件已移除时，可从有效的 `.jsonl.zst` 压缩记录续接原线程。拆分提示和自动交接也能识别压缩记录。
- 原会话无法续接时，新会话可以从已有报告或台账读取一段带来源和原任务号的摘录。空白分身跳过这一步。
- 最后一次尝试用量未知时，整单不参与计价。
- Windows 恢复提示会识别登录快捷方式，安装指令包含 `-Install`。联网研究选后端前检查 Hwiki 写回条件。
- 重启时核对进程启动时间，恢复未结任务及取消记录，自动交接续用实际模型。等待提示按单号取结果。
- Codex 换后端前的用量单独计价。岗位停用 skill 时通知续接会话，保存设置时也检查 Codex 推理档。
- Grok 初始化、模型列表和派工使用同一查找规则。超过 1 MiB 的请求返回 413。
- 真实模型场景需显式指定 `--real`。派生仓检查覆盖暂存区和基准历史。
- Linux 看门狗通过 `bash tools/install-watchdog-linux.sh --install` 安装，支持含空格路径，生成的配置未通过检查时保留原文件。
- 成本报告显示计价覆盖率。缺失价格的任务不再拉低每采用一单的成本。补充 Claude 5.5 和 Gemini 相关型号及推理档位的标价。
- Antigravity 完成 `CHECKPOINT` 压缩后，即使上下文占用降到 50% 以下，名录也会提示拆分座位。

### 从 0.2.0 升级

保留原有数据目录和本地 `preferences.json`。更新代码后，趁没有在途任务时重启 daemon，并让各 MCP 客户端重新连接。没有 `preferences.json` 也能使用。派生版本请按各自的维护说明升级。

## [0.2.0](https://github.com/HomuraTokido/specialist-subagents/releases/tag/v0.2.0) — 2026-12-16

### 新增

- `seat_start.initial_route` 显示派单时首选的后端、模型、档位和推理强度。用同一个 run ID 调用 `task_result` 或 `task_wait`，可以查看后端尝试顺序和最终用量报告。
- `pool` 和 `GET /pool` 显示正在执行的任务数和近 30 天活跃的专家数。API 保留原有的 `text` 字段，新增 `running`、`active_30d` 和 `summary`。

### 变更

- 上下文占用达到 50% 时，岗位墙提示拆分座位。提前发生上下文压缩也会触发提示。达到 80% 后，由完成任务的后端和模型在原会话中写交接。若无法续接，服务会在下一单成功后重新判断。
- 60,000 字符的限制只用于装载历史。达到这个长度不再触发自动交接。
- 一次性任务结束后，服务自动归档其座位。Refiner 完成工作和候选审核后也会归档。服务还会检查 24 小时未接单的空座位和已退役的岗位。有未完成工作或待审事项的座位继续保留。归档后仍可通过 run ID 查询报告和验收意见。

### 修复

- Codex 每单只计算本次新增的 token，包含收尾请求。服务按周期长度区分周额度和五小时额度。无法核实用量的任务单独列出，不计入成本合计。
- 同一座位因上下文占用达到 80% 而成功交接后，不会重复触发。写交接时跳过 Git 同步、自动 commit 和文件移动。
- 只读岗位写交接时可以直接获得已有的报告节选和验收意见。恢复会话时优先使用座位自己的摘要，合并或拆分时的一次性交接沿用原有历史预算。
- MCP 服务在初始化时从 `package.json` 读取版本号。

### 从 0.1.0 升级

等在途任务结束后再重启 daemon，并在各客户端重启 MCP 服务以加载新版。使用一次性座位时，请保留 `seat_start` 返回的 run ID，方便归档后查询结果。

## [0.1.0](https://github.com/HomuraTokido/specialist-subagents/releases/tag/v0.1.0) — 2026-12-12

首个公开版本支持跨 MCP 客户端复用常驻座位、向多个后端派单和在本地岗位墙查看任务。用户还可以根据验收反馈改进 skill，审核后再启用。
