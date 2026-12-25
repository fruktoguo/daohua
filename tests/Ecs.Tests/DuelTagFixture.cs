using System.Security.Cryptography;
using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;

namespace Ecs.Tests;

/// <summary>A/B 共用的固定已选阵容；不使用主服摇号、环境时钟或运行时生成的玩家 ID。</summary>
internal static class DuelTagFixture
{
    internal static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    internal static DuelSettings Settings => Catalog.Duel;

    internal static (DuelCombatant[] Initiators, DuelCombatant[] Defenders, long Seed) Build(string scenario)
    {
        var normal = CombatantStats.Create(1_300, 115, 15, 1, accuracy: 1_000_000) with
        {
            ResistanceBase = 58,
            MaxManapoints = 100,
            HpRegen = 15,
            MpRegen = 10,
            Effects = new CombatEffectProfile(HpDrainPoints: 20, MpDrainPoints: 12, DamageReflectPoints: 8),
        };
        if (scenario is "wave-odd" or "wave-even")
        {
            var armored = normal with { Traits = [CombatTraitRules.XueqihuadunTraitId, CombatTraitRules.XuyiTraitId] };
            var reserve = normal with { AttackIntervalSeconds = 1.5 };
            // 血气化盾后开局为 20%，首次同刻吸血落账才严格超过 20%；旧状态提前决策会错过重斩。
            var afterLeech = new SkillSlot(Catalog.Abilities["ability.heavy-slash"], 3,
                [Json("""{"dependency":"self","condition":"current-hp-percentage","comparator":"greater-than","value":20}""")]);
            return ([Make(1, normal), Make(2, reserve)],
                    [Make(3, armored, [afterLeech]), Make(4, normal with { Critical = 75 })], scenario == "wave-odd" ? 303 : 302);
        }

        if (scenario == "lethal")
        {
            var lethal = CombatantStats.Create(100, 2_000, 0, 1, accuracy: 1_000_000) with
            {
                Traits = [CombatTraitRules.XueqihuadunTraitId],
            };
            return ([Make(1, lethal)], [Make(3, lethal)], 13L);
        }

        if (scenario is "remembrance-odd" or "remembrance-even")
        {
            // 双冠在 10s 同刻落账；低伤高频的两侧实击使坚决满层，且必须在波末才生效。
            var sturdy = CombatantStats.Create(50_000, 85, 120, 0.20, accuracy: 1_000_000) with
            {
                ResistanceBase = 72,
                MagicResistance = 180,
                SpellAttack = 80,
                Critical = 1_000_000,
                Effects = new CombatEffectProfile(HpDrainPoints: 20, DamageReflectPoints: 5)
            };
            // 固定原追忆七件的输入，不能因 AllMask 新增野外装备而给金样附加窃影、镇海等被动。
            const EquipmentPassives remembrance = EquipmentPassives.Elei | EquipmentPassives.Jianjue | EquipmentPassives.Xingyun
                | EquipmentPassives.QingmingJianyi | EquipmentPassives.XuanshuYanfa | EquipmentPassives.Guichao | EquipmentPassives.Mingmie;
            return ([Make(1, sturdy with { EquipmentPassives = remembrance })],
                [Make(3, sturdy with { EquipmentPassives = EquipmentPassives.Jianjue | EquipmentPassives.Xingyun })],
                scenario == "remembrance-odd" ? 303 : 302);
        }

        if (scenario == "v52-consumable")
        {
            const string talisman = "item.leiji-talisman";
            const string potion = "item.dahuan-pill";
            var evasive = normal with { MaxHitpoints = 10_000, AttackPower = 4_000, Evasion = 1_000_000_000 };
            var patient = normal with
            {
                MaxHitpoints = 10_000, MaxManapoints = 2_000, SpellAttack = 800, Accuracy = 0, HpRegen = 10,
                Effects = new CombatEffectProfile(HealingBonusPoints: 50),
            };
            return ([Make(1, patient) with
            {
                ConsumableSlots = [new(0, AutoUseSlotState.SlotGroupGeneral, talisman, 0, 0),
                    new(1, AutoUseSlotState.SlotGroupPotion, potion, 0, 0)],
                ItemBalances = new Dictionary<string, double> { [talisman] = 1, [potion] = 1 },
                ConsumableTriggers = new Dictionary<string, JsonElement[]> { [talisman] = [] },
            }], [Make(3, evasive)], 42L);
        }

        if (scenario is not ("consumable" or "consumable-lethal")) throw new ArgumentOutOfRangeException(nameof(scenario));
        var terminal = scenario == "consumable-lethal";
        var medicine = CombatantStats.Create(terminal ? 100 : 5_000, 34, 0, 2, accuracy: 1_000) with
        {
            SpellAttack = 800,
            MaxManapoints = 2_000,
        };
        return ([Items(1, true)], [Items(3, false)], terminal ? 7L : 55L);

        DuelCombatant Items(int n, bool formation)
        {
            const string talisman = "item.leiji-talisman";
            const string potion = "item.zhixue-powder";
            const string disk = "item.tianlei-formation-disk";
            var slots = new List<DuelConsumableSlotSnapshot>
            {
                new(0, AutoUseSlotState.SlotGroupGeneral, talisman, 0, 0),
                new(1, AutoUseSlotState.SlotGroupPotion, potion, 0, 0),
            };
            var balances = new Dictionary<string, double> { [talisman] = 1, [potion] = 1 };
            if (formation && !terminal)
            {
                slots.Add(new(2, AutoUseSlotState.SlotGroupGeneral, disk, 0, 0));
                balances[disk] = 1;
            }
            return Make(n, medicine, formation && !terminal ? [new SkillSlot(Catalog.Abilities["ability.heavy-slash"], 3)] : null) with
            {
                ConsumableSlots = slots,
                ItemBalances = balances,
                ConsumableTriggers = new Dictionary<string, JsonElement[]>
                {
                    [talisman] = [Json("""{"dependency":"target-enemy","condition":"is-player","comparator":"is-active","value":1}""")],
                    [potion] = [Json("""{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than","value":95}""")],
                },
            };
        }
    }

    internal static DuelCombatant Make(int n, CombatantStats stats, IReadOnlyList<SkillSlot>? skills = null)
        => new(new PlayerId(Guid.Parse($"10000000-0000-4000-8000-{n:000000000000}")), $"斗法样本{n}", 100,
            stats, skills ?? [], [new DuelStagedItem("item.peach-wood", n, 1_790_000_000)], []);

    private static JsonElement Json(string raw)
    {
        using var doc = JsonDocument.Parse(raw);
        return doc.RootElement.Clone();
    }

    internal static string Fingerprint(DuelScript script)
        => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(script)));
}
