using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

internal interface ICombatGrantAbilityBuff : ISystemTag;
internal interface ICombatSetBuff : ISystemTag;
internal interface ICombatAppendBuff : ISystemTag;
internal interface ICombatRefreshBuff : ISystemTag;
internal interface ICombatImportCarriedBuffs : ISystemTag;
internal interface ICombatRemoveBuff : ISystemTag;
internal interface ICombatConsumeBuffStack : ISystemTag;
internal interface ICombatCommitBurnBuff : ISystemTag;
internal interface ICombatCommitYixingBuff : ISystemTag;
internal interface ICombatStackXuanshu : ISystemTag;

internal enum CombatBuffWriteKind : byte
{
    AbilityGrant, Set, Append, Refresh, ImportCarry, Remove, ConsumeStack, Burn, Yixing, Xuanshu
}

/// <summary>斗法暂存真实写入所需的数据，不持有闭包；预览和波末实际写入不是同一时点。</summary>
internal readonly record struct CombatBuffWrite(CombatBuffWriteKind Kind, CombatantState Target,
    string? BuffId = null, CombatBuffState? Buff = null, CombatantState? Source = null,
    double Number = 0, double At = 0, bool KeepMax = false, PlayerCombatBuffState? Carry = null,
    object? RecorderActionHandle = null, string? RecordedBuffId = null);

internal sealed class CombatBuffInboxComponent : YuoComponent
{
    internal CombatBuffWrite Write;
    internal double AppliedStacks;
    internal bool Consumed;

    internal void Complete(double stacks = 0)
    {
        AppliedStacks = stacks;
        Consumed = true;
    }
}

internal static class CombatBuffTags
{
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

    internal static void Set(CombatEncounterState encounter, CombatantState target, CombatBuffState buff, YuoEntity? entryOwner = null)
        => Commit(encounter, new(CombatBuffWriteKind.Set, target, Buff: buff), entryOwner);

    internal static void Append(CombatEncounterState encounter, CombatantState target, CombatBuffState buff, YuoEntity entryOwner)
        => Commit(encounter, new(CombatBuffWriteKind.Append, target, Buff: buff), entryOwner);

    internal static void Refresh(CombatEncounterState encounter, CombatantState target, CombatBuffState buff, YuoEntity? entryOwner = null)
        => Commit(encounter, new(CombatBuffWriteKind.Refresh, target, Buff: buff), entryOwner);

    internal static void ImportCarry(CombatEncounterState encounter, CombatantState target, PlayerCombatBuffState? carry, YuoEntity? entryOwner)
    {
        if (carry is not null)
            Commit(encounter, new(CombatBuffWriteKind.ImportCarry, target, At: encounter.ElapsedSeconds, Carry: carry), entryOwner);
    }

    internal static void Remove(CombatEncounterState encounter, CombatantState target, string id)
        => ApplyOrQueue(encounter, new(CombatBuffWriteKind.Remove, target, id));

    internal static void ConsumeOne(CombatEncounterState encounter, CombatantState target, string id)
        => ApplyOrQueue(encounter, new(CombatBuffWriteKind.ConsumeStack, target, id));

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

    /// <summary>主动术法完成后才叠天枢。同刻出手只排入值写入，原顺序在波末由专用 System 消费。</summary>
    internal static void StackXuanshu(CombatEncounterState encounter, CombatantState caster)
    {
        if ((caster.Stats.EquipmentPassives & EquipmentPassives.XuanshuYanfa) == 0
            || !CombatDamageSettlement.IsTargetAlive(encounter, caster)) return;
        ApplyOrQueue(encounter, new(CombatBuffWriteKind.Xuanshu, caster));
    }

