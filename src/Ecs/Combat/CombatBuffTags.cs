using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>技能授予 Buff 的 ECS 写入 Tag。</summary>
internal interface ICombatGrantAbilityBuff : ISystemTag;

/// <summary>覆写或新增指定 Buff 的 ECS 写入 Tag。</summary>
internal interface ICombatSetBuff : ISystemTag;

/// <summary>直接追加一条 Buff 实例的 ECS 写入 Tag（用于战前外部携带等场景）。</summary>
internal interface ICombatAppendBuff : ISystemTag;

/// <summary>刷新 Buff 并按「保高不降」合并到期时刻的 ECS 写入 Tag。</summary>
internal interface ICombatRefreshBuff : ISystemTag;

/// <summary>导入玩家跨波次随身 Buff 的 ECS 写入 Tag。</summary>
internal interface ICombatImportCarriedBuffs : ISystemTag;

/// <summary>按 BuffId 移除全部匹配 Buff 的 ECS 写入 Tag。</summary>
internal interface ICombatRemoveBuff : ISystemTag;

/// <summary>按 BuffId 扣减 1 层（归零则移除）的 ECS 写入 Tag。</summary>
internal interface ICombatConsumeBuffStack : ISystemTag;

/// <summary>提交燃烧（燃魂）叠层与来源归属的 ECS 写入 Tag。</summary>
internal interface ICombatCommitBurnBuff : ISystemTag;

/// <summary>提交「移形」叠层与 5 秒保高刷新的 ECS 写入 Tag。</summary>
internal interface ICombatCommitYixingBuff : ISystemTag;

/// <summary>主动术法完成后为玄枢衍法持有者叠加「天枢」层数的 ECS 写入 Tag。</summary>
internal interface ICombatStackXuanshu : ISystemTag;

/// <summary>战斗 Buff 写入操作种类，用于在同步派发与对称同刻波次延迟队列之间无闭包传递意图。</summary>
internal enum CombatBuffWriteKind : byte
{
    /// <summary>技能/符箓授予 Buff（支持叠层上限、maxKeep 与跨单位唤醒）。</summary>
    AbilityGrant,
    /// <summary>直接设置 Buff。</summary>
    Set,
    /// <summary>直接追加 Buff。</summary>
    Append,
    /// <summary>刷新 Buff 并保高合并到期时刻。</summary>
    Refresh,
    /// <summary>导入跨波次随身 Buff。</summary>
    ImportCarry,
    /// <summary>按 ID 清除 Buff。</summary>
    Remove,
    /// <summary>按 ID 消耗 1 层 Buff。</summary>
    ConsumeStack,
    /// <summary>叠加并刷新燃烧（燃魂）Buff。</summary>
    Burn,
    /// <summary>叠加并刷新移形 Buff。</summary>
    Yixing,
    /// <summary>叠加玄枢衍法「天枢」Buff。</summary>
    Xuanshu
}

/// <summary>
/// 战斗 Buff 写入指令值对象：在同步 ECS Tag 派发与对称同刻波次延迟队列中传递写入载荷，不持有任何闭包分配。
/// 在对称波次中，波内预览与波末实际写入分属不同时点，通过本结构保证参数一致。
/// </summary>
internal readonly record struct CombatBuffWrite(CombatBuffWriteKind Kind, CombatantState Target,
    string? BuffId = null, CombatBuffState? Buff = null, CombatantState? Source = null,
    double Number = 0, double At = 0, bool KeepMax = false, PlayerCombatBuffState? Carry = null,
    object? RecorderActionHandle = null, string? RecordedBuffId = null);

/// <summary>
/// 遭遇宿主或入场实体的 Buff 写入同步信箱组件：承载单次 Buff Tag 派发的指令、写入结果层数与消费回执。
/// </summary>
internal sealed class CombatBuffInboxComponent : YuoComponent
{
    /// <summary>当前待消费的 Buff 写入指令。</summary>
    internal CombatBuffWrite Write;

    /// <summary>本次 Buff 写入后的有效层数（供战报记录使用）。</summary>
    internal double AppliedStacks;

    /// <summary>对应 Buff 消费系统的完成回执位。</summary>
    internal bool Consumed;

    /// <summary>标记当前 Buff 写入已被对应系统消费，并记录结果层数。</summary>
    internal void Complete(double stacks = 0)
    {
        AppliedStacks = stacks;
        Consumed = true;
    }
}

