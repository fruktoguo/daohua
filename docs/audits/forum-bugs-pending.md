# 论坛待裁定反馈列表

## FB-PEND-023 自动跑图异常（`e81d905a-3536-498c-8bfd-49d1c9ada013`）

- **发帖玩家**：叶天帝（`89442d37-1bdb-476e-a7a5-a7ffc0962ae8`，playerSeq=515，境界 Lv.37 筑基后期）
- **反馈时间**：2026-12-24T15:27:05Z（更新 15:44:42Z）
- **反馈原文**：查看地图剑冢沉潭的历练并将寒铁采集挂队列，当轮到寒铁采集时，自动赶路不会切换到已经设置好的跑图配装，而是以当前配装进行跑图。现版本奇物拥有增幅移动速度的效果，请尽快修复。调整建议：启程前往此地功能中除原本的立即启程外，新增延时启程，让玩家自己手动挂跑图配装的赶路队列（注：当前赶路队列仅可挂 1 个，若采纳该建议，需将赶路队列上限解除）。
- **正式服存档取证**：`autoTravelEnabled = true`，`loopEnabled = false`，`queuePaused = false`，当前位于 `node.sword-abyss`（剑冢沉潭），队首为 `combat.sweep-wumeng-marsh`（`anchorNodeId = node.sword-abyss`），当前 `loadout.presets = []`。
- **本地关联源码**：
  - `src/Ecs/Systems/ActionAdmissionSystem.cs:591-613`（`TryEnqueueAutoTravel` 构造 `new ActionIntent(travelId, 1, anchor)`，未传 `LoadoutPreset`，固定为 `null`）
  - `src/Server/EcsPlayerRuntimeAdapter.cs:2665-2667`（手动 `world.travel` 携带 `PlayerLoadoutPresets.Find(aggregate.Loadout, travelPreset)`）
  - `frontend/src/components/WorldMapPanel.tsx:583`（`useActionLoadout('travel', hidden)` 仅存前端本地记忆，服务端 `PlayerSettingsStateDocument` 无默认自动跑图配装字段）
- **待裁定分歧点**：
  1. **持久化 Schema 变更**：若让自动赶路（含离线补算）支持自动切换跑图配装，需在 `PlayerSettingsStateDocument` 新增默认跑图配装字段并推进 `PostgresSchema.Version` / `SectionCodec.CurrentSchemaVersion` 及编写增量迁移脚本。
  2. **跨行动配装残留风险**：自动赶路切到跑图配装后，若下一行动选择「当前配装」或未绑定配装，抵达后会继续以跑图配装进行战斗或采集，需裁定是否引入“抵达后自动还原/仅在赶路期内临时生效”机制。
  3. **队列上限与延时启程取舍**：玩家同时建议为「启程前往此地」新增延时启程并解除 `world.travel` 队列上限（当前限制 1 个），涉及队列并发语义与防滥用限制，需产品裁定。