    private static void ApplyOrQueue(CombatEncounterState encounter, in CombatBuffWrite write)
    {
        if (encounter.ActiveWave is SimultaneousCombatWave wave)
        {
            // 只给战报预览更新层数，同刻游戏判定仍看波初面板；真实写入沿用有序 Tag 队列。
            if (write.Kind == CombatBuffWriteKind.Remove) wave.PreviewRemoveBuff(write.Target, write.BuffId!);
            if (write.Kind == CombatBuffWriteKind.ConsumeStack) wave.PreviewConsumeOneBuffStack(write.Target, write.BuffId!);
            wave.QueueBuffWrite(in write);
        }
        else Commit(encounter, in write);
    }

    internal static double Commit(CombatEncounterState? encounter, in CombatBuffWrite write, YuoEntity? entryOwner = null)
    {
        var owner = encounter?.TriggerSink is EcsCombatTriggerSink sink ? sink.RequireHost(encounter).Entity : entryOwner;
        if (owner is null && (write.Target.EntityId != -1 || encounter?.Player.EntityId is not (null or -1)))
            throw new InvalidOperationException("已挂接战斗缺少 Buff 写入宿主。");
        return write.Kind switch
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
            CombatBuffWriteKind.Xuanshu => Dispatch<ICombatStackXuanshu>(owner, in write, encounter),
            _ => throw new InvalidOperationException("未知战斗 Buff 写入类型。")
        };
    }

    private static double Dispatch<TTag>(YuoEntity? owner, in CombatBuffWrite write, CombatEncounterState? encounter = null) where TTag : ISystemTag
    {
        // 参考战斗直接调用相同规则；正式拥有者必须在自己的 World 收到对应 System 的回执。
        if (owner is null) return Apply(in write, encounter);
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

    // 仅无 World 参考路径按类型直接调用同一结算；实体消费者直接执行各自的固定规则。
    private static double Apply(in CombatBuffWrite write, CombatEncounterState? encounter)
    {
        switch (write.Kind)
        {
            case CombatBuffWriteKind.AbilityGrant: return ApplyAbility(in write);
            case CombatBuffWriteKind.Set: ApplySet(in write); break;
            case CombatBuffWriteKind.Append: ApplyAppend(in write); break;
            case CombatBuffWriteKind.Refresh: ApplyRefresh(in write); break;
            case CombatBuffWriteKind.ImportCarry: ApplyCarry(in write); break;
            case CombatBuffWriteKind.Remove: ApplyRemove(in write); break;
            case CombatBuffWriteKind.ConsumeStack: ApplyConsume(in write); break;
            case CombatBuffWriteKind.Burn: return ApplyBurn(in write);
            case CombatBuffWriteKind.Yixing: return ApplyYixing(write.Target, write.At);
            case CombatBuffWriteKind.Xuanshu: CombatStackXuanshuSystem.Apply(encounter!, write.Target); break;
            default: throw new InvalidOperationException("未知战斗 Buff 写入类型。");
        }
        return 0;
    }

    internal static void ApplySet(in CombatBuffWrite write) => write.Target.SetBuff(write.Buff!);

    internal static void ApplyAppend(in CombatBuffWrite write) => write.Target.AddBuff(write.Buff!);

    internal static void ApplyRefresh(in CombatBuffWrite write)
    {
        var buff = write.Buff!;
        var expires = Merge(write.Target, buff.BuffId, buff.ExpiresAtSeconds);
        write.Target.SetBuff(expires == buff.ExpiresAtSeconds ? buff : buff with { ExpiresAtSeconds = expires });
    }

    internal static void ApplyCarry(in CombatBuffWrite write) => write.Carry!.ApplyTo(write.Target, write.At);

    internal static void ApplyRemove(in CombatBuffWrite write)
    {
        var id = write.BuffId;
        write.Target.RemoveBuffsWhere(current => current.BuffId == id);
    }

    internal static void ApplyConsume(in CombatBuffWrite write) => write.Target.ConsumeOneBuffStack(write.BuffId!);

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
        // 跨单位授予同步唤醒施法者，派生血线层数仍用写入当刻的实际气血。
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

    internal static double ApplyBurn(in CombatBuffWrite write)
    {
        var target = write.Target;
        var existing = Find(target, CombatTraitRules.RanhunBuffId);
        var next = write.Number + (existing?.Stacks ?? 0);
        var expires = CombatTraitRules.MergeBuffExpiry(existing?.ExpiresAtSeconds, write.At + 5);
        target.SetBuff(new CombatBuffState(CombatTraitRules.RanhunBuffId, expires, next, "燃烧", ResetOnWave: true,
            Effects: [new(BuffEffectChannel.FireSpellDamagePerSecond, 1)], SourceUnitId: write.Source!.Id));
        return next;
    }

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

[SystemOrder(100)]
internal sealed class CombatGrantAbilityBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatGrantAbilityBuff
{
    public override void Run(CombatBuffInboxComponent inbox) => inbox.Complete(CombatBuffTags.ApplyAbility(in inbox.Write));
}

[SystemOrder(100)]
internal sealed class CombatSetBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatSetBuff
{
    public override void Run(CombatBuffInboxComponent inbox)
    {
        CombatBuffTags.ApplySet(in inbox.Write);
        inbox.Complete();
    }
}

[SystemOrder(100)]
internal sealed class CombatAppendBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatAppendBuff
{
    public override void Run(CombatBuffInboxComponent inbox)
    {
        CombatBuffTags.ApplyAppend(in inbox.Write);
        inbox.Complete();
    }
}

[SystemOrder(100)]
internal sealed class CombatRefreshBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatRefreshBuff
{
    public override void Run(CombatBuffInboxComponent inbox)
    {
        CombatBuffTags.ApplyRefresh(in inbox.Write);
        inbox.Complete();
    }
}

[SystemOrder(100)]
internal sealed class CombatImportCarriedBuffsSystem : YuoSystem<CombatBuffInboxComponent>, ICombatImportCarriedBuffs
{
    public override void Run(CombatBuffInboxComponent inbox)
    {
        CombatBuffTags.ApplyCarry(in inbox.Write);
        inbox.Complete();
    }
}

[SystemOrder(100)]
internal sealed class CombatRemoveBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatRemoveBuff
{
    public override void Run(CombatBuffInboxComponent inbox)
    {
        CombatBuffTags.ApplyRemove(in inbox.Write);
        inbox.Complete();
    }
}

[SystemOrder(100)]
internal sealed class CombatConsumeBuffStackSystem : YuoSystem<CombatBuffInboxComponent>, ICombatConsumeBuffStack
{
    public override void Run(CombatBuffInboxComponent inbox)
    {
        CombatBuffTags.ApplyConsume(in inbox.Write);
        inbox.Complete();
    }
}

[SystemOrder(100)]
internal sealed class CombatCommitBurnBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatCommitBurnBuff
{
    public override void Run(CombatBuffInboxComponent inbox) => inbox.Complete(CombatBuffTags.ApplyBurn(in inbox.Write));
}

[SystemOrder(100)]
internal sealed class CombatCommitYixingBuffSystem : YuoSystem<CombatBuffInboxComponent>, ICombatCommitYixingBuff
{
    public override void Run(CombatBuffInboxComponent inbox) => inbox.Complete(CombatBuffTags.ApplyYixing(inbox.Write.Target, inbox.Write.At));
}

[SystemOrder(100)]
internal sealed class CombatStackXuanshuSystem : YuoSystem<CombatEncounterComponent, CombatBuffInboxComponent>, ICombatStackXuanshu
{
    public override void Run(CombatEncounterComponent battle, CombatBuffInboxComponent inbox)
    {
        Apply(battle.State, inbox.Write.Target);
        inbox.Complete();
    }

    internal static void Apply(CombatEncounterState encounter, CombatantState caster)
    {
        // 波初已获得资格，波末阵亡时不写层数；不能把天枢提前给同刻下一位行动。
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