/// <summary>
/// 战斗 Buff 写入的统一 ECS Tag 派发门面。
/// 对称同刻波次期间只写入预览并排队至波末统一提交；非波次及波末提交全部经真实 <see cref="YuoWorld.RunSystem{T}(YuoEntity)"/> 消费。
/// </summary>
internal static class CombatBuffTags
{
    /// <summary>授予技能或符箓产生的 Buff；对称波次中返回预览层数（有动作录制器时延后至波末统一落账）。</summary>
    internal static double GrantAbility(CombatEncounterState? encounter, CombatantState source, CombatantState target,
        CombatBuffState buff, double cap, bool keepMax, string? recordedBuffId = null)
    {
        var recorder = encounter?.ActionRecorder as DuelActionRecorder;
        var write = new CombatBuffWrite(CombatBuffWriteKind.AbilityGrant, target, Buff: buff, Source: source,
            Number: cap, KeepMax: keepMax,
            RecorderActionHandle: recorder?.CaptureActiveAction(),
            RecordedBuffId: recordedBuffId ?? buff.BuffId);
        if (encounter?.ActiveWave is SimultaneousCombatWave wave)
        {
            var preview = wave.PreviewGrantBuffStacks(target, buff.BuffId, buff.Stacks, cap, keepMax);
            wave.QueueBuffWrite(in write);
            return recorder is not null ? 0 : preview;
        }
        return Commit(encounter, in write);
    }

    /// <summary>同步设置目标单位上的 Buff 状态。</summary>
    internal static void Set(CombatEncounterState encounter, CombatantState target, CombatBuffState buff, YuoEntity? entryOwner = null)
        => Commit(encounter, new(CombatBuffWriteKind.Set, target, Buff: buff), entryOwner);

    /// <summary>在入场宿主实体上向目标单位追加一条 Buff 实例。</summary>
    internal static void Append(CombatEncounterState encounter, CombatantState target, CombatBuffState buff, YuoEntity entryOwner)
        => Commit(encounter, new(CombatBuffWriteKind.Append, target, Buff: buff), entryOwner);

    /// <summary>刷新目标单位上的指定 Buff，到期时刻按「保高不降」原则合并。</summary>
    internal static void Refresh(CombatEncounterState encounter, CombatantState target, CombatBuffState buff, YuoEntity? entryOwner = null)
        => Commit(encounter, new(CombatBuffWriteKind.Refresh, target, Buff: buff), entryOwner);

    /// <summary>导入跨波次随身携带 Buff；无随身 Buff 时直接跳过。</summary>
    internal static void ImportCarry(CombatEncounterState encounter, CombatantState target, PlayerCombatBuffState? carry, YuoEntity? entryOwner)
    {
        if (carry is not null)
            Commit(encounter, new(CombatBuffWriteKind.ImportCarry, target, At: encounter.ElapsedSeconds, Carry: carry), entryOwner);
    }

    /// <summary>移除目标单位上所有匹配 <paramref name="id"/> 的 Buff（对称波次内延迟至波末落账）。</summary>
    internal static void Remove(CombatEncounterState encounter, CombatantState target, string id, YuoEntity? entryOwner = null)
        => ApplyOrQueue(encounter, new(CombatBuffWriteKind.Remove, target, id), entryOwner);

    /// <summary>消耗目标单位上 1 层匹配 <paramref name="id"/> 的 Buff（对称波次内延迟至波末落账）。</summary>
    internal static void ConsumeOne(CombatEncounterState encounter, CombatantState target, string id)
        => ApplyOrQueue(encounter, new(CombatBuffWriteKind.ConsumeStack, target, id));

    /// <summary>施加燃烧（燃魂）层数并刷新 5 秒保高持续时间与来源归属。</summary>
    internal static double Burn(CombatEncounterState? encounter, CombatantState source, CombatantState target, double at, double stacks)
    {
        var recorder = encounter?.ActionRecorder as DuelActionRecorder;
        var write = new CombatBuffWrite(CombatBuffWriteKind.Burn, target, Source: source, Number: stacks, At: at,
            RecorderActionHandle: recorder?.CaptureActiveAction(),
            RecordedBuffId: CombatTraitRules.RanhunBuffId);
        if (encounter?.ActiveWave is SimultaneousCombatWave wave)
        {
            var preview = wave.AddPreviewRanhunStacks(target, stacks);
            wave.QueueBuffWrite(in write);
            return recorder is not null ? 0 : preview;
        }
        return Commit(encounter, in write);
    }

