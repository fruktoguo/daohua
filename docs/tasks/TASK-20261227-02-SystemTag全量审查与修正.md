# TASK-20261227-02 System Tag 全量审查与修正

2026-12-27 23:41:07 提出，2026-12-28 04:29:41 已完成。审查基线 `b1ac47ea`，YuoCore `175120f8`。用户授权直接修正实现，保持全部玩法、数值、随机流、回放、协议与存档不变。使用方代码限于道化太初，保留 YuoCore 子模块工作区已有的规范文档。

## 审查结论

判据只有一句话。**同一时机、同一接收范围新增一项独立响应，原来的派发点应当保持不变。** 逐项表中每行都可点击查看接口和消费者。原有 84 项中，61 项修正接收者、调用次数、结算位置或回执，7 项共用强类型命令槽，1 项拆开混杂的能力，15 项保留原契约。多处由同一个共用入口修正，行数不代表独立缺陷数。

| 生产注册情况 | 基线 | 修正后 |
| --- | ---: | ---: |
| 业务 Tag | 84 | 93 |
| 独立业务 System | 109 | 129 |
| Tag 与 System 的订阅关系 | 109 | 132 |
| 其中使用混合组件的业务 System | 11 | 17 |
| 帧主骨架 | 13 | 13 |

所有原有 Tag 保留。新增的 9 个边界分别对应整场开战、整秒通道、周期记账前、独立属性实伤、扣血后、记伤后、合并失血、直接治疗和倒地清理。它们的接收者、次数或提交点不同。燃魂复用两个伤害时机，明灭释放复用三个技能分支，业务 System 按类型只计一次。两个版本分别创建 `EcsGameRuntime` 导出实际注册，核对 13 个帧 System 的类型与顺序不变，逐项表的 225 个源码链接和全部消费者顺序一致。

| 原来容易出错的地方 | 现在的约束 | 可复查的例子 |
| --- | --- | --- |
| 命中派发者维护已有能力名单，没装备旧能力就收不到事实 | 响应声明作用侧和资格，单位按组件组合匹配。新增能力不改发布者 | [新承伤能力在战中加入、移除与禁用](../../tests/Ecs.Tests/SystemTagContractTests.cs) |
| 单个单位的技能、状态或用品操作发给整场，个人资源操作借用了战斗宿主 | 行为找施放者，状态变更找目标，钱包找玩家，双方合并提交找遭遇 | [技能](../../tests/Ecs.Tests/CombatSkillRoutingTests.cs) · [状态写入](../../tests/Ecs.Tests/CombatBuffWriteTagTests.cs) |
| 将命中、盾伤、实扣气血、对侧受击和全场失血混为一个入口 | 保留每段取整、护盾、致死、同刻清层及随机流的原始先后 | [承伤结算](../../tests/Ecs.Tests/CombatDamageSettledTests.cs) · [事实与时序](../../tests/Ecs.Tests/SystemTagContractTests.cs) |
| 吟唱受袭按增益条数派发，命中队列重入可能重放一击 | 一次敌对行为对每个符合条件的目标通知一次。独立事实可嵌套，当前命中队列不能递归排空 | [吟唱与重入](../../tests/Ecs.Tests/SystemTagContractTests.cs) |
| 多个必需步骤共用完成标志，少一步也能返回成功 | 从所属 World 的注册序建立步骤表。队列和账本在写入前检查启用状态与组件资格，按真实实例逐步确认 | [队列与三账本](../../tests/Ecs.Tests/EcsActionQueueMutationTests.cs) · [周期](../../tests/Ecs.Tests/CombatBuffTickTagTests.cs) |
| 独立模拟、临时组队和常驻分片走不同入口或反复装配 | 复用同一套 Tag。只在本次推进期间借用临时实体，换场和异常时清理 | [会话](../../src/Ecs/ActionParticipationSessionTags.cs) · [挂接与释放](../../src/Ecs/Combat/TransientCombatBinding.cs) |
| 同步快照与异步推进交错时，工作线程可能都在等分片，分片又在等工作线程 | 唤醒只通知可用，真正运行时再领取所有权。当前持有者在本次邮箱消费中取回结果及原始异常 | [分片所有权](../../tests/Ecs.Tests/EcsShardOwnershipTests.cs) · [等待与唤醒](../../src/Ecs/ShardOwnerGate.cs) |

