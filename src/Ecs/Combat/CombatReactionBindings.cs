using System.Numerics;
using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>只表达事件的作用侧。各侧可以独立扩充，不需要给新玩法编排位号。</summary>
[Flags]
internal enum CombatReactionSide
{
    Attacker = 1,
    Target = 2,
    EnemyHit = 4,
    HealthLoss = 8,
    ExternalHit = 16,
    ExtraElementalDamage = 32,
    DeductedTarget = 64,
    DeductedSource = 128,
    OpposingHit = 256,
    DirectHealing = 512
}

/// <summary>由已注册的 System 声明装配规则。编号只在所属 World 内有效，不参与业务排序或持久化。</summary>
internal interface ICombatReactionBinding
{
    CombatReactionSide Side { get; }
    bool Dynamic { get; }
    ulong Bit { get; set; }
    bool Sync(YuoEntity entity, CombatantState unit);
    void Remove(YuoEntity entity);
}

/// <summary>按 World 绑定一次。装配只管理组件和必需回执，行为调用完全由 YuoCore 派发。</summary>
internal sealed class CombatReactionBindings : YuoComponent
{
    private ICombatReactionBinding[] _bindings = null!;
    // 作用侧为 int 标志。每个位只在 World 存一份响应集合，单位只保留自身已激活的位。
    private readonly ulong[] _bySide = new ulong[sizeof(int) * 8];
    private ulong _dynamic;

    internal void Sync(CombatTriggerInboxComponent inbox, CombatantState unit)
    {
        var bindings = _bindings ??= Bind();
        ulong active = 0;
        foreach (var binding in bindings)
            if (binding.Sync(inbox.Entity, unit)) active |= binding.Bit;
        inbox.Active = active;
    }

    private ICombatReactionBinding[] Bind()
    {
        var bindings = Entity.World.GetAllSystem.OfType<ICombatReactionBinding>().ToArray();
        if (bindings.Length > 64) throw new InvalidOperationException("战斗反应超过单字回执容量。");
        for (var i = 0; i < bindings.Length; i++)
        {
            var binding = bindings[i];
            var bit = binding.Bit = 1UL << i;
            if (binding.Dynamic) _dynamic |= bit;
            for (var sides = (uint)binding.Side; sides != 0; sides &= sides - 1)
                _bySide[BitOperations.TrailingZeroCount(sides)] |= bit;
        }
        return bindings;
    }

    /// <summary>只重算与本次事实相关的动态标记。无响应时仍向单位发布，允许其他组件独立旁听。</summary>
    internal ulong Resolve(CombatTriggerInboxComponent inbox, CombatantState unit, CombatReactionSide side)
    {
        ulong mask = 0;
        for (var sides = (uint)side; sides != 0; sides &= sides - 1)
            mask |= _bySide[BitOperations.TrailingZeroCount(sides)];
        for (var pending = mask & _dynamic; pending != 0; pending &= pending - 1)
        {
            var binding = _bindings[BitOperations.TrailingZeroCount(pending)];
            if (binding.Sync(inbox.Entity, unit)) inbox.Active |= binding.Bit;
            else inbox.Active &= ~binding.Bit;
        }
        return mask & inbox.Active;
    }

    internal void Detach(YuoEntity entity)
    {
        foreach (var binding in _bindings) binding.Remove(entity);
    }

    internal string Missing(ulong missing)
    {
        var names = new List<string>();
        while (missing != 0)
        {
            names.Add(_bindings[BitOperations.TrailingZeroCount(missing)].GetType().Name);
            missing &= missing - 1;
        }
        return string.Join(", ", names);
    }
}

/// <summary>同一响应声明资格、标记和执行体。值组件只做筛选，响应参数读取当次战态。</summary>
public abstract class CombatReactionSystem<TMarker>
    : YuoHybridSystem2C1S<CombatantComponent, CombatTriggerInboxComponent, TMarker>, ICombatReactionBinding
    where TMarker : struct, IYuoStructComponent
{
    internal abstract CombatReactionSide Side { get; }
    internal virtual bool Dynamic => false;
    internal ulong Bit { get; private set; }
    CombatReactionSide ICombatReactionBinding.Side => Side;
    bool ICombatReactionBinding.Dynamic => Dynamic;
    ulong ICombatReactionBinding.Bit { get => Bit; set => Bit = value; }

    internal abstract bool Applies(CombatantState unit);
    internal abstract void React(CombatantState unit, CombatTriggerInboxComponent inbox);

    bool ICombatReactionBinding.Sync(YuoEntity entity, CombatantState unit)
    {
        var active = Applies(unit);
        if (active != entity.HasStructComponent<TMarker>())
        {
            if (active) entity.AddStructComponent<TMarker>();
            else entity.RemoveStructComponent<TMarker>();
        }
        return active;
    }

    void ICombatReactionBinding.Remove(YuoEntity entity) => entity.RemoveStructComponent<TMarker>();

    /// <summary>同一单位可能兼有进攻和防御能力，只确认当前作用侧。异常时保留缺失证据。</summary>
    public sealed override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox, ref TMarker marker)
    {
        if ((inbox.Pending & Bit) == 0) return;
        React(unit.State, inbox);
        inbox.Pending &= ~Bit;
    }
}