    /// <summary>为目标单位叠加 1 层「移形」并按 5 秒保高刷新持续时间（上限 99 层）。</summary>
    internal static double Yixing(CombatEncounterState encounter, CombatantState target, double at)
    {
        var recorder = encounter.ActionRecorder as DuelActionRecorder;
        var write = new CombatBuffWrite(CombatBuffWriteKind.Yixing, target, At: at,
            RecorderActionHandle: recorder?.CaptureActiveAction(),
            RecordedBuffId: CombatTraitRules.YixingBuffId);
        if (encounter.ActiveWave is SimultaneousCombatWave wave)
        {
            var preview = wave.PreviewGrantBuffStacks(target, CombatTraitRules.YixingBuffId, 1, 99, keepMax: false);
            wave.QueueBuffWrite(in write);
            return recorder is not null ? 0 : preview;
        }
        return Commit(encounter, in write);
    }

    /// <summary>主动术法完成后为玄枢衍法持有者叠「天枢」；对称同刻波次内先排队，波末再由专用系统按序消费。</summary>
    internal static void StackXuanshu(CombatEncounterState encounter, CombatantState caster)
    {
        if ((caster.Stats.EquipmentPassives & EquipmentPassives.XuanshuYanfa) == 0
            || !CombatDamageSettlement.IsTargetAlive(encounter, caster)) return;
        ApplyOrQueue(encounter, new(CombatBuffWriteKind.Xuanshu, caster));
    }

    private static void ApplyOrQueue(CombatEncounterState encounter, in CombatBuffWrite write, YuoEntity? entryOwner = null)
    {
        if (encounter.ActiveWave is SimultaneousCombatWave wave)
        {
            // 预览只服务于战报显示，波内战斗判定仍读取波初快照；真实状态修改延后至波末按队列顺序消费。
            if (write.Kind == CombatBuffWriteKind.Remove) wave.PreviewRemoveBuff(write.Target, write.BuffId!);
            if (write.Kind == CombatBuffWriteKind.ConsumeStack) wave.PreviewConsumeOneBuffStack(write.Target, write.BuffId!);
            wave.QueueBuffWrite(in write);
        }
        else Commit(encounter, in write, entryOwner);
    }

    /// <summary>将一条 Buff 写入指令路由到对应 ECS System Tag 同步消费；未挂接外部宿主时自动使用隔离 ECS 宿主执行。</summary>
    internal static double Commit(CombatEncounterState? encounter, in CombatBuffWrite write, YuoEntity? entryOwner = null)
    {
        var owner = encounter?.TriggerSink is EcsCombatTriggerSink sink ? sink.RequireHost(encounter).Entity : entryOwner;
        if (owner is not null)
            return DispatchByKind(owner, in write);
        if (write.Target.EntityId != -1 || encounter?.HasAnyAttachedEntity == true)
            throw new InvalidOperationException("已挂接战斗缺少 Buff 写入宿主。");
        var localWrite = write;
        if (encounter is not null)
            return CombatEventAdvanceSystem.RunInIsolatedHost(encounter, host => DispatchByKind(host.Entity, in localWrite));
        return CombatEventAdvanceSystem.RunOnIsolatedEntity(entity => DispatchByKind(entity, in localWrite));
    }

    private static double DispatchByKind(YuoEntity owner, in CombatBuffWrite write) => write.Kind switch
    {
        CombatBuffWriteKind.AbilityGrant => Dispatch<ICombatGrantAbilityBuff>(owner, in write),
        CombatBuffWriteKind.Set => Dispatch<ICombatSetBuff>(owner, in write),
        CombatBuffWriteKind.Append => Dispatch<ICombatAppendBuff>(owner, in write),
        CombatBuffWriteKind.Refresh => Dispatch<ICombatRefreshBuff>(owner, in write),
        CombatBuffWriteKind.ImportCarry => Dispatch<ICombatImportCarriedBuffs>(owner, in write),
        CombatBuffWriteKind.Remove => Dispatch<ICombatRemoveBuff>(owner, in write),
        CombatBuffWriteKind.ConsumeStack => Dispatch<ICombatConsumeBuffStack>(owner, in write),
        CombatBuffWriteKind.Burn => Dispatch<ICombatCommitBurnBuff>(owner, in write),
        CombatBuffWriteKind.Yixing => Dispatch<ICombatCommitYixingBuff>(owner, in write),
        CombatBuffWriteKind.Xuanshu => Dispatch<ICombatStackXuanshu>(owner, in write),
        _ => throw new InvalidOperationException("未知战斗 Buff 写入类型。")
    };

