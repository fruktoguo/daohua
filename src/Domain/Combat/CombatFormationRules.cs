namespace Domain.Combat;

/// <summary>
/// 战斗阵盘领域规则常量（总纲 §20.3.2）：
/// 集中定义需要跨领域、ECS 与触发器目录共享的阵法与蓄能状态标识。
/// </summary>
public static class CombatFormationRules
{
    /// <summary>血祭阵盘物品标识。</summary>
    public const string XuejiFormationItemId = "item.xueji-formation-disk";

    /// <summary>血祭阵持续阵势 Buff 标识。</summary>
    public const string XuejiFormationBuffId = "formation.xueji";

    /// <summary>血祭阵蓄能计数 Buff 标识（单场战斗内生效，战斗结束后随换波清空）。</summary>
    public const string XuejiStackBuffId = "buff.xueji";

    /// <summary>血祭蓄能计数 Buff 显示名。</summary>
    public const string XuejiStackBuffName = "血祭";
}