后续开发先看[新增业务的判断顺序](../decisions/production-system-tag-port.md#新增业务的判断顺序)。本次未变更配表、协议、数据库、存档结构或 YuoCore 指针。

## 验收

- 逐项对照接口、实际派发者、接收实体、System、组件、写入与回执。只计生产声明，独立核对帧骨架和测试探针。
- 在原入口增加另一项响应，验证没有旧效果时也能收到适用的事实。禁用必需的真实 System 仍能定位缺失，例外和嵌套不得遗留信箱。
- 对照同种子单人和组队的结算摘要、次数、分配与耗时。运行 ECS 专项、主仓全量门禁。网络容量另属独立指标，不由战斗基准推断。

## 验证与性能对照

**仓库全量。** WSL Ubuntu 24.04，.NET SDK 10.0.400，Node.js 22.22.2。执行 `scripts/verify.sh --full`，领域 763、ECS 589、服务端 718、私有扩展 15、前端与工具 787，合计 2,872 项通过，无失败和跳过。PostgreSQL 集成、数据校验、前端构建、私有模块类型检查及 Compose 配置均通过。未选择生产镜像构建。另开空库启用每连接 64 个自动预备语句、三次使用门槛，复跑 234 项 PostgreSQL 集成测试均通过，不重复计入总数。用相同 Release 文件启动本地 API 及前端，健康、就绪、静态首页、注册、重新登录与 WebSocket 首帧烟测通过。

**正式运行时的结果对照。** 使用临时验证程序在单个分片上调用同一套入口，切换 `b1ac47ea` 和当前版本的 Release 程序集。对照用的新程序集与全量测试的 `DaoHua.Ecs.dll`、`Domain.dll` 逐字节相同。

- [斗法夹具](../../tests/Ecs.Tests/DuelTagFixture.cs)的八个场景各取十个连续种子，逐份比较 `ResolveSelectedDuelAsync` 生成的完整剧本 JSON 摘要。每轮 80 份剧本，共 256,034 个事件。
- 48 名狩猎玩家和一名带定格特质、装备、技能与消耗品的副本玩家，分别推进至第 1、5、10、60、240、600 秒。294 个检查点逐一核对玩家、时标、八段 `SectionCodec.EncodeAggregateFull` 载荷、按键排序的钱包和完整的 `DrainSimulationResult`。八轮输出逐行一致，整个结果文件 SHA-256 为 `9cf7b87aaf81cf96e3d33c98561565e99f3a256f56ef7f4b43162b5513d9af6c`。
- [战斗基准](../../src/Bench/BenchSim.cs)另外逐组核对摘要，以及边界、求值、激活、单人和组队完成、自动使用、团队战斗推进、触发与技能触发等十项计数。混合场景均为 15,628 个边界、96 次单人完成、475 次组队完成。改用种子 `20261228` 追加 12 名单人和 2 支五人队推进 20 分钟，`tick` 和 `event` 各自与原版一致。

**额外的技能交叉对照。** 使用相同源码的临时测试程序直接调用 `StartAllied` 和 `ResolveSelectedDuelAsync`。每个 PvE 样本设 0.5、1、4.5、5、10、15.25 和 30 秒七个目标，终局后停止。每个返回点逐项核对包含事件的推进结果和两侧全部单位快照。斗法按完整剧本核对。

| 输入 | PvE | 有原版结果的检查点 | 斗法 | 新旧差异 |
| --- | ---: | ---: | ---: | --- |
| 常规灵力、六组特质和装备 | 360 场 | 2,506 | 162 场 | 逐项一致 |
| 高灵力、不同种子、含双方召唤 | 360 场 | 2,447 | 162 场 | 旧版可返回部分逐项一致。另有 19 场旧版中途抛错，新版继续返回 34 个检查点 |

两组使用 24 种武技、31 种术法和 5 种天劫技能，高灵力组在事件中实际观察到全部 60 种。斗法排除仅限怪物的 6 种，用 54 门神通轮换三个阵容和阵盘组合。上述 324 份与固定 80 份合计 404 份，包含 691,030 条斗法事件。额外组合只用于测试机制，不更改线上怪物配置。

[敌方召唤物到期回归](../../tests/Ecs.Tests/FabaoSummonTests.cs)覆盖潮甲蟹与影鸦。原版的 10 场唤潮甲、9 场唤影鸦在超过事件上限前反复命中同一个到期点。修复后，已阵亡者仍保留原下标，仍存活者在到期时刻出手前退场。事件上限未改。新增的 34 个返回点没有原版成功结果可供比对。

**本地耗时与分配量。** 固定 `DOTNET_TieredCompilation=0`，先后顺序为原、新、新、原、新、原、原、新。各取四次中位数。分片仅计六次 `RunOnceAsync` 的累计耗时和进程分配量，导出和序列化在计时外。预热组按原、新、新、原启动四个进程，每进程丢弃第一轮，再测四轮，每个版本取八次中位数。后三行采用基准内置预热及当前线程分配量，各行只作同场景前后比较。

| 场景 | 原版 ms | 新版 ms | 耗时下降 | 原版 MiB | 新版 MiB | 分配下降 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 单分片 49 人，六次推进 | 1,931.79 | 1,665.40 | 13.8% | 590.45 | 389.31 | 34.1% |
| 进程预热后，单分片 33 人 | 963.53 | 743.31 | 22.9% | 393.89 | 259.92 | 34.0% |
| 单人 32 人 | 1,015.48 | 687.96 | 32.3% | 357.16 | 224.46 | 37.2% |
| 8 支五人队 | 964.25 | 622.57 | 35.4% | 326.07 | 231.88 | 28.9% |
| 24 名单人和 5 支五人队 | 1,332.97 | 879.80 | 34.0% | 471.64 | 313.87 | 33.5% |

减少分配的主要改动包括复用会话和临时战斗实体、按状态修订复用聚合数组及唤醒摘要、条件未命中时避免整场快照导出，以及只在入战特质与当前特质完全相同时复用属性缓存。整轮加快仍伴随局部开销，32 人单人组的战斗准备从 31.84 ms 到 39.44 ms，8 支五人队的战斗事件阶段从 267.07 ms 到 303.54 ms。固定样本只说明这些场景下的结果，不能外推为生产吞吐量。

在两个版本的仓库根目录分别执行以下命令可复测混合场景。单人组换成 `--solo 32 --teams 0`，组队组换成 `--solo 0 --teams 8`。

```bash
dotnet build src/Bench/Bench.csproj -c Release
DOTNET_TieredCompilation=0 dotnet src/Bench/bin/Release/net10.0/DaoHua.Bench.dll sim \
  --solo 24 --teams 5 --minutes 10 --seed 20261112 --modes event \
  --report artifacts/bench/system-tag-mix.json
```

## 分片并发和容量验证

在同一个分片里创建 500 名玩家，每人依次执行五次推进，穿插同步导出、读取脏标记和领取结果。三轮均完成 2,500 次推进，分别用时 1,007、1,015、1,051 ms。该测试只覆盖分片所有权，不包含登录、网络或数据库。

### 真实登录与冷补算

使用 `bash scripts/capacity-target.sh --link-regression`。每轮独立 PostgreSQL 18 及 5,000 个账号，主服连接池为 32，压测客户端为 16。先后运行 100 和 500 人各 60 秒的认证收发，再用两个计算节点完成 2,000 人各一小时的冷补算。全程沿用仓库原阈值。下表的 P99 是客户端等待 `HelloAck` 的时间，首快照一列为实际收到的人数。未收齐首快照的轮次中，P99 只反映收到回执的样本。

| 运行环境与阶段 | 100 人首快照 | 100 人 P99 | 500 人首快照 | 500 人 P99 | 500 人命令回执 / 发送 | 冷补算 | 结果 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| WSL，原版 b1ac47ea | 43/100 | 2.81 秒 | 171/500 | 7.10 秒 | 1,238 / 1,352 | 27.98 秒 | 未通过 |
| WSL，分片等待修正的隔离副本 | 100/100 | 2.51 秒 | 392/500 | 14.89 秒 | 12,263 / 12,263 | 32.26 秒 | 未通过 |
| Windows，宿主优化前 | 100/100 | 1.89 秒 | 500/500 | 9.01 秒 | 14,442 / 14,442 | 22.21 秒 | 未通过 |
| WSL · 启用自动预备与角色装载额度 | 100/100 | 1.90 秒 | 500/500 | 6.09 秒 | 14,322 / 14,322 | 16.50 秒 | 未通过 |
| WSL · 诊断副本，装载并发 6 | 100/100 | 1.50 秒 | 495/500 | 6.30 秒 | 13,125 / 13,125 | 18.92 秒 | 未通过 |
| WSL · 诊断副本，装载并发 12，登录读写 16，编码复用 | 100/100 | 1.40 秒 | 500/500 | 4.20 秒 | 13,802 / 13,802 | 17.58 秒 | 通过 |
| WSL，交付版本 | 100/100 | 1.40 秒 | 500/500 | 4.40 秒 | 13,750 / 13,750 | 17.29 秒 | 通过 |
| Windows，交付版本 | 100/100 | 1.09 秒 | 500/500 | 3.20 秒 | 14,615 / 14,615 | 14.84 秒 | 通过 |

交付版两轮都收齐全部首快照、心跳回包和命令回执。WSL 主服峰值 695.75 MiB，500 人命令延迟 P99 为 3.45 秒。Windows 主服峰值 622.94 MiB，500 人命令延迟 P99 为 1.89 秒。两轮均满足握手 P99 不超过 5 秒、主服峰值不超过 768 MiB、冷补算不超过 30 秒等约束。网络波次随调度和运行环境变化，不按命令总数推算吞吐提升。

本次排查保留了分片等待与邮箱修复，在 API 端限制同时装载的角色数、按连接池规模控制登录观测的并发量，并复用高频查询的预备语句。没有调整准入判定、事务、回放、WebSocket 字段、数据库结构或测试阈值。[登录成本与取舍](../decisions/ws-login-capacity.md#本机对照)记录了分段计时和被排除的方案，包括诊断副本中较低并发下首快照稍慢和数据库占用增加的情况。以上结果只覆盖本机链路，固定 2c4g/40g 仍须独立验收。

运维面板计数在 45 秒内未返回预期的节点数，基线也有相同提示。两轮交付版的主服日志均记录了两个独立计算节点接入，进程资源样本齐全，补算没有失败任务。现有记录可以核对总完成数，无法据此确定每个节点各处理了多少份。

### 出站帧的独立测量

用相同的附近玩家列表生成社交帧，每组先与 `WireEnvelope.Json` 加 `Encode` 的结果逐字节核对。关闭分层编译，按原、新、新、原的顺序各启动一次进程，每个进程预热一轮后测四轮。1 人和 20 人每轮编码 1,280 次，100 人和 500 人每轮 320 次。表中为每个版本八轮的中位数。

| 附近人数 | 帧字节 | 原分配 B/次 | 新分配 B/次 | 分配下降 |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 283 | 1,328 | 760 | 42.8% |
| 20 | 4,651 | 19,568 | 5,128 | 73.8% |
| 100 | 23,182 | 93,441 | 23,656 | 74.7% |
| 500 | 116,782 | 408,294 | 117,266 | 71.3% |

500 人组每轮耗时从 263.26 ms 到 266.97 ms，约增加 1.4%。复用临时空间主要节省分配。每线程最多保留 256 KiB 的一份缓冲，队列仍独占完整帧。

## 过程

- 2026-12-27 23:45:09 已核对 84 个业务接口、109 个具体业务 System 与 13 个帧 System。保存基线 Release 产物并运行 24 人单人、5 组五人队、10 分钟的真实战斗，得到 15,628 个边界、96 次单人完成、475 次组队完成。发现命中与周期名单、实际接收对象、统计与队列缺少逐步确认等问题。
- 2026-12-27 23:52:28 既有 ECS 529 项通过。队列与三账本加入必需步骤确认，播种、开场、出手完成复用按 World 装配的有序确认。开场和已挂接的人数变化派发到实际单位。
- 2026-12-28 00:01:37 命中和承伤改由各自 System 声明装配条件与响应侧。天雷、血煞、镇岳分开挂摘，有效敌方受击与承伤不依赖已有装备名单。补充 8 项队列、统计故障测试。
- 2026-12-28 00:07:24 单位周期、持续用品、耐用品、回放及独立入场统一通过真实 Tag。首轮小样本新旧结算摘要与次数一致，但每轮分配从 471.64 MiB 升到 479.98 MiB，继续检查隔离宿主生命周期。
- 2026-12-28 00:10:20 独立组队模拟改为整次推进复用同一个会话实体，与正式分片共用四个组队 Tag。537 项 ECS 回归通过。两轮交替初测同场景每轮 420.84 MiB，仍须复验单人、多轮与异常回收。
- 2026-12-28 00:28:40 已核对单人对照与嵌套派发。拆开燃魂和蓄意，把技能、复活、出手、倒地、下轮决策及周期效果发到单位，补充 4 项由独立组件观察事实的测试。541 项 ECS 测试通过。继续复查快照和实时用品的接收者与结算路径。
- 2026-12-28 00:40:29 544 项 ECS 测试通过，用品、附伤、全场失血已改用明确的作用域。另以正式分片分别跑基线和候选各两次，32 份斗法剧本与 29 名玩家的 174 个分段存档检查点、钱包和模拟结果全部一致。发现正式分片分配仍高出约 0.35%，继续拆除 PvE 复查和结算不需要的临时上下文。
- 2026-12-28 00:52:00 第一轮全量验证通过，含 551 项 ECS 回归。继续比对真实分片，查明未激活的消耗品求值也重复导出整场快照。
- 2026-12-28 01:12:42 扣血、记伤、全场失血、对侧受击和同刻清层的接收者与回执已核对，临时遭遇换场及异常回收已有回归。ECS 561 项通过。生产声明为 90 种业务 Tag、122 个独立业务 System、123 条订阅和原有 13 个帧主骨架。
- 2026-12-28 01:19:53 动态能力按 World 和作用侧刷新。测试程序集新增独立承伤能力，验证获得、移除与禁用，不更改生产派发点。
- 2026-12-28 01:27:43 治疗、倒地清理、吟唱受袭、人数变化复查完成。处理零个和多个增益对应同一受袭事实，以及无特质时的遭遇根通知。
- 2026-12-28 01:31:53 明灭释放复用三个技能 Tag，装备与未装备分开验证。572 项 ECS 回归通过。生产声明为 92 种业务 Tag、126 个独立业务 System、129 条订阅，帧主骨架仍为原 13 个。
- 2026-12-28 01:33:22 扩大为 80 份斗法剧本、294 个正式分片检查点。八次报告完全相同，但此轮正式分片耗时中位数上升约 5.7%，预热后也有同向波动。保留全部派发，检查订阅重复解析和角色面板重复导出。
- 2026-12-28 01:38:21 消耗品在单个推进窗口内按条件列表复用唤醒订阅。33 人预热样本各八次，原版与当前分配量中位数分别为 393.88、316.80 MiB。继续检查特质定格下可安全复用的面板。
- 2026-12-28 01:52:08 供婴与星陨按原先后共用到期前阶段。全场开战先结算双方阵容，再逐人开场。全量门禁通过，ECS 579 项。开始用最终 Release 产物对照基线。
- 2026-12-28 01:57:21 在敌方受击响应里再次排空同一队列，修复前实际收到两次通知。禁止递归排空后，同一击只收到一次，异常退出后下一击可继续。独立承伤事实嵌套、命中队列和装配契约合计 46 项专项通过。
- 2026-12-28 01:58:56 对照两个版本的 World 实际注册、消费者顺序与逐项表，核对 225 个接口及实现链接。
- 2026-12-28 02:00:27 再次执行 `scripts/verify.sh --full` 全量通过。ECS 580 项，连同领域、服务端、私有扩展、前端共 2,859 项。
- 2026-12-28 02:03:13 八轮原版与新版的回放、存档和账本输出一致，单人、组队、混合、预热复验及第二种子对照通过。
- 2026-12-28 02:03:16 开始在本机回环地址以独立临时数据库执行容量链路回归。
- 2026-12-28 02:09:41 第一轮容量链路的 5,000 账号存储、2,000 一小时欠债回写完成，但 100 和 500 人网络阶段未过。保留默认设置对照原版。
- 2026-12-28 02:10:12 增加技能组合对照，第一批 360 场 PvE、162 场斗法逐行一致。提高技能资源上限后，基线在敌方施放唤潮甲的场景达到事件数上限。排查发现 PvE 敌侧临时召唤物的到期点参与调度却未被移除。
- 2026-12-28 02:12:52 复查独立战斗入口，发现独立 Start 使用领域构造器直接播种，需补上原有入场 Tag 和顺序验证。
- 2026-12-28 02:17:02 同环境原版也出现连接池等待，两个网络阶段只完成 43/100 和 171/500 份首快照。仅凭两轮样本无法排除回归。
- 2026-12-28 02:18:35 三项回归在修复前分别检出两个独立入口通知为空、敌方召唤物到期未移除。修复后相关 74 项通过。
- 2026-12-28 02:19:56 提高灵力的对照中，基线有 19 场停止推进。第一版同时移除了已经阵亡的敌方影鸦，三个时点快照出现差异。收窄至到期且仍存活的敌侧召唤物，保留阵亡者下标至原有替换点。
- 2026-12-28 02:21:52 收窄清理后复验 75 项专项通过。高灵力组实测触发全部 60 种技能，两个资源档位合计 4,953 个旧版成功返回点全部一致，旧版异常的 19 场也都能继续推进。
- 2026-12-28 02:27:17 本地服务器采样定位到混合等待。同步创建、导出、脏标记操作占用工作线程等待分片，异步推进又需要工作线程恢复并交还分片。另有本地邮箱消息早已被消费，调用方仍持有分片等待线程池转交结果。
- 2026-12-28 02:34:29 仅统一等待 Task 的实验，首帧恢复至 100/100 和 400/500，后者未达标。未采纳。
- 2026-12-28 02:39:37 单改邮箱或单改通知均在并发测试中复现长停顿。两处合并的隔离副本连续三轮完成 500 人各五次真实 ECS 推进，均约一秒。继续在原容量条件下复验。
- 2026-12-28 02:45:23 通知和邮箱合并的隔离副本中，100 人通过，500 人首帧 392 份，对应的 12,263 个命令均已确认，冷补算完成但耗时 32.26 秒。保留原门槛继续复验。
- 2026-12-28 02:46:21 155 项分片所有权、战斗和适配入口专项通过。覆盖取消排队写者、同片读者与另一个写者、同一 Fiber 重入、邮箱跨批及原始异常。
- 2026-12-28 02:50:16 本轮代码在 WSL 完整执行 2,866 项，通过 PostgreSQL 集成和 Compose。再次从测试程序集导出生产注册，逐行吻合。
- 2026-12-28 02:55:44 本轮版本完成八轮回放与八段存档对照、两档技能交叉对照和三轮 500 人混合并发。原版成功的 4,953 个 PvE 检查点和 404 份斗法剧本全部相同。
- 2026-12-28 03:02:05 Windows 独立库复测完成 100/100 和 500/500 份首帧及全部业务回执，2,000 份补算用时 22.21 秒。500 人 HelloAck P99 为 9.01 秒，超过 5 秒，启动隔离副本分段计时。
- 2026-12-28 03:02:27 临时进程逐个执行帧内读快照、同步回调内读快照和同步回调内等待推进，三者均在进入回调后等不到自己的分片。补上重入检查，验证失败不会影响后续正常访问。
- 2026-12-28 03:03:16 从独立目录编译注册、回放、预热、两档技能和分片混合并发六个临时程序。重建的注册、回放与技能摘要逐字节相同。
- 2026-12-28 03:08:21 在带分段计时的隔离副本上，500 人 HelloAck P99 为 8.997 秒，其中登录观测段单独计时的 P99 为 8.505 秒。保持协议、连接池和验证顺序，对照装载并发。
- 2026-12-28 03:10:46 分片与战斗专项 156 项通过。原先卡住的三条调用均明确失败，外层结束后都能推进下一帧。释放运行时前也会检查是否正在当前分片回调中。
- 2026-12-28 03:15:57 单独限制 8 个同时装载，500 人 HelloAck P99 从 8,997 ms 降至 5,403 ms，仍未达标。服务端从收到 Hello 到首快照入队的 P99 从 9,488 ms 升到 12,306 ms，排除此单项方案。
- 2026-12-28 03:19:59 移除队列末步依赖的 `PlayerCombatComponent` 后，原先会报错却留下已写入的行动。新测试在空队列断言处失败。队列和统计共用的预检增加实际组件匹配检查。
- 2026-12-28 03:22:08 保持原装载并发，在隔离副本上启用每个连接最多 64 个自动预备语句，第三次使用开始复用。500 人收齐快照，HelloAck P99 为 6.50 秒，服务器端首快照入队 P99 为 6.81 秒。冷补算 12.69 秒，数据库采样峰值从 454.5 MiB 升到 510.2 MiB。
- 2026-12-28 03:23:04 队列末步组件缺席场景通过，恢复组件后同一请求只写入一次。连同分片和战斗专项共 157 项通过。
- 2026-12-28 03:28:15 隔离副本把自动预备语句调到 128 个，第二次使用开始复用。500 人 HelloAck P99 为 6,292 ms，数据库采样峰值 535.0 MiB。进一步增大缓存未解决握手等待。
- 2026-12-28 03:32:14 用浏览器检查可搜索的逐项表，核对原名称反查、9 项新增筛选、复用同一 System 的三个技能入口、源码行号和窄屏布局。
- 2026-12-28 03:34:15 隔离副本采用 API 自动预备 64 项与 12 份并发装载，原容量门禁通过。500 人握手 P99 4.30 秒，服务器首快照入队 P99 8.31 秒。核对小并发额外等待与数据库内存，准备正式代码的回归验证。
- 2026-12-28 03:37:56 加入组件预检和同步回调检查后，重跑 49 人单分片、战斗基准、技能和三轮 500 人分片对照，所有可比结果保持一致。30 项服务端定向测试随后通过。
- 2026-12-28 03:39:35 完整门禁中的既有独立邮箱建战用例失败。检查当前 Fiber 时漏掉“此刻分片是否已被领取”的前提，误拒绝了独立排空邮箱时的合法同步建战。按实际持有情况修正，保留原用例。
- 2026-12-28 03:43:14 按实际所有者判断重入后，`scripts/verify.sh --full` 通过 2,870 项。逐项核对测试记录中独立建战、回调自等待、队列组件缺席、接入等待取消和 SQL 显式配置均通过。
- 2026-12-28 03:44:08 另起独立 PostgreSQL 库，在测试数据源上明确启用与 API 相同的自动预备参数。234 项集成测试全部通过。
- 2026-12-28 03:45:14 本地烟测首轮从挂载盘启动时回环探测返回 502。改为直连回环，核对相同的 Release 文件后在临时目录启动，健康、就绪、静态首页、注册、WebSocket 首帧均通过。
- 2026-12-28 03:48:48 正式测试和基准程序集逐字节相同。八轮存档与剧本、两档技能差分、五组性能和三轮并发均复验完成。三种回调自行等待均能立即报告错误，并正常推进后续帧。
- 2026-12-28 03:55:02 本机 WSL 的首次完整复测收到 500/500 份首快照和 14,322/14,322 条业务回执，2,000 份补算 16.50 秒。HelloAck P99 6.09 秒、主服内存峰值 772.87 MiB 超标，继续隔离复验。
- 2026-12-28 04:01:43 单独把同时装载人数从 12 降到 6，500 份首快照只收齐 495 份，P99 仍为 6.30 秒。排除进一步压低装载并发。
- 2026-12-28 04:02:03 500 人附近列表的同一份帧编码对照中，输出均为 116,782 字节。复用临时写缓冲后，单次分配从约 408 KB 降至 117 KB。保持 36 字节头和独立的出站数组，补异常与嵌套编码测试。
- 2026-12-28 04:08:03 在 WSL 的 32 连接隔离库保留 12 个角色装载位置，登录观测可并行执行 16 份数据库工作，配合复用帧编码空间。容量通过，500 人握手 P99 为 4.20 秒，服务器峰值 685.93 MiB。正式实现保留小连接池份额，等待全量和两平台的完整复验。
- 2026-12-28 04:15:17 交付代码完成全仓 2,872 项测试。独立复跑 234 项数据库集成测试，使用同版程序完成真实注册、登录和首帧烟测。核对 4 种社交帧的字节与分配量，500 人组单帧少分配 291,028 字节，计时略有增加。
- 2026-12-28 04:15:50 基于原版代码独立加入属性缓存与召唤物修正，两个测试类各通过 8 项。随后在本地隔离库使用同一个临时账号注册并重新登录，两次均收到预期的 WebSocket 首帧。
- 2026-12-28 04:21:53 WSL 交付版链路门禁通过，500 份首快照、13,750 份回执，握手 P99 为 4.40 秒，2,000 个冷挂机任务 17.29 秒完成。
- 2026-12-28 04:28:23 Windows 交付版链路门禁通过，500 份首快照、14,615 份回执，握手 P99 为 3.20 秒，冷补算 14.84 秒。两轮均保留原有运维计数告警，分别用主服接入日志及两个节点各 120 份资源采样复查。
- 2026-12-28 04:29:41 已核对并分别提交入战属性缓存 `13e3660f`、召唤物到期 `d67aacf4`、信封编码 `5fdc2833`、ECS 主体 `cfdc79df`。宿主的并发装载与数据库调度同本次归档提交。内核指针保持原值。

## 逐项审查

以基线提交 `b1ac47ea` 的源文件声明和当前生产程序集交叉核对。表中按业务分组，同一行的消费者按组内执行顺序列出。每个标签链接到接口定义，每个系统链接到具体实现。原始 84 项在前，新边界单列。

“保留”表示原有契约成立，内部仍可复用本次修改的结算规则。“收敛”表示复用强类型工作槽。“修正”和“拆分”说明实际更改。一个 System 参与多个 Tag 时逐行列出，计算类型总量时去重。

### 玩家行动与资源

| 序号 | Tag 与接收者 | 生产 System | 结论与核对依据 |
| ---: | --- | --- | --- |
| 1 | [`IPlayerActionQueueMutation`](../../src/Ecs/PlayerActionQueueDispatch.cs)<br>玩家 | [`PlayerActionQueuePrepareSystem`](../../src/Ecs/PlayerActionQueueDispatch.cs)<br>[`PlayerActionQueueRecoverySystem`](../../src/Ecs/PlayerActionQueueDispatch.cs)<br>[`PlayerActionQueueReportArchiveSystem`](../../src/Ecs/PlayerActionQueueDispatch.cs)<br>[`PlayerActionQueueApplySystem`](../../src/Ecs/PlayerActionQueueDispatch.cs)<br>[`PlayerActionQueueCombatReleaseSystem`](../../src/Ecs/PlayerActionQueueDispatch.cs) | **修正**　校验、恢复、归档、队列写入、释放战斗五步各自确认。写入前检查启用状态及每一步的组件资格。未找到目标也必须得到空操作结论。 |
| 2 | [`IPlayerDuelForfeit`](../../src/Ecs/PlayerActionQueueDispatch.cs)<br>玩家 | [`PlayerDuelForfeitSystem`](../../src/Ecs/PlayerActionQueueDispatch.cs) | **修正**　按调用同步返回是否弃战，禁止同槽重入。无对局与没有执行裁决必须可区分。 |
| 3 | [`IExpirePlayerBuffs`](../../src/Ecs/PlayerBuffExpiryDispatch.cs)<br>玩家 | [`PlayerBuffExpirySystem`](../../src/Ecs/Systems/PlayerBuffExpirySystem.cs) | **保留**　资源边界及离线封顶共享到期命令。以 Completed 区分无变化与漏执行，退出恢复外层。 |
| 4 | [`IRecordPlayerStats`](../../src/Ecs/PlayerStatsDispatch.cs)<br>玩家 | [`ActionStatsSystem`](../../src/Ecs/Systems/PlayerStatsSystems.cs)<br>[`OfflineStatsSystem`](../../src/Ecs/Systems/PlayerStatsSystems.cs)<br>[`DailyStatsSystem`](../../src/Ecs/Systems/PlayerStatsSystems.cs) | **修正**　行动、离线、每日账本依次处理同一个增量。没有账本时允许不写，三步仍各自确认。 |
| 5 | [`IAdmitQueuedAction`](../../src/Ecs/Systems/ActionAdmissionSystem.cs)<br>玩家 | [`ActionAdmissionSystem`](../../src/Ecs/Systems/ActionAdmissionSystem.cs) | **保留**　队首准入有独立拒绝语义，先准入再选择计时、旅行或战斗路径。不能用空结果代表拒绝。 |
| 6 | [`IPrepareTimedAction`](../../src/Ecs/Systems/ActionPhaseSystems.cs)<br>玩家 | [`TimedActionPreparationSystem`](../../src/Ecs/Systems/ActionPhaseSystems.cs) | **收敛**　准备或恢复一轮，返回持续用品倍率。复用强类型命令槽，时间裁剪仍归窗口。 |
| 7 | [`IAdvanceTimedAction`](../../src/Ecs/Systems/ActionPhaseSystems.cs)<br>玩家 | [`TimedActionProgressSystem`](../../src/Ecs/Systems/ActionPhaseSystems.cs) | **收敛**　按本段时长推进进度和余秒。产生整秒才触发持续收益，不能按帧发奖。 |
| 8 | [`IApplyTimedActionYield`](../../src/Ecs/Systems/ActionPhaseSystems.cs)<br>玩家 | [`TimedActionContinuousYieldSystem`](../../src/Ecs/Systems/ActionPhaseSystems.cs) | **收敛**　只按已消费整秒发放持续收益，复用当前倍率和行动实例，避免与完成奖励混淆。 |
| 9 | [`ICompleteTimedActionRound`](../../src/Ecs/Systems/ActionPhaseSystems.cs)<br>玩家 | [`TimedActionRoundCompletionSystem`](../../src/Ecs/Systems/ActionPhaseSystems.cs) | **收敛**　每个到期轮次只结算一次。材料、收益、统计和重复次数共享本窗口批次。 |
| 10 | [`IPrepareTravelAction`](../../src/Ecs/Systems/ActionPhaseSystems.cs)<br>玩家 | [`TravelActionPreparationSystem`](../../src/Ecs/Systems/ActionPhaseSystems.cs) | **收敛**　路径校验、在途恢复与规划有明确成功结果。和计时轮的工作状态不同。 |
| 11 | [`IAdvanceTravelAction`](../../src/Ecs/Systems/ActionPhaseSystems.cs)<br>玩家 | [`TravelActionProgressSystem`](../../src/Ecs/Systems/ActionPhaseSystems.cs) | **收敛**　先写路段、预算与游标。实际抵达才发到达命令，在途不会触发完成。 |
| 12 | [`IArriveTravelAction`](../../src/Ecs/Systems/ActionPhaseSystems.cs)<br>玩家 | [`TravelActionArrivalSystem`](../../src/Ecs/Systems/ActionPhaseSystems.cs) | **收敛**　按移动完成时标提交终点、经验、计次和到达事件。不用资源窗口末时标替代。 |

### 共享会话与个人结算

| 序号 | Tag 与接收者 | 生产 System | 结论与核对依据 |
| ---: | --- | --- | --- |
| 13 | [`IPrepareParticipationBattle`](../../src/Ecs/ActionParticipationSessionTags.cs)<br>会话 | [`ParticipationPreparationSystem`](../../src/Ecs/ActionParticipationSessionTags.cs) | **修正**　独立推进和正式分片共用会话入口。搜寻、复活、体力及装配按队统一裁决，返回剩余秒数。 |
| 14 | [`IEvaluateParticipationConsumables`](../../src/Ecs/ActionParticipationSessionTags.cs)<br>会话 | [`ParticipationConsumableSystem`](../../src/Ecs/ActionParticipationSessionTags.cs) | **修正**　统一在边界复核成员槽，按轮返回激活数。首轮借用事实增量，后续级联复查。 |
| 15 | [`ISettleParticipationBattle`](../../src/Ecs/ActionParticipationSessionTags.cs)<br>会话 | [`ParticipationSettlementSystem`](../../src/Ecs/ActionParticipationSessionTags.cs) | **修正**　共享战斗只推进一次，按成员序分配及投影。整个调用复用同一批战斗实体，换场释放。 |
| 16 | [`IFinishParticipationSession`](../../src/Ecs/ActionParticipationSessionTags.cs)<br>会话 | [`ParticipationFinishSystem`](../../src/Ecs/ActionParticipationSessionTags.cs) | **修正**　自然结束、主动结束和零时长失效共用最终裁决。不允许同槽重入或跳过完成回执。 |
| 17 | [`IApplyCombatSustainedItems`](../../src/Ecs/Systems/CombatSustainedItemSystems.cs)<br>玩家或独立结算实体 | [`CombatSustainedItemSystem`](../../src/Ecs/Systems/CombatSustainedItemSystems.cs) | **修正**　在入场和窗口收尾处理扣时、补能、战内双向对账。缺少常驻请求时也经同一 Tag。 |
| 18 | [`IReconcilePlayerDurableBuffs`](../../src/Ecs/Systems/CombatSustainedItemSystems.cs)<br>玩家或独立结算实体 | [`PlayerDurableBuffReconcileSystem`](../../src/Ecs/Systems/CombatSustainedItemSystems.cs) | **修正**　在战斗面板取值前对账耐用品。用独立工作槽携带玩家、钱包和本次差量。 |
| 19 | [`IConsumeDuelPlaybackItem`](../../src/Ecs/Systems/DuelPlaybackSystems.cs)<br>玩家或独立结算实体 | [`DuelPlaybackItemConsumptionSystem`](../../src/Ecs/Systems/DuelPlaybackSystems.cs) | **修正**　本人启用帧一次扣件，返回实际使用结果。镜像和伤害帧不会再次扣费。 |
| 20 | [`IFinishDuelPlayback`](../../src/Ecs/Systems/DuelPlaybackSystems.cs)<br>玩家或独立结算实体 | [`DuelPlaybackEndSystem`](../../src/Ecs/Systems/DuelPlaybackSystems.cs) | **修正**　回放到期提交胜负和暂存物品，清理回放。独立入口不能绕过收尾命令。 |

### 入场、时钟与终局

| 序号 | Tag 与接收者 | 生产 System | 结论与核对依据 |
| ---: | --- | --- | --- |
| 21 | [`ICombatInitializeRosterTraits`](../../src/Ecs/Combat/CombatInitialTraitDispatch.cs)<br>入场所有者 | [`CombatInitialTraitsSystem`](../../src/Ecs/Combat/CombatInitialTraitDispatch.cs) | **修正**　新战局先播种再挂接。独立的 Start 和 StartAllied 原先直接调用领域初始化，现与正式入口共用 Tag。恢复已有战局不能重新发放初始状态。 |
| 22 | [`ICombatSeedUnitTraits`](../../src/Ecs/Combat/CombatInitialTraitDispatch.cs)<br>入场所有者逐人 | [`CombatGrantFirstSightSystem`](../../src/Ecs/Combat/CombatInitialTraitDispatch.cs)<br>[`CombatGrantHasteSystem`](../../src/Ecs/Combat/CombatInitialTraitDispatch.cs)<br>[`CombatGrantUnseenSystem`](../../src/Ecs/Combat/CombatInitialTraitDispatch.cs) | **修正**　此时单位可能尚未绑定，按阵容顺序借用单位上下文。三项初始授予按实际注册序分别确认。 |
| 23 | [`ICombatPveBattleStartPhase`](../../src/Ecs/Combat/CombatPhaseDispatch.cs)<br>遭遇 | [`CombatPveBattleStartSystem`](../../src/Ecs/Systems/CombatPvePhaseSystems.cs) | **修正**　仅新 PvE 战局在挂接完成后进入全场开战阶段，先阵容后个人。恢复与复活不会重做开场。 |
| 24 | [`ICombatUnitOpening`](../../src/Ecs/Combat/CombatMomentTags.cs)<br>存活单位 | [`CombatXueqihuadunOpeningSystem`](../../src/Ecs/Combat/CombatMomentTags.cs)<br>[`CombatQingmingOpeningSystem`](../../src/Ecs/Combat/CombatMomentTags.cs) | **修正**　不再把每名单位的反应全部发给遭遇根。先血气化盾，再青冥剑意，两个步骤不能互相代签。 |
| 25 | [`ICombatPveInitialActionPhase`](../../src/Ecs/Combat/CombatPhaseDispatch.cs)<br>遭遇 | [`CombatPveInitialActionSystem`](../../src/Ecs/Systems/CombatPvePhaseSystems.cs) | **修正**　独立开战和正式分片在开场之后统一决策一次。复活只补齐未定动作，不重发开场或预扣。 |
| 26 | [`ICombatBoundaryWakePhase`](../../src/Ecs/Combat/CombatBoundaryWakeSystems.cs)<br>遭遇 | [`CombatBoundaryWakeSystem`](../../src/Ecs/Combat/CombatBoundaryWakeSystems.cs) | **修正**　边界落地后折叠双方事实并唤醒所属窗口。同步借用数组，嵌套采样不得覆盖外层或丢失下一批。 |
| 27 | [`ICombatAllyRespawnPhase`](../../src/Ecs/Combat/CombatPhaseDispatch.cs)<br>复活成员 | [`CombatAllyRespawnSystem`](../../src/Ecs/Systems/CombatPhaseSystems.cs) | **修正**　倒计时到期逐人恢复，按原成员索引登记复活。全场后续动作仍由同一规则补齐。 |
| 28 | [`ICombatAllyActPhase`](../../src/Ecs/Combat/CombatPhaseDispatch.cs)<br>友方出手者 | [`CombatAllyActSystem`](../../src/Ecs/Systems/CombatPhaseSystems.cs) | **修正**　精确投递给当前友方单位，保留成员侧位、选敌和每击立即排空触发器。 |
| 29 | [`ICombatEnemyActPhase`](../../src/Ecs/Combat/CombatPhaseDispatch.cs)<br>敌方出手者 | [`CombatEnemyActSystem`](../../src/Ecs/Systems/CombatPhaseSystems.cs) | **修正**　精确投递给当前敌人，沿用威胁选敌与原随机通道，不按系统批量扫全场。 |
| 30 | [`ICombatPveNextActionPhase`](../../src/Ecs/Combat/CombatPhaseDispatch.cs)<br>刚出手的单位 | [`CombatPveNextActionSystem`](../../src/Ecs/Systems/CombatPvePhaseSystems.cs) | **修正**　在命中反应与事实折叠后决策下一动作。死亡打断和技能预扣保持原顺序。 |
| 31 | [`ICombatAllyDownedPhase`](../../src/Ecs/Combat/CombatPhaseDispatch.cs)<br>倒地成员 | [`CombatAllyDownedSystem`](../../src/Ecs/Systems/CombatPhaseSystems.cs) | **修正**　单人倒地登记、复活期限和团灭时的吟唱打断仍在原落点，作用对象改为具体成员。 |
| 32 | [`ICombatOutcomePhase`](../../src/Ecs/Combat/CombatPhaseDispatch.cs)<br>遭遇 | [`CombatOutcomeSystem`](../../src/Ecs/Systems/CombatPhaseSystems.cs) | **保留**　自然终局和符箓清场属于同一胜负裁决的不同原因。该命令必须掌握双方状态。 |
| 33 | [`ICombatWaveEndShields`](../../src/Ecs/Combat/CombatMomentTags.cs)<br>遭遇 | [`CombatWaveEndShieldsSystem`](../../src/Ecs/Combat/CombatMomentTags.cs) | **修正**　终局仅清算一次，保留跨阵营范围。完成确认与临时事件列表逐层恢复。 |
| 34 | [`ICombatPveConsumablePhase`](../../src/Ecs/Combat/CombatPhaseDispatch.cs)<br>玩家 | [`CombatPveConsumableSystem`](../../src/Ecs/Systems/CombatPvePhaseSystems.cs) | **修正**　复查和扣款归拥有钱包的行动组件，窗口起点、边界和终点不再为此新建整份战斗上下文。 |
| 35 | [`ICombatPveSettlementPhase`](../../src/Ecs/Combat/CombatPhaseDispatch.cs)<br>玩家 | [`CombatPveSettlementSystem`](../../src/Ecs/Systems/CombatPvePhaseSystems.cs) | **修正**　玩家提交窗口或终局，返回剩余秒数。与组队共用规则的部分保持相同，不重复推进战斗。 |

### 周期与阵法

| 序号 | Tag 与接收者 | 生产 System | 结论与核对依据 |
| ---: | --- | --- | --- |
| 36 | [`ICombatBuffTickPhase`](../../src/Ecs/Combat/CombatPhaseDispatch.cs)<br>遭遇 | [`CombatBuffTickSystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs) | **修正**　按一秒、五秒、供婴及到期边界编排，保持双方顺序、同刻通知和冻结跳过。出手前两侧都处理仍存活的临时召唤物到期。 |
| 37 | [`ICombatBuffThreatTickPhase`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>当前单位 | [`CombatBuffThreatTickSystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs) | **修正**　非零威胁通道按实际单位结算，仍先于治疗，倒地时的威胁规则不变。 |
| 38 | [`ICombatBuffHealTickPhase`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>当前单位 | [`CombatBuffHealTickSystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs) | **修正**　整秒回血和避火罩转甘露的差额共用命令，不重复补整次甘露。 |
| 39 | [`ICombatBuffRecoveryPhase`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>当前单位 | [`CombatBuffRecoverySystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs) | **修正**　自然回复使用五秒网格，保留倒地气血锁、灵力恢复和效果通道累加顺序。 |
| 40 | [`ICombatFormationUpkeepPhase`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>存活单位 | [`CombatTianleiUpkeepSystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>[`CombatXueshaUpkeepSystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs) | **修正**　天雷、血煞分别声明资格和消耗来源，按序扣蓝和扣血，同一单位的费用合入一条周期动作。 |
| 41 | [`ICombatAfterRecoveryPhase`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>当前单位 | [`CombatXueqihuadunTickSystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs) | **修正**　周期记账后再血气化盾，保留与存活变化通知的先后顺序。 |
| 42 | [`ICombatUnitSecondEndPhase`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>存活单位 | [`CombatBurnTickSystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>[`CombatYangjianshuTickSystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs) | **修正**　燃烧后养剑。没有这两项能力的单位也能收到整秒末尾时机，不让旧消费者名单截断派发。 |
| 43 | [`ICombatBuffDecayPhase`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>有状态的单位 | [`CombatBuffDecaySystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs) | **修正**　双方逐人周期完成后再减层，按原顺序跳过冻结单位。 |
| 44 | [`ICombatAfterDecayPhase`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>遭遇 | [`CombatShengjizhanfangTickSystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>[`CombatFormationWaveSystem`](../../src/Ecs/Systems/CombatPeriodicStageSystems.cs)<br>[`CombatTribulationTickSystem`](../../src/Ecs/Systems/CombatPeriodicStageSystems.cs) | **修正**　生机绽放、周期阵法波和天劫依次提交。每步独立回执，每个波次保持原先的冻结和提交时机。 |
| 45 | [`ICombatBeforeExpiryPhase`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>遭遇 | [`CombatSupplyBoundarySystem`](../../src/Ecs/Systems/CombatPeriodicStageSystems.cs)<br>[`CombatXingyunTickSystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs) | **修正**　独立供婴时钟和星陨在状态到期前依次响应。供婴按阶段游标复核，与整秒重合不重复扣款。 |
| 46 | [`ICombatBuffExpiryPhase`](../../src/Ecs/Systems/CombatBuffTickSystems.cs)<br>遭遇 | [`CombatBuffExpirySystem`](../../src/Ecs/Systems/CombatBuffTickSystems.cs) | **保留**　最后一次有效跳动完成后，统一清理两侧过期状态。到期和自然减层有不同时间语义。 |
| 47 | [`ICombatExecuteFormations`](../../src/Ecs/Systems/CombatPeriodicFormationSystems.cs)<br>布阵者 | [`CombatTianleiDirectedSystem`](../../src/Ecs/Systems/CombatPeriodicFormationSystems.cs)<br>[`CombatXueshaDirectedSystem`](../../src/Ecs/Systems/CombatPeriodicFormationSystems.cs)<br>[`CombatGengjinTickSystem`](../../src/Ecs/Systems/CombatPeriodicFormationSystems.cs)<br>[`CombatFentianTickSystem`](../../src/Ecs/Systems/CombatPeriodicFormationSystems.cs)<br>[`CombatZhenyueShieldTickSystem`](../../src/Ecs/Systems/CombatPeriodicFormationSystems.cs) | **修正**　各阵声明适用条件，额外引动与自然五秒共享执行。仅实际参战者决定是否创建对称波，保留逐人选敌。 |
| 48 | [`ICombatTriggerActiveFormations`](../../src/Ecs/Systems/CombatPeriodicFormationSystems.cs)<br>布阵者 | [`CombatTriggerActiveFormationsSystem`](../../src/Ecs/Systems/CombatPeriodicFormationSystems.cs) | **修正**　额外引动是可单独请求的操作，携带指定目标。不会推进自然时钟或冒充受击，复用执行阵法的多响应阶段。 |

### 技能与用品

| 序号 | Tag 与接收者 | 生产 System | 结论与核对依据 |
| ---: | --- | --- | --- |
| 49 | [`ICombatSkillStart`](../../src/Ecs/Systems/CombatSkillSystems.cs)<br>起手者 | [`CombatSkillStartSystem`](../../src/Ecs/Systems/CombatSkillSystems.cs) | **修正**　技能起手的决策和资源预扣归实际施放者。吟唱尚未完成，不能当作技能伤害。 |
| 50 | [`ICombatSkillThreat`](../../src/Ecs/Systems/CombatSkillSystems.cs)<br>施放者 | [`CombatSkillThreatSystem`](../../src/Ecs/Systems/CombatSkillSystems.cs) | **修正**　先结算威胁增幅和固定威胁。同一个施放工作区保留目标、技能及随机侧位。 |
| 51 | [`ICombatSkillHeal`](../../src/Ecs/Systems/CombatSkillSystems.cs)<br>施放者 | [`CombatSkillHealSystem`](../../src/Ecs/Systems/CombatSkillSystems.cs)<br>[`CombatMingmieReleaseSystem`](../../src/Ecs/Systems/CombatSkillSystems.cs) | **修正**　处理治疗分支，区分额定量和实际入账。多目标仍按原规则应用。晚于主效果的明灭释放与另外两分支共享。 |
| 52 | [`ICombatSkillSupport`](../../src/Ecs/Systems/CombatSkillSystems.cs)<br>施放者 | [`CombatSkillSupportSystem`](../../src/Ecs/Systems/CombatSkillSystems.cs)<br>[`CombatMingmieReleaseSystem`](../../src/Ecs/Systems/CombatSkillSystems.cs) | **修正**　同一机制按参数授盾和支援，实际状态写入再选择受益单位，额外明灭在辅助技能的战报关闭前选首名活敌。 |
| 53 | [`ICombatSkillStrike`](../../src/Ecs/Systems/CombatSkillSystems.cs)<br>施放者 | [`CombatSkillStrikeSystem`](../../src/Ecs/Systems/CombatSkillSystems.cs)<br>[`CombatMingmieReleaseSystem`](../../src/Ecs/Systems/CombatSkillSystems.cs) | **修正**　直接打击和技能附加效果沿用原目标和连击次序。命中事实在各自落点派发。明灭只读当前技能产生的记录，引导首跳至多释放一次。 |
| 54 | [`ICombatLandTalisman`](../../src/Ecs/Combat/CombatItemTags.cs)<br>受击者 | [`CombatLandTalismanSystem`](../../src/Ecs/Combat/CombatItemTags.cs) | **修正**　每个有效符箓目标独立落伤。快照路径也发送命令，结果区分总伤和实扣。 |
| 55 | [`ICombatRestoreMedicine`](../../src/Ecs/Combat/CombatItemTags.cs)<br>服药者或独立结算实体 | [`CombatRestoreMedicineSystem`](../../src/Ecs/Combat/CombatItemTags.cs) | **修正**　实际回血、回蓝作为本次命令结果。战外使用资源池，已挂接战斗按服药单位匹配。 |
| 56 | [`ICombatPayTalisman`](../../src/Ecs/Combat/CombatItemTags.cs)<br>施符者或独立结算实体 | [`CombatPayTalismanSystem`](../../src/Ecs/Combat/CombatItemTags.cs) | **修正**　施符前支付代价并返回本次实扣，工作钱包与战斗面板的写入次序不变。 |
| 57 | [`ICombatGrantItemShield`](../../src/Ecs/Combat/CombatItemTags.cs)<br>受益单位 | [`CombatGrantItemShieldSystem`](../../src/Ecs/Combat/CombatItemTags.cs) | **修正**　独立授盾操作由受益单位接收，扣件与冷却仍由使用流程负责。 |

### 命中、承伤与出手后反应

| 序号 | Tag 与接收者 | 生产 System | 结论与核对依据 |
| ---: | --- | --- | --- |
| 58 | [`IOnHitTrigger`](../../src/Ecs/Combat/CombatTriggerDispatch.cs)<br>出手者后受击者（友伤仅出手者） | [`RanhunOnHitSystem`](../../src/Ecs/Combat/OnHitTriggerSystems.cs)<br>[`XuyiOnHitSystem`](../../src/Ecs/Combat/OnHitTriggerSystems.cs)<br>[`EquipmentReactionSystem`](../../src/Ecs/Combat/OnHitTriggerSystems.cs)<br>[`OnHitLeechSystem`](../../src/Ecs/Combat/OnHitTriggerSystems.cs)<br>[`ManaLeechSystem`](../../src/Ecs/Combat/OnHitTriggerSystems.cs)<br>[`ThornsSystem`](../../src/Ecs/Combat/OnHitTriggerSystems.cs)<br>[`ThreatOnTakenSystem`](../../src/Ecs/Combat/OnHitTriggerSystems.cs)<br>[`CombatEnemyHitDispatchSystem`](../../src/Ecs/Combat/OnHitTriggerSystems.cs)<br>[`CombatZhenyueCounterstrikeSystem`](../../src/Ecs/Combat/OnHitTriggerSystems.cs) | **拆分**　原 TraitReactionSystem 同时判断燃魂与蓄意，现各自挂摘，先燃魂后蓄意。命中信箱直接参与组件匹配，按作用侧确认，保留原随机流。拒绝递归排空同一队列，防止当前一击再次结算。 |
| 59 | [`ICombatEnemyHit`](../../src/Ecs/Combat/CombatTriggerDispatch.cs)<br>目标敌侧的存活成员 | [`CombatTianleiCounterstrikeSystem`](../../src/Ecs/Combat/OnHitTriggerSystems.cs)<br>[`CombatXueshaCounterstrikeSystem`](../../src/Ecs/Combat/OnHitTriggerSystems.cs) | **修正**　没有旧阵法也会收到有效敌方受击。天雷、血煞各自装配，按原阵容序处理，受击者死亡后停止后续掷点。 |
| 60 | [`ICombatDamageSettled`](../../src/Ecs/Combat/CombatDamageReactions.cs)<br>存活受击者 | [`CombatXuyiDamageTakenSystem`](../../src/Ecs/Combat/CombatDamageReactions.cs)<br>[`JianjueDamageTakenSystem`](../../src/Ecs/Combat/CombatDamageReactions.cs)<br>[`CombatQingtianDamageTakenSystem`](../../src/Ecs/Combat/CombatDamageReactions.cs) | **修正**　事实不再以装备为发布条件。蓄意逐击折算，坚决含全盾，擎天按对侧受击计次。波末依次分批发布对侧受击、损失及外来受击，保留清除前的资格和提交顺序。 |
| 61 | [`ICombatDodged`](../../src/Ecs/Combat/CombatPostActionTags.cs)<br>闪避者 | [`CombatShanshenbuDodgedSystem`](../../src/Ecs/Combat/CombatPostActionTags.cs) | **保留**　敌对攻击成功闪避且命中队列排空后处理。冷却立即生效，波内增益按原提交点写入。 |
| 62 | [`ICombatActionCompleted`](../../src/Ecs/Combat/CombatPostActionTags.cs)<br>出手者 | [`CombatCantianJueyiCompletedSystem`](../../src/Ecs/Combat/CombatPostActionTags.cs)<br>[`CombatXuanshuCompletedSystem`](../../src/Ecs/Combat/CombatPostActionTags.cs) | **修正**　参天决意和玄枢衍法各自确认。出手完成和每击命中的次数不同，引导末跳资格由响应判断。 |
| 63 | [`ICombatAliveCountsChanged`](../../src/Ecs/Combat/CombatReactionSystems.cs)<br>遭遇 | [`CombatAliveCountsChangedSystem`](../../src/Ecs/Combat/CombatReactionSystems.cs) | **修正**　战中存活变化在根上通知，不以已有特质决定发布。无监听者时无需计数，对称波暂缓后合并为一次。 |
| 64 | [`ICombatUnitAliveCountsChanged`](../../src/Ecs/Combat/CombatReactionSystems.cs)<br>监听单位或播种所有者 | [`CombatAliveTraitRefreshSystem`](../../src/Ecs/Combat/CombatReactionSystems.cs) | **修正**　有实体时在实际监听者上执行。保留入场定格的检查器和双方人数，不按特质 ID 逐个派发。 |
| 65 | [`ICombatChannelingAttacked`](../../src/Ecs/Combat/CombatReactionSystems.cs)<br>被攻击的吟唱者 | [`CombatChannelingAttackedSystem`](../../src/Ecs/Combat/CombatReactionSystems.cs) | **修正**　每次敌对行为对一个吟唱目标只发一次，未命中仍可触发。原来无增益漏发、多增益多发。快照和实时响应共用同一配表序。 |

### Buff 写入

| 序号 | Tag 与接收者 | 生产 System | 结论与核对依据 |
| ---: | --- | --- | --- |
| 66 | [`ICombatGrantAbilityBuff`](../../src/Ecs/Combat/CombatBuffTags.cs)<br>授予目标 | [`CombatGrantAbilityBuffSystem`](../../src/Ecs/Combat/CombatBuffTags.cs) | **修正**　技能或符箓授予，保留上限、保高、跨单位条件唤醒和同刻预览。波末探针同时验证实际接收者。 |
| 67 | [`ICombatSetBuff`](../../src/Ecs/Combat/CombatBuffTags.cs)<br>目标或入场所有者 | [`CombatSetBuffSystem`](../../src/Ecs/Combat/CombatBuffTags.cs) | **修正**　整项覆盖或新增。与保留旧到期时间的刷新和直接追加语义不同。 |
| 68 | [`ICombatAppendBuff`](../../src/Ecs/Combat/CombatBuffTags.cs)<br>目标或入场所有者 | [`CombatAppendBuffSystem`](../../src/Ecs/Combat/CombatBuffTags.cs) | **修正**　逐实例追加，允许携带来源独立的状态。入场未装配时沿用入场所有者。 |
| 69 | [`ICombatRefreshBuff`](../../src/Ecs/Combat/CombatBuffTags.cs)<br>目标或入场所有者 | [`CombatRefreshBuffSystem`](../../src/Ecs/Combat/CombatBuffTags.cs) | **修正**　保高合并到期时间，不把刷新误作叠层。 |
| 70 | [`ICombatImportCarriedBuffs`](../../src/Ecs/Combat/CombatBuffTags.cs)<br>目标或入场所有者 | [`CombatImportCarriedBuffsSystem`](../../src/Ecs/Combat/CombatBuffTags.cs) | **修正**　跨波携带状态按本次时钟导入，无携带时跳过。恢复既有战局不重复播种。 |
| 71 | [`ICombatRemoveBuff`](../../src/Ecs/Combat/CombatBuffTags.cs)<br>目标或入场所有者 | [`CombatRemoveBuffSystem`](../../src/Ecs/Combat/CombatBuffTags.cs) | **修正**　按 ID 移除全部匹配。波内先预览，提交时在新增之前处理。 |
| 72 | [`ICombatConsumeBuffStack`](../../src/Ecs/Combat/CombatBuffTags.cs)<br>目标单位 | [`CombatConsumeBuffStackSystem`](../../src/Ecs/Combat/CombatBuffTags.cs) | **修正**　仅扣一层，归零移除。与移除同属波末第一遍，不能合并成清空。 |
| 73 | [`ICombatStackBuff`](../../src/Ecs/Combat/CombatBuffTags.cs)<br>目标单位 | [`CombatStackBuffSystem`](../../src/Ecs/Combat/CombatBuffTags.cs) | **修正**　波末第二遍按实际存量叠加。永久叠层携带记录器及时刻，满层不重复记战报，嵌套前清空结果。 |

### 斗法计划与提交

| 序号 | Tag 与接收者 | 生产 System | 结论与核对依据 |
| ---: | --- | --- | --- |
| 74 | [`IDuelEnter`](../../src/Ecs/Systems/DuelTagSystems.cs)<br>斗法根 | [`DuelEnterSystem`](../../src/Ecs/Systems/DuelTagSystems.cs) | **保留**　双方入场先注入仍有效的用品和阵盘，不能提前计费或重复激活。 |
| 75 | [`IDuelStartTraits`](../../src/Ecs/Systems/DuelTagSystems.cs)<br>斗法根 | [`DuelStartTraitsSystem`](../../src/Ecs/Systems/DuelTagSystems.cs) | **修正**　双方完成第零秒准备后与 PvE 共用全场开战阶段，先于首次决策，双方互偷使用同一次人数快照。 |
| 76 | [`IDuelResolveAction`](../../src/Ecs/Systems/DuelTagSystems.cs)<br>斗法单位 | [`DuelResolveActionSystem`](../../src/Ecs/Systems/DuelTagSystems.cs) | **保留**　逐个到点者读原阵容及同刻吟唱快照。单人即时、多人写共用波，原顺序与随机侧位不变。 |
| 77 | [`IDuelCommitActionWave`](../../src/Ecs/Systems/DuelTagSystems.cs)<br>斗法根 | [`DuelCommitActionWaveSystem`](../../src/Ecs/Systems/DuelTagSystems.cs) | **保留**　全部到点者求值后一次提交，刷新人数并打断死亡单位。不得逐人提前裁决。 |
| 78 | [`IDuelNextDecision`](../../src/Ecs/Systems/DuelTagSystems.cs)<br>斗法根 | [`DuelNextDecisionSystem`](../../src/Ecs/Systems/DuelTagSystems.cs) | **保留**　单人或多人的待决集合归整场。多人先统一决策后预扣，不能改成逐人边算边扣。 |
| 79 | [`IDuelPlanSustained`](../../src/Ecs/Systems/DuelTagSystems.cs)<br>斗法根 | [`DuelPlanSustainedSystem`](../../src/Ecs/Systems/DuelTagSystems.cs) | **保留**　按同一份双侧状态规划持续槽，不提前让另一方看到提交结果。 |
| 80 | [`IDuelCommitSustained`](../../src/Ecs/Systems/DuelTagSystems.cs)<br>斗法根 | [`DuelCommitSustainedSystem`](../../src/Ecs/Systems/DuelTagSystems.cs) | **保留**　有计划才提交扣件、阵盘与状态注入。计划与提交各有明确回执。 |
| 81 | [`IDuelExpireSustained`](../../src/Ecs/Systems/DuelTagSystems.cs)<br>斗法根 | [`DuelExpireSustainedSystem`](../../src/Ecs/Systems/DuelTagSystems.cs) | **保留**　按独立到期点清理持续槽，不把消耗品时钟与战内状态到期混为一谈。 |
| 82 | [`IDuelPlanInstant`](../../src/Ecs/Systems/DuelTagSystems.cs)<br>斗法根 | [`DuelPlanInstantSystem`](../../src/Ecs/Systems/DuelTagSystems.cs) | **保留**　同一轮双方先规划即时符箓与丹药，冻结目标和打击条件。 |
| 83 | [`IDuelCommitInstant`](../../src/Ecs/Systems/DuelTagSystems.cs)<br>斗法根 | [`DuelCommitInstantSystem`](../../src/Ecs/Systems/DuelTagSystems.cs) | **保留**　两侧同类用品分别统一提交，额外引动仍在同类提交后。底层扣款、承伤与授盾按真实单位派发。 |
| 84 | [`IDuelCheckOpeningOutcome`](../../src/Ecs/Systems/DuelTagSystems.cs)<br>斗法根 | [`DuelCheckOpeningOutcomeSystem`](../../src/Ecs/Systems/DuelTagSystems.cs) | **保留**　首个用品级联后复核是否已终局，避免清场后多走一轮出手。 |

### 新增时机与范围

| 序号 | Tag 与接收者 | 生产 System | 结论与核对依据 |
| ---: | --- | --- | --- |
| 85 | [`ICombatUnitSecondChannelsPhase`](../../src/Ecs/Systems/CombatPeriodicStageSystems.cs)<br>有战内状态的单位 | [`CombatSecondChannelsSystem`](../../src/Ecs/Systems/CombatPeriodicStageSystems.cs)<br>[`CombatEnvironmentTickSystem`](../../src/Ecs/Systems/CombatPeriodicStageSystems.cs) | **新增**　威胁和回血读取同一份状态，随后结算环境衰减。三者均早于五秒回复。不能移到整秒末尾。 |
| 86 | [`ICombatBeforePeriodicRecordPhase`](../../src/Ecs/Systems/CombatPeriodicStageSystems.cs)<br>当前单位 | [`CombatSupplyTickSystem`](../../src/Ecs/Systems/CombatPeriodicStageSystems.cs)<br>[`CombatFabaoTickSystem`](../../src/Ecs/Systems/CombatPeriodicStageSystems.cs) | **新增**　自然回复和阵盘维持之后先供婴再处理法宝。转甘露的差额必须在本次周期回放合并之前落账。 |
| 87 | [`ICombatExtraElementalDamage`](../../src/Ecs/Combat/CombatDamageReactions.cs)<br>附伤来源 | [`RanhunOnHitSystem`](../../src/Ecs/Combat/OnHitTriggerSystems.cs) | **新增**　独立属性打击不制造直接命中。14 个生产落点共用来源事实，燃魂复用同一组件和同一个响应。 |
| 88 | [`ICombatHealthLossBatch`](../../src/Ecs/Combat/CombatHealthLossBatch.cs)<br>遭遇 | [`CombatXuejiChargeSystem`](../../src/Ecs/Combat/CombatHealthLossBatch.cs) | **新增**　提交逐笔取整的全场失血。包括死亡和自损，不含盾量及禁止再传播的爆发。同刻双方先共同锁定计划再落账。 |
| 89 | [`ICombatHitpointsDeducted`](../../src/Ecs/Combat/CombatDamageStages.cs)<br>受损者后来源 | [`CombatZhenhaiDamageSystem`](../../src/Ecs/Combat/CombatDamageStages.cs)<br>[`CombatMingmieDamageSystem`](../../src/Ecs/Combat/CombatDamageStages.cs) | **新增**　实际扣血后、记伤前按关联单位通知。镇海与明灭分别按装备挂摘。来源与目标相同时只发一次，致死仍发布，同刻不在预览时生效。 |
| 90 | [`ICombatDamageRecorded`](../../src/Ecs/Combat/CombatDamageStages.cs)<br>受损者后遭遇 | [`CombatWaterDamageSystem`](../../src/Ecs/Combat/CombatDamageStages.cs)<br>[`CombatBannerHealSystem`](../../src/Ecs/Combat/CombatDamageStages.cs) | **新增**　非自损实伤记账后，水系状态只在受损单位处理，幡的治疗由遭遇按阵容顺序规划，两个接收范围独立确认。 |
| 91 | [`ICombatDirectHealing`](../../src/Ecs/Combat/CombatLifeReactions.cs)<br>施疗者 | [`CombatShengjiHealingSystem`](../../src/Ecs/Combat/CombatLifeReactions.cs) | **新增**　技能、药品及收盾共用直接治疗事实，包含满血溢出。生机绽放逐笔取整，快照复用同一响应。同刻只提交给最终存活者。 |
| 92 | [`ICombatClearDownedBuffs`](../../src/Ecs/Combat/CombatLifeReactions.cs)<br>倒地单位 | [`CombatClearDownedGuardSystem`](../../src/Ecs/Combat/CombatLifeReactions.cs)<br>[`CombatClearDownedHealingSystem`](../../src/Ecs/Combat/CombatLifeReactions.cs) | **新增**　原有七处倒地清层合为同一单位命令，先清擎天与怒层，再清生机。无对应能力仍清残留，波末正常收盾不触发倒地清理。 |
| 93 | [`ICombatRosterOpening`](../../src/Ecs/Combat/CombatMomentTags.cs)<br>遭遇 | [`CombatQieyingOpeningSystem`](../../src/Ecs/Combat/CombatMomentTags.cs)<br>[`CombatRosterUnitsOpeningSystem`](../../src/Ecs/Combat/CombatMomentTags.cs) | **新增**　双方完成装配且还未逐人开场，全场只执行一次。窃影先按两侧阵容结算净变化，再按原顺序通知各存活成员。 |