    private static double Dispatch<TTag>(YuoEntity owner, in CombatBuffWrite write) where TTag : ISystemTag
    {
        var inbox = owner.GetOrAddComponent<CombatBuffInboxComponent>();
        var previous = (inbox.Write, inbox.AppliedStacks, inbox.Consumed);
        inbox.Write = write;
        inbox.Consumed = false;
        try
        {
            YuoWorld.RunSystem<TTag>(owner);
            if (!inbox.Consumed) throw new InvalidOperationException($"战斗 Buff Tag {typeof(TTag).Name} 未被消费。");
            return inbox.AppliedStacks;
        }
        finally
        {
            (inbox.Write, inbox.AppliedStacks, inbox.Consumed) = previous;
        }
    }

    /// <summary>执行 Buff 覆写语义，由 <see cref="CombatSetBuffSystem"/> 调用。</summary>
    internal static void ApplySet(in CombatBuffWrite write) => write.Target.SetBuff(write.Buff!);

    /// <summary>执行 Buff 追加语义，由 <see cref="CombatAppendBuffSystem"/> 调用。</summary>
    internal static void ApplyAppend(in CombatBuffWrite write) => write.Target.AddBuff(write.Buff!);

    /// <summary>执行 Buff 刷新与保高到期合并，由 <see cref="CombatRefreshBuffSystem"/> 调用。</summary>
    internal static void ApplyRefresh(in CombatBuffWrite write)
    {
        var buff = write.Buff!;
        var expires = Merge(write.Target, buff.BuffId, buff.ExpiresAtSeconds);
        write.Target.SetBuff(expires == buff.ExpiresAtSeconds ? buff : buff with { ExpiresAtSeconds = expires });
    }

    /// <summary>执行跨波次随身 Buff 导入，由 <see cref="CombatImportCarriedBuffsSystem"/> 调用。</summary>
    internal static void ApplyCarry(in CombatBuffWrite write) => write.Carry!.ApplyTo(write.Target, write.At);

    /// <summary>执行按 BuffId 清除，由 <see cref="CombatRemoveBuffSystem"/> 调用。</summary>
    internal static void ApplyRemove(in CombatBuffWrite write)
    {
        var id = write.BuffId;
        write.Target.RemoveBuffsWhere(current => current.BuffId == id);
    }

    /// <summary>执行单层消耗，由 <see cref="CombatConsumeBuffStackSystem"/> 调用。</summary>
    internal static void ApplyConsume(in CombatBuffWrite write) => write.Target.ConsumeOneBuffStack(write.BuffId!);

    /// <summary>执行技能/符箓 Buff 授予、跨单位唤醒与派生血线层数同步，由 <see cref="CombatGrantAbilityBuffSystem"/> 调用。</summary>
    internal static double ApplyAbility(in CombatBuffWrite write)
    {
        var (target, source, grant) = (write.Target, write.Source!, write.Buff!);
        var existing = Find(target, grant.BuffId);
        var next = CalculateGrantStacks(in write, existing);
        target.SetBuff(grant with
        {
            Stacks = next,
            ExpiresAtSeconds = CombatTraitRules.MergeBuffExpiry(existing?.ExpiresAtSeconds, grant.ExpiresAtSeconds)
        });
        // 跨单位授予需同步唤醒施法者技能条件缓存，避免依赖友/敌 Buff 的槽位漏检。
        if (!ReferenceEquals(source, target) && source.SkillWakePending is { } pending)
        {
            var wake = new SlotWakeMask { AllySide = UnitChannel.Buff, EnemySide = UnitChannel.Buff };
            for (var i = 0; i < pending.Length; i++) pending[i] = pending[i].Union(wake);
        }
        target.SyncDerivedStacks();
        return Find(target, grant.BuffId)?.Stacks ?? next;
    }

