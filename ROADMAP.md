# Antigravity 独立工程子代理 · 执行路线

目标：主助手只分配任务和验收，官方 agy 自主完成有边界的工程工作。减少主模型中间上下文，不以换模型、绕额度或扩大权限换成功率。每次接续先读本页，取首个未完成里程碑，记录基线、命令、证据和未验项。版本号为计划，不代表发布。

## 接续点

- [x] 0.8.0-rc.3（2026-12-25）：合入本地 rc.2 的 1.6.4 支持，保留 1.5.32。新增分级兼容和 `/agy-compat`。`test/compat-host.mjs` 仅在测试进程把当前构建当作未收录，实测签名、目录、额度及拒绝推理。`test/desktop.mjs --live-compat-two` **会真实外发、最多两次扣套餐，必须事先分别获得授权**；测试进程仅移除对 1.6.4 的内置识别，不改安装文件。实测 Helium High 两级通过，17792 + 15677 tokens。仅覆盖这一个真实构建，不代表未来版本通过。动态等级不写入发布清单。测试用 `AGY_TEST_SHA256` 仅影响签名测试，不是运行时授权。

- [x] 0.8.0-dev.1（2026-12-24，基线 2308973）：`patch.js` 仅离线构建候选，不注册命令或工具。`preparePatch(root,{question,files:[name]},signal)` 从可信目录冻结单文件快照，生成带编号、摘要的消息；`patchSchema` 约束回复。接入时须在发送前调用 `recheck()`，不可把摘要当授权。`candidate({id:1,baseline,edits:[{start:1,before:['old'],after:['new']}]})` 按原始行号验证 1–16 处有序、不重叠的整行替换，交付前重读基线，返回统一补丁与原文、结果、补丁摘要。只在内存构造，不写原文件。拒绝 BOM、混合换行、删除文件及模型指定路径。
- 验证：`node --test test/*.test.js` 与 Desktop Electron `--test --test-isolation=none` 均 87/87。六组独立临时副本通过 `git -c core.autocrlf=false apply` 检查、应用、结果字节及反向还原；本机默认开启自动转换时曾出现 LF 变 CRLF，后续验收必须对比落盘摘要。仅验证模拟输入，不代表已接通 CLI 或适用于有自定义过滤器的仓库。
- [x] 0.8.0-dev.2（2026-12-24，2308973 + 本地 dev.1）：`prepareBatch(root,{question,files,create:[]},signal)` 至少一个已有文件，新增仅允许宿主预先指定、父目录存在且目标不存在的路径。合计最多 8 个编号（已有在前）、16 处操作。请求、回复、已变更文件结果合计分别限 24000 字节。`batchSchema` 对应 `{baseline,changes:[{id,edits},{id,lines}]}`，未变更的编号可省略；新文件固定 UTF-8 LF。`recheck()` 与 `candidate()` 互斥，每个批次只能尝试交付一次。复核所有基线、目录身份与目标空缺，任一失败不交付部分补丁。仅乐观检测，不提供文件锁、恶意竞态防护或交付后保证；应用前仍须复核。
- 验证：`node --test test/*.test.js` 和 Desktop Electron `--test --test-isolation=none` 均 95/95，含 8 组 Git 临时副本往返。Desktop `test/research-host.mjs` 与 `test/research-runtime.mjs` 回归通过（既有快照流程、模拟进程），开发包预检 19 文件。未外发、未部署。
- [x] 0.8.0-dev.3（2026-12-24，2308973 + 本地 dev.1/2）：`/agy-patch` 仅手动、本地完全访问主会话，独立 5 分钟一次码。预览、确认与后台接纳绑定文件身份及内容；握手提交前、结果交付前复核。JSON 候选含说明限 12000 UTF-8 字节，超限不交付，不自动应用。
- 验证：`node --test test/*.test.js` 与 Desktop Electron `--test --test-isolation=none` 各 103/103；`test/research-runtime.mjs` 无参数实测真实 DSH 后台和模拟进程，含长补丁回传重算摘要、超限拒绝、取消与卸载，合计 30 个模拟进程清理通过。`research-host`、`provider-host`、`workspace-host` 回归通过。开发包预检 19 文件。未部署或实发。
- [x] 0.8.0-rc.1（2026-12-24，基线 2308973 + dev.1–3）：复核[官方条款](https://antigravity.google/terms/)。Desktop 下 `test/research-runtime.mjs` 默认离线（33 个模拟进程）；显式 `--live-patch-once` 会向 Google 实发虚构项目并消耗套餐，须单独授权。Helium High 一次成功，29.3 秒，CLI 报告 13569 tokens。父会话摘要、比较符修改、新增测试文件均与预期一致，Git 临时副本应用、26/27/28 断言、逆向还原和原件未改均通过。非复杂项目或其他模型保证。
- [x] 正式版前回归（rc.3 基线）：Node 与 Desktop 各 126/126（含本机签名）。多文件 Git 副本实测 8 目标/16 操作、拒绝第 17 操作、跨文件符号改名、中文新增、换行与末尾状态、未改目标和逆向还原。Neon Medium 提供虚构测试数据代码，宿主独立核验。`bash test/package-check.sh` 离线重打包并解包，24 文件，Desktop 入口、模拟客户端注册、27 项检查和 33 个模拟后台进程清理通过；非在线 GUI 或新模型能力验收。
- [ ] 0.9 前置：验证宿主固定测试配方的隔离能力，未过关不执行候选代码。动态读取仍未过关：本机 Windows ACL 两种受限进程均能读取根外公开标记，不开放 CLI 直接编辑副本。

- [x] 0.7.2：以 0.7.1（e7e0e16）为基线，单查预算改为 60 秒，按固定类别提示错误。工作区自动委派需独立授权；保持只读进程、逐轮限制和单次提交。Desktop rc.5 下以 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/workspace-host.mjs` 检验真实 DSH 后台回传及 Windows ACL，使用合成会话与离线 CLI 替身，不代表真实模型推理或在线 GUI 验收。

- [x] 0.7.1-dev.1：在 0.7.0（07ddd21）上拆分本会话内存控制与外部执行权限。只读、工作区内修改仅放行状态、统计和取消。
- [x] 0.7.1-dev.2：Desktop rc.5 正常宿主下 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/sandbox-host.mjs --cli-version`。内层 workspace-write、Windows ACL partial：合成进程管道往返、目录内写、同级目录写拒绝、取消退出通过；官方 CLI 返回 1.5.32。省略参数仅跑合成进程。受限外层无法再准备 ACL（Win32 5）。只在一次性目录验证，不能推出读取隔离或硬链接保护。
- [x] 0.7.1-dev.3：同一探针 `--queries` 校验真实版本、目录与额度；`--tools` 在隔离 Cordis 和合成会话中测试注册工具。两种受限策略都将固定查询收紧为 read-only。rc.5 实测普通文件拒写、模型列表和四项额度；不是在线 GUI 或推理验收。
- [x] 0.7.1-dev.4：`test/sandbox-host.mjs --tools` 增加真实目录和额度驱动的工作区 L2 预览；`--handshake` 复用 CLI 传输逻辑，但以只读合成子进程替代官方 CLI，测错模型零提交、单次回传与收件后取消，不代表官方推理成功。
- [x] 0.7.1（2026-12-24）：`test/sandbox-host.mjs --live-review-once` 仅单独授权后运行，会外发虚构代码并消耗套餐。隔离 Desktop rc.5、合成工作区会话、官方 agy 1.5.32 只读进程：Helium High 单次审查正确给出 `n >= 27`，21.65 秒，10417 tokens。仅开放工作区手动内联审查与方案；只读会话不允许推理。受限自动委派和宿主快照读取不开放。Windows ACL 是部分写限制，不保证读取隔离。未实测线上 GUI 或真实后台推理。

- 在独立工作树开发，避免影响已加载的插件。保留主线 MITNC 授权及 Claude Code 使用限制。
- [x] 0.6 基础：DSH 外部 provider、取消、单槽、配额、CLI 构建白名单、空目录与工具拒绝。历史实测不能外推新模式。
- [x] 0.7 dev.1：用户显式指定相对路径，本地预览摘要，确认时重读并比对，冻结发送内容；通过原 provider 后台研究，校验文件、行号和原文证据；预览不联网。仅限可信、无并发篡改的目录。
- 2026-12-21 证据：`node --test --test-reporter=dot test/*.test.js` 55/55（49 既有 + 6 新增）；`ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/research-host.mjs` 在 rc.4 独立命令注册表双文件预览、取消、废码拒绝、注销通过。模型、后台接纳和额度为模拟；未安装、未实发。下一步 dev.2 先测完整插件挂载和真实 DSH 回传链路，使用假 CLI。再单独申请实发授权。
- [x] 0.7 dev.2 离线：2026-12-21 在隔离 Desktop 挂载正式入口。`ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/research-runtime.mjs` 通过；真实 Cordis、命令、工具、SubagentRuntime，合成会话、内存进程。4 次后台回传（成功、引文不符、取消、卸载），前台取消、忙时拒绝、重载废码、15 次模拟进程收尾与临时目录清理通过。引文失败不再误报清理阶段。55/55 离线用例及 research-host、provider-host 回归通过。未部署。
- [x] 0.7 dev.2 真实验收：首次失败后增加脱敏诊断；复验发现单次 stdin 提交可能返回 `num_turns=2`，仅在研究模式带 schema 和结构化对象时兼容。修复后 Helium High 虚构双文件测试正确指出 `eligible(27)` 边界错误，两处引文、回传及清理通过。58 项离线用例和三组 Desktop 离线验证通过。仅覆盖内联快照，不代表自主读取或 OS 隔离。`--live-synthetic-once` 会外发并消耗套餐，须单独授权。
- [x] 0.7.0-rc.1（2026-12-22，本地）：未证实 OS 级只读隔离，采用内联清单选读。最多 24 个候选；首次确认只交问题、编号、相对路径和大小，官方 CLI 返回 0–8 个编号，拒绝越界、重复、额外字段与模型路径；再次确认才发选中正文。62/62 单测和 research-runtime、research-host、provider-host 通过（模拟推理，18 次模拟进程收尾）。未改动现用插件或主线。
- [x] 0.7.0（2026-12-22）：单独授权 `test/research-runtime.mjs --live-select-once`，Helium High 在虚构清单中仅选择 JS，排除 Markdown，未启动正文任务。真实选读和正文研究分开验证，两阶段串联使用模拟 CLI 验证。正式版只允许内联快照，不开放原目录。
- [ ] 后续独立验证：动态选读须先证明能拒绝外部标记、写入、命令、MCP、URL、嵌套、跨盘同路径及重解析点；否则保留内联方案。需要动态取证时评估只读 MCP；不以多轮模型代理代替官方运行时。

## 后续里程碑（每级独立授权，不自动解锁）

|目标|实现与交付|过关及回退|
|---|---|---|
|0.8 候选补丁|仅发送批准的内联快照和目标清单；CLI 返回编号编辑，宿主生成补丁，不自动写入|验证新增/修改、越界、删除、二进制、基线漂移和并发；禁止直接合入。worktree 不是安全边界|
|0.9 受控测试|优先由宿主按固定测试配方运行，限制环境、网络、时间、输出和子进程；分阶段显示进度|用恶意测试脚本、拒绝却退出 0、超时、残留进程、卸载竞态验证；未隔离则只返回补丁。ACP 仅在确需交互且权限验证后引入|
|1.0 授权执行|最小 MCP 能力桥：先只读，再批准一次指定仓库、分支、基准 SHA 与补丁摘要；凭据仅留宿主|先模拟，再经授权在测试仓验证冲突拒绝、取消、幂等与远端回读；不暴露通用 shell、全部 DSH 工具或强推。写入后回退须另行授权 revert|

## 固定验收口径

1. 原顾问和预览模式不扩大授权；不继承聊天、记忆或密钥。官方运行时不改造、不抽取 OAuth、不做推理代理。复查 [FAQ](https://antigravity.google/docs/faq/)、[无头协议](https://antigravity.google/docs/cli/headless/)、[权限](https://antigravity.google/docs/cli-permissions/)。
2. 低额、未知额度或版本、取消、权限变化、协议异常均停止，不自动重发或替换服务。禁用后撤销入口，终止任务、清理副本；已提交费用及历史无法撤回。回退到 0.6 链接前先停实验实例，禁止同名双挂。
3. 基准任务：双文件追踪、跨文件缺陷、虚构批量换证。比较主模型请求数/上下文、Google 报告 tokens、耗时、有效引用、人工返工与越界；同输入对照，缺读数记未知，模拟不报节省比例。确定性批量操作优先脚本。
4. 每轮收尾更新本页与项目记忆。安装、外发、发布和恢复已暂停的子代理独立征得同意。
