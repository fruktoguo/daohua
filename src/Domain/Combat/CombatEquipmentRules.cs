using Domain.Player;

namespace Domain.Combat;

/// <summary>
/// 装备携带的战内机制被动标记位（按穿戴装备 ID 派生，随面板进入战斗与斗法镜像）。
/// 特效比率、冷却与叠层上限均为固定规则常量，不随装备强化等级二次乘算。
/// </summary>
[Flags]
public enum EquipmentPassives : ushort
{
    /// <summary>无装备机制被动。</summary>
    None = 0,
    /// <summary>伥虎镇魂佩 ·【恶雷】：暴击附加木属性术法伤害（固定 5s 冷却）。</summary>
    Elei = 1 << 0,
    /// <summary>金背撼岳甲 ·【坚决 / 参天决意】：受击叠双抗层数，满 30 层后每次行动完成对全体敌方造成土属性物理伤害。</summary>
    Jianjue = 1 << 1,
    /// <summary>星陨镇灵冠 ·【星陨】：开战 10s 后对全体敌方造成火属性物理伤害并施加燃烧。</summary>
    Xingyun = 1 << 2,
    /// <summary>雾隐青冥剑 ·【青冥剑意】：开战时获得 2 层剑意。</summary>
    QingmingJianyi = 1 << 3,
    /// <summary>苍梧天枢杖 ·【玄枢衍法】：每次完成主动术法神通施放后叠加 1 层天枢（上限 10 层，每层 +5% 技能增幅）。</summary>
    XuanshuYanfa = 1 << 4,
    /// <summary>悬海归墟珠 · 归潮。</summary>
    Guichao = 1 << 5,
    /// <summary>不夜衔灯戒 · 明灭。</summary>
    Mingmie = 1 << 6,
    Zhenhai = 1 << 7,
    Tongxin = 1 << 8,
    Qieying = 1 << 9,
    FuyinZhuzhen = 1 << 10,
    /// <summary>全部合法标记位掩码。</summary>
    AllMask = Elei | Jianjue | Xingyun | QingmingJianyi | XuanshuYanfa | Guichao | Mingmie | Zhenhai | Tongxin | Qieying | FuyinZhuzhen
}

/// <summary>战斗装备被动常量与解析规则（总纲 §4.3.1 / §30.6）。</summary>
public static class CombatEquipmentRules
{
    /// <summary>伥虎镇魂佩（恶雷）。</summary>
    public const string ChanghuPendantId = "equipment.changhu-pendant";
    /// <summary>金背撼岳甲（坚决 / 参天决意）。</summary>
    public const string GoldenApeCloakId = "equipment.golden-ape-cloak";
    /// <summary>星陨镇灵冠（星陨）。</summary>
    public const string StarfallCrownId = "equipment.starfall-crown";
    /// <summary>雾隐青冥剑（青冥剑意）。</summary>
    public const string WuyinSpiritSwordId = "equipment.wuyin-spirit-sword";
    /// <summary>苍梧天枢杖（玄枢衍法）。</summary>
    public const string CangwuTianshuStaffId = "equipment.cangwu-tianshu-staff";
    public const string XuanhaiGuixuPearlId = "equipment.jindan-43";
    public const string BuyeXiandengRingId = "equipment.jindan-44";
    internal const string ZhenhaiId = "equipment.zhenhai";
    internal const string QieyingId = "equipment.qieying";
    internal const string MingmieId = "equipment.mingmie";
    internal static bool IsJindanEquipmentBuff(string id) => id is ZhenhaiId or QieyingId or MingmieId;

    /// <summary>金背撼岳甲受击叠层状态「坚决」标识。</summary>
    public const string JianjueBuffId = "buff.jianjue";
    /// <summary>金背撼岳甲满层永久状态「参天决意」标识。</summary>
    public const string CantianJueyiBuffId = "buff.cantian-jueyi";
    /// <summary>苍梧天枢杖施法叠层状态「天枢」标识。</summary>
    public const string TianshuBuffId = "buff.tianshu";

    /// <summary>【恶雷】固定冷却秒数（不受冷却缩减影响）。</summary>
    public const double EleiCooldownSeconds = 5.0;
    /// <summary>【恶雷】物理攻击系数（100% AD）。</summary>
    public const double EleiAdRatio = 1.0;
    /// <summary>【恶雷】术法攻击系数（50% AP）。</summary>
    public const double EleiApRatio = 0.5;

    /// <summary>【坚决】最大叠加层数。</summary>
    public const int JianjueMaxStacks = 30;
    /// <summary>【坚决】每层物理护甲与法术抗性后段比率（+1%）。</summary>
    public const double JianjuePerStackRatio = 0.01;
    /// <summary>【参天决意】行动完成震击的物理护甲系数（20%）。</summary>
    public const double CantianDefenseRatio = 0.20;
    /// <summary>【参天决意】行动完成震击的法术抗性系数（20%）。</summary>
    public const double CantianMagicResistanceRatio = 0.20;

    /// <summary>【星陨】每波战斗触发时刻（10.0 秒自然边界）。</summary>
    public const double XingyunTriggerAtSeconds = 10.0;
    /// <summary>【星陨】物理攻击伤害系数（200% AD）。</summary>
    public const double XingyunAdRatio = 2.0;
    /// <summary>【星陨】术法攻击伤害系数（100% AP）。</summary>
    public const double XingyunApRatio = 1.0;
    /// <summary>【星陨】施加燃烧层数的物理攻击系数（20% AD）。</summary>
    public const double XingyunBurnAdRatio = 0.20;
    /// <summary>【星陨】施加燃烧层数的术法攻击系数（10% AP）。</summary>
    public const double XingyunBurnApRatio = 0.10;

    /// <summary>【青冥剑意】开战初始授予剑意层数。</summary>
    public const int QingmingInitialJianyiStacks = 2;

    /// <summary>【玄枢衍法】「天枢」最大叠加层数。</summary>
    public const int XuanshuMaxStacks = 10;
    /// <summary>【玄枢衍法】每层「天枢」提供的固定技能增幅点数（+5%）。</summary>
    public const double XuanshuPerStackSkillBonusPoints = 5.0;

    /// <summary>从穿戴装备 ID 列表解析战内机制被动标记位。</summary>
    public static EquipmentPassives ResolveFlags(IReadOnlyList<ItemId>? equippedItems)
    {
        if (equippedItems is null || equippedItems.Count == 0) return EquipmentPassives.None;
        var flags = EquipmentPassives.None;
        for (var i = 0; i < equippedItems.Count; i++)
            flags |= FlagForId(equippedItems[i].Value);
        return flags;
    }

    /// <summary>从单个装备 ID 解析对应的机制被动标记。</summary>
    public static EquipmentPassives FlagForId(string? itemId) => itemId switch
    {
        ChanghuPendantId => EquipmentPassives.Elei,
        GoldenApeCloakId => EquipmentPassives.Jianjue,
        StarfallCrownId => EquipmentPassives.Xingyun,
        WuyinSpiritSwordId => EquipmentPassives.QingmingJianyi,
        CangwuTianshuStaffId => EquipmentPassives.XuanshuYanfa,
        "equipment.jindan-39" => EquipmentPassives.Zhenhai,
        "equipment.jindan-40" => EquipmentPassives.Tongxin,
        "equipment.jindan-41" => EquipmentPassives.Qieying,
        "equipment.jindan-42" => EquipmentPassives.FuyinZhuzhen,
        XuanhaiGuixuPearlId => EquipmentPassives.Guichao,
        BuyeXiandengRingId => EquipmentPassives.Mingmie,
        _ => EquipmentPassives.None
    };
}