    private static double CalculateGrantStacks(in CombatBuffWrite write, CombatBuffState? existing)
    {
        var initial = write.Buff!.Stacks;
        return existing is null ? initial : write.KeepMax
            ? Math.Max(existing.Stacks, initial)
            : Math.Min(write.Number, existing.Stacks + initial);
    }

    /// <summary>执行燃烧（燃魂）叠层、5 秒保高刷新与最新伤害来源归属，由 <see cref="CombatCommitBurnBuffSystem"/> 调用。</summary>
    internal static double ApplyBurn(in CombatBuffWrite write)
    {
        var target = write.Target;
        var existing = Find(target, CombatTraitRules.RanhunBuffId);
        var next = write.Number + (existing?.Stacks ?? 0);
        var expires = CombatTraitRules.MergeBuffExpiry(existing?.ExpiresAtSeconds, write.At + 5);
        target.SetBuff(new CombatBuffState(CombatTraitRules.RanhunBuffId, expires, next, "燃烧", ResetOnWave: true,
            Effects: [new(BuffEffectChannel.FireSpellDamagePerSecond, 1)], SourceUnitId: write.Source!.Id));
        FabaoCombat.ConvertBurn(target);
        return next;
    }

    /// <summary>执行「移形」叠层（上限 99 层）与 5 秒保高刷新，由 <see cref="CombatCommitYixingBuffSystem"/> 调用。</summary>
    internal static double ApplyYixing(CombatantState target, double at)
    {
        var existing = Find(target, CombatTraitRules.YixingBuffId);
        var next = NextYixingStacks(existing);
        var expires = CombatTraitRules.MergeBuffExpiry(existing?.ExpiresAtSeconds, at + 5.0);
        target.SetBuff(new CombatBuffState(CombatTraitRules.YixingBuffId, expires, next, "移形", ResetOnWave: true,
            Effects: [new(BuffEffectChannel.EvasionPostRatio, 1.0)]));
        return next;
    }

    private static double NextYixingStacks(CombatBuffState? current) => Math.Min(99, (current?.Stacks ?? 0) + 1);

    private static double Merge(CombatantState target, string id, double proposed)
        => CombatTraitRules.MergeBuffExpiry(Find(target, id)?.ExpiresAtSeconds, proposed);

    private static CombatBuffState? Find(CombatantState target, string id)
    {
        for (var i = 0; i < target.Buffs.Count; i++)
            if (target.Buffs[i].BuffId == id) return target.Buffs[i];
        return null;
    }
}

/// <summary>消费 <see cref="ICombatGrantAbilityBuff"/>，结算技能/符箓授予的 Buff 层数与跨单位唤醒。</summary>
[SystemOrder(100)]
internal sealed class CombatGrantAbilityBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatGrantAbilityBuff
{
    /// <summary>执行技能 Buff 授予并写回最终层数与回执。</summary>
    public override void Run(CombatBuffInboxComponent inbox) => inbox.Complete(CombatBuffTags.ApplyAbility(in inbox.Write));
}

/// <summary>消费 <see cref="ICombatSetBuff"/>，在目标单位上直接覆写指定 Buff。</summary>
[SystemOrder(100)]
internal sealed class CombatSetBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatSetBuff
{
    /// <summary>执行 Buff 覆写并回执完成。</summary>
    public override void Run(CombatBuffInboxComponent inbox)
    {
        CombatBuffTags.ApplySet(in inbox.Write);
        inbox.Complete();
    }
}

/// <summary>消费 <see cref="ICombatAppendBuff"/>，向目标单位直接追加一条 Buff 实例。</summary>
[SystemOrder(100)]
internal sealed class CombatAppendBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatAppendBuff
{
    /// <summary>执行 Buff 追加并回执完成。</summary>
    public override void Run(CombatBuffInboxComponent inbox)
    {
        CombatBuffTags.ApplyAppend(in inbox.Write);
        inbox.Complete();
    }
}

/// <summary>消费 <see cref="ICombatRefreshBuff"/>，刷新 Buff 并保高合并到期时刻。</summary>
[SystemOrder(100)]
internal sealed class CombatRefreshBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatRefreshBuff
{
    /// <summary>执行 Buff 刷新并回执完成。</summary>
    public override void Run(CombatBuffInboxComponent inbox)
    {
        CombatBuffTags.ApplyRefresh(in inbox.Write);
        inbox.Complete();
    }
}

/// <summary>消费 <see cref="ICombatImportCarriedBuffs"/>，导入跨波次随身 Buff。</summary>
[SystemOrder(100)]
internal sealed class CombatImportCarriedBuffsSystem : YuoSystem<CombatBuffInboxComponent>, ICombatImportCarriedBuffs
{
    /// <summary>执行随身 Buff 导入并回执完成。</summary>
    public override void Run(CombatBuffInboxComponent inbox)
    {
        CombatBuffTags.ApplyCarry(in inbox.Write);
        inbox.Complete();
    }
}

/// <summary>消费 <see cref="ICombatRemoveBuff"/>，按 ID 移除目标单位上的 Buff。</summary>
[SystemOrder(100)]
internal sealed class CombatRemoveBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatRemoveBuff
{
    /// <summary>执行 Buff 移除并回执完成。</summary>
    public override void Run(CombatBuffInboxComponent inbox)
    {
        CombatBuffTags.ApplyRemove(in inbox.Write);
        inbox.Complete();
    }
}

/// <summary>消费 <see cref="ICombatConsumeBuffStack"/>，消耗目标单位上 1 层指定 Buff。</summary>
[SystemOrder(100)]
internal sealed class CombatConsumeBuffStackSystem : YuoSystem<CombatBuffInboxComponent>, ICombatConsumeBuffStack
{
    /// <summary>执行单层扣减并回执完成。</summary>
    public override void Run(CombatBuffInboxComponent inbox)
    {
        CombatBuffTags.ApplyConsume(in inbox.Write);
        inbox.Complete();
    }
}

/// <summary>消费 <see cref="ICombatCommitBurnBuff"/>，叠加燃烧层数并回传总层数。</summary>
[SystemOrder(100)]
internal sealed class CombatCommitBurnBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatCommitBurnBuff
{
    /// <summary>执行燃烧写入并写回总层数与回执。</summary>
    public override void Run(CombatBuffInboxComponent inbox) => inbox.Complete(CombatBuffTags.ApplyBurn(in inbox.Write));
}

/// <summary>消费 <see cref="ICombatCommitYixingBuff"/>，叠加「移形」层数并回传总层数。</summary>
[SystemOrder(100)]
internal sealed class CombatCommitYixingBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatCommitYixingBuff
{
    /// <summary>执行移形写入并写回总层数与回执。</summary>
    public override void Run(CombatBuffInboxComponent inbox) => inbox.Complete(CombatBuffTags.ApplyYixing(inbox.Write.Target, inbox.Write.At));
}

/// <summary>消费 <see cref="ICombatStackXuanshu"/>，为存活的玄枢衍法持有者叠加「天枢」层数并写入战报。</summary>
[SystemOrder(100)]
internal sealed class CombatStackXuanshuSystem : YuoSystem<CombatEncounterComponent, CombatBuffInboxComponent>, ICombatStackXuanshu
{
    /// <summary>校验遭遇与施法者存活状态后叠加 1 层天枢并回执完成。</summary>
    public override void Run(CombatEncounterComponent battle, CombatBuffInboxComponent inbox)
    {
        Apply(battle.State, inbox.Write.Target);
        inbox.Complete();
    }

    /// <summary>执行天枢叠层（上限由配表决定）；波末阵亡者不写层数。</summary>
    internal static void Apply(CombatEncounterState encounter, CombatantState caster)
    {
        // 波初虽已满足施法条件，但波末若已阵亡则不再写层数，避免影响尸体状态或误记战报。
        if (!caster.IsAlive) return;
        var current = caster.BuffStacks(CombatEquipmentRules.TianshuBuffId);
        var next = Math.Min(CombatEquipmentRules.XuanshuMaxStacks, current + 1);
        if (next <= current) return;
        caster.SetBuff(new CombatBuffState(CombatEquipmentRules.TianshuBuffId,
            CombatTraitRules.BattleLifetimeSeconds, next, "天枢", ResetOnWave: true,
            Effects: [new(BuffEffectChannel.SkillBonusPoints, CombatEquipmentRules.XuanshuPerStackSkillBonusPoints)]));
        encounter.ActionRecorder?.RecordBuff(caster, caster, CombatEquipmentRules.TianshuBuffId, next,
            DuelRecordActionKind.Trait, encounter.ElapsedSeconds, CombatEquipmentRules.CangwuTianshuStaffId);
    }
}
