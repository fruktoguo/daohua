using System.Text.Json;
using DaoHua.Ecs;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.World;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Protocol;
using Server.Clean;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class DongfuLingtianIntegrationTests
{
    /// <summary>个人洞府开辟/改名/搬迁（含 24h 冷却与资产扣减）、保留建筑与灵田以及同锚点双驻地联动。</summary>
    [Fact]
    public async Task DongfuLifecycle_LingtianPermissions_AndSameAnchorThreeDomainStack()
    {
        var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("洞府与灵田集成测试"));
        await PostgresTestSchema.EnsureAsync(source);
        var catalog = GameDataCatalog.LoadEmbedded();

        var t0 = new DateTimeOffset(2026, 12, 15, 8, 0, 0, TimeSpan.Zero);
        var clock = new TestSimulationClock(t0);

        var leader = Guid.NewGuid();
        var member = Guid.NewGuid();
        foreach (var pid in new[] { leader, member })
        {
            var login = pid.ToString("N");
            await SqlAsync(source, """
                INSERT INTO identity.accounts(account_id,login_normalized,password_hash,password_salt,password_iterations,created_at,updated_at)
                VALUES ($1, $2, '\x00'::bytea, '\x00'::bytea, 100000, $3, $3)
                """, pid, login, t0);
            await SqlAsync(source, """
                INSERT INTO identity.players(player_id,account_id,display_name,display_name_normalized,created_at,last_seen_at)
                VALUES ($1, $1, $2, $2, $3, $3)
                """, pid, "修士" + login[..6], t0);
            await SqlAsync(source, """
                INSERT INTO economy.player_asset_balances(player_id,asset_id,variant,quantity,version,updated_at)
                VALUES
                    ($1, 'currency.spirit-stone', '', 50000, 1, $2),
                    ($1, 'item.refined-iron', '', 5000, 1, $2),
                    ($1, 'item.zongmen-lingpai', '', 3, 1, $2),
                    ($1, 'item.yunling-stone', '', 20000, 1, $2),
                    ($1, 'item.dark-iron', '', 100000, 1, $2),
                    ($1, 'item.ningxue-grass', '', 30000, 1, $2)
                """, pid, t0);
        }

        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        foreach (var pid in new[] { leader, member })
        {
            var aggregate = PlayerAggregate.Create(new(pid), new(pid), "修士" + pid.ToString("N")[..6], t0, catalog.Fingerprint);
            aggregate.SkipTutorial();
            aggregate.TravelTo("node.yunxi-village", 20, 65);
            await sections.EnqueueSectionsAsync(SectionCodec.EncodeAggregateFull(aggregate.ExportState(), t0));
        }

        var zongmenRepo = new PostgresZongmenRepository(source, catalog);
        var dongfuRepo = new PostgresDongfuRepository(source, catalog);
        var lingtianRegistry = new LingtianRegistry(new PostgresLingtianRepository(source), catalog, NullLogger<LingtianRegistry>.Instance);

        EcsPlayerRuntimeAdapter CreateAdapter(EcsGameRuntime runtime, NodeBuildingRegistry buildings) => new(
            runtime, sections, new PostgresAssetRepository(source),
            new PostgresEconomyRepository(source, NullLogger<PostgresEconomyRepository>.Instance),
            catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, clock,
            nodeBuildings: buildings, zongmen: zongmenRepo, dongfu: dongfuRepo, lingtian: lingtianRegistry);

        string sectNodeId;
        Guid sectId;
        string dfNodeId;
        {
            var initialBuildings = new NodeBuildingRegistry(new PostgresNodeBuildingRepository(source), catalog, NullLogger<NodeBuildingRegistry>.Instance);
            using var setupEcs = new EcsGameRuntime(catalog, t0);
            await using var setupAdapter = CreateAdapter(setupEcs, initialBuildings);
            Task<PlayerCommandResult> SetupExec(Guid pid, string cmd, object payload) =>
                setupAdapter.ExecuteAsync(pid, cmd, JsonSerializer.SerializeToElement(payload), 0, Guid.NewGuid()).AsTask();

            await setupAdapter.AttachConnectionAsync(leader);
            await setupAdapter.AttachConnectionAsync(member);

            // 1. 宗主立宗并收徒（同挂靠 node.yunxi-village）
            var sectName = "灵田宗" + Guid.NewGuid().ToString("N")[..6];
            Assert.True((await SetupExec(leader, "zongmen.create", new { name = sectName, prefix = "田", anchorNodeId = "node.yunxi-village" })).Success);
            var sect = (await zongmenRepo.FindForPlayerAsync(leader))!;
            sectId = sect.Id;
            sectNodeId = sect.NodeId;
            Assert.True((await SetupExec(leader, "zongmen.invite", new { targetPlayerId = member })).Success);
            Assert.True((await SetupExec(member, "zongmen.accept", new { zongmenId = sectId })).Success);

            // 2. 弟子同时开辟个人洞府（消耗 10,000 灵石 + 1,000 百炼铁）
            var createDf = await SetupExec(member, "dongfu.create", new { name = "翠竹小筑", anchorNodeId = "node.yunxi-village" });
            Assert.True(createDf.Success, createDf.Message);
            var df = (await dongfuRepo.FindForPlayerAsync(member))!;
            dfNodeId = df.NodeId;
            Assert.Equal("翠竹小筑", df.Name);
            Assert.Equal("node.yunxi-village", df.AnchorNodeId);
            Assert.Equal(40_000d, await AssetBalanceAsync(source, member, "currency.spirit-stone"));
            Assert.Equal(4_000d, await AssetBalanceAsync(source, member, "item.refined-iron"));

            // 3. 洞府改名（无需全服唯一）
            Assert.True((await SetupExec(member, "dongfu.rename", new { name = "青莲洞府" })).Success);
            Assert.Equal("青莲洞府", (await dongfuRepo.FindForPlayerAsync(member))!.Name);
        }

        // 4. 预置大地图/宗门/洞府蒲团与宗门/洞府 Lv.1 灵田，再用全新 NodeBuildingRegistry 重启重载验证三域叠加与灵田开垦
        await SqlAsync(source, """
            INSERT INTO game.node_buildings(node_id, building_id, level, target_level, started_at_unix_seconds, contributed_materials, updated_at)
            VALUES
                ('node.yunxi-village', 'building.meditation-circle', 1, 0, $3, '{}'::jsonb, now()),
                ($1, 'building.meditation-circle', 5, 0, $3, '{}'::jsonb, now()),
                ($2, 'building.meditation-circle', 1, 0, $3, '{}'::jsonb, now()),
                ($1, 'building.lingtian', 1, 0, $3, '{}'::jsonb, now()),
                ($2, 'building.lingtian', 1, 0, $3, '{}'::jsonb, now())
            ON CONFLICT (node_id, building_id) DO UPDATE SET level = EXCLUDED.level, target_level = 0
            """, sectNodeId, dfNodeId, t0.ToUnixTimeSeconds());

        var buildingRegistry = new NodeBuildingRegistry(new PostgresNodeBuildingRepository(source), catalog, NullLogger<NodeBuildingRegistry>.Instance);
        using var ecs = new EcsGameRuntime(catalog, t0);
        await using var adapter = CreateAdapter(ecs, buildingRegistry);

        async Task<PlayerCommandResult> Exec(Guid pid, string cmd, object payload) =>
            await adapter.ExecuteAsync(pid, cmd, JsonSerializer.SerializeToElement(payload), 0, Guid.NewGuid());

        await adapter.AttachConnectionAsync(leader);
        await adapter.AttachConnectionAsync(member);

        // 5. 权限边界：普通成员进入宗门驻地，无灵田权限不得开垦
        Assert.True((await Exec(member, "world.travel", new { targetNodeId = sectNodeId })).Success);
        var deniedPlant = await Exec(member, "lingtian.plant", new { slotIndex = 0, itemId = "item.dark-iron" });
        Assert.False(deniedPlant.Success);
        Assert.Contains("权限", deniedPlant.Message);

        // 宗主单独授予灵田权限后，成员即可开垦宗门灵田（10,000 直接满额），拒绝灵石矿脉
        Assert.True((await Exec(leader, "zongmen.set_lingtian_permission", new { targetPlayerId = member, allowed = true })).Success);
        var stoneDenied = await Exec(member, "lingtian.plant", new { slotIndex = 0, itemId = "currency.spirit-stone" });
        Assert.False(stoneDenied.Success);
        var sectPlant = await Exec(member, "lingtian.plant", new { slotIndex = 0, itemId = "item.dark-iron" });
        Assert.True(sectPlant.Success, sectPlant.Message);
        Assert.Equal(90_000d, await AssetBalanceAsync(source, member, "item.dark-iron"));

        // 分批投料升级宗门灵田槽位至 Lv.2（需 40,000 扩容至 20,000）
        var contrib1 = await Exec(member, "lingtian.contribute", new { slotIndex = 0, amount = 15_000 });
        Assert.True(contrib1.Success, $"{contrib1.Code}: {contrib1.Message}");
        var contrib2 = await Exec(member, "lingtian.contribute", new { slotIndex = 0, amount = 25_000 });
        Assert.True(contrib2.Success, $"{contrib2.Code}: {contrib2.Message}");
        var sectSlots = await lingtianRegistry.SlotsForAsync(sectNodeId, 1, clock.UtcNow, default);
        var sectSlot0 = Assert.Single(sectSlots);
        Assert.Equal(2, sectSlot0.Level);
        Assert.Equal(20_000d, LingtianRules.SlotCapacity(sectSlot0.Level));

        // 6. 成员 0 秒同锚点切入自己洞府（不打断动作），验证三域建筑合并效果与个人灵田开垦
        var enterDf = await Exec(member, "world.travel", new { targetNodeId = dfNodeId });
        Assert.True(enterDf.Success, $"{enterDf.Code}: {enterDf.Message}");
        var memberRuntime = adapter.TryGetLoaded(member)!;
        Assert.Equal(dfNodeId, memberRuntime.State.World.NodeId);
        Assert.Equal("node.yunxi-village", memberRuntime.State.World.AnchorNodeId);
        // 三域叠加：大地图 Lv.1(12%) + max(宗门 Lv.5 × 0.25 = 5%, 洞府 Lv.1 × 0.25 = 3%) = 17%
        Assert.Equal(0.17, memberRuntime.State.World.EffectiveNodeBuildingEffects.CultivationOutputRatio, 6);

        // 洞府开垦同种采集物（item.dark-iron）：双池叠加总容量 10,000 + 20,000 = 30,000，总存量 10,000 + 10,000 = 20,000
        var dfPlant = await Exec(member, "lingtian.plant", new { slotIndex = 0, itemId = "item.dark-iron" });
        Assert.True(dfPlant.Success, $"{dfPlant.Code}: {dfPlant.Message}");
        var refreshed = adapter.TryGetLoaded(member)!;
        var ironPool = Assert.Single(refreshed.State.World.LingtianPools!, p => p.ItemId == "item.dark-iron");
        Assert.Equal(10_000d, ironPool.DongfuStock);
        Assert.Equal(10_000d, ironPool.DongfuCapacity);
        Assert.Equal(20_000d, ironPool.ZongmenCapacity);

        // 7. 在洞府内直接执行非原生采矿（乌铁矿）：优先消耗洞府存量，宗门存量不受影响
        var mineReqId = Guid.NewGuid();
        var enqMine = await adapter.ExecuteAsync(
            member,
            "action.enqueue",
            JsonSerializer.SerializeToElement(new { requestId = mineReqId.ToString(), actionId = "explore.mine-dark-iron", repeatCount = 2 }),
            0,
            mineReqId);
        Assert.True(enqMine.Success, $"{enqMine.Code}: {enqMine.Message}");
        clock.AdvanceTo(t0.AddSeconds(120));
        await adapter.AdvanceAllAsync(clock.UtcNow);
        await lingtianRegistry.FlushDirtyAsync();

        var dongfuSlotsAfter = await lingtianRegistry.SlotsForAsync(dfNodeId, 1, clock.UtcNow, default);
        var sectSlotsAfter = await lingtianRegistry.SlotsForAsync(sectNodeId, 1, clock.UtcNow, default);
        Assert.Equal(9_998d, Math.Floor(Assert.Single(dongfuSlotsAfter).Stock));
        Assert.Equal(10_000d, Math.Floor(Assert.Single(sectSlotsAfter).Stock));

        // 8. 洞府铲除槽位清空，不退材料
        var uproot = await Exec(member, "lingtian.uproot", new { slotIndex = 0 });
        Assert.True(uproot.Success, $"{uproot.Code}: {uproot.Message}");
        Assert.Empty(await lingtianRegistry.SlotsForAsync(dfNodeId, 1, clock.UtcNow, default));

        // 9. 搬迁洞府：先退出洞府并移动至相邻公共大地图节点，搬迁扣 5,000 灵石并触发 24h 冷却；冷却期内二次搬迁被拒；满 24h 后再次放行
        var otherNode = catalog.WorldGraph.Nodes.First(n => !n.Hidden && n.Id != "node.yunxi-village").Id;
        var otherDef = catalog.WorldGraph.GetNode(otherNode);
        Assert.True((await Exec(member, "world.travel", new { targetNodeId = "node.yunxi-village" })).Success);
        ecs.MutatePlayer(member, agg => agg.TravelTo(otherNode, otherDef.X, otherDef.Y));
        var moveRes = await Exec(member, "dongfu.relocate", new { anchorNodeId = otherNode });
        Assert.True(moveRes.Success, moveRes.Message);
        Assert.Equal(35_000d, await AssetBalanceAsync(source, member, "currency.spirit-stone"));
        Assert.Equal(otherNode, (await dongfuRepo.FindForPlayerAsync(member))!.AnchorNodeId);

        // 冷却未满拒绝搬迁（回到云溪村尝试立刻迁回）
        ecs.MutatePlayer(member, agg => agg.TravelTo("node.yunxi-village", 20, 65));
        var moveCooldownDenied = await Exec(member, "dongfu.relocate", new { anchorNodeId = "node.yunxi-village" });
        Assert.False(moveCooldownDenied.Success);
        Assert.Contains("冷却", moveCooldownDenied.Message);

        // 推进 24 小时后再搬回云溪村：成功且原洞府灵田建筑仍在
        clock.AdvanceTo(clock.UtcNow.AddHours(24).AddSeconds(1));
        var moveBack = await Exec(member, "dongfu.relocate", new { anchorNodeId = "node.yunxi-village" });
        Assert.True(moveBack.Success, moveBack.Message);
        Assert.Equal(1, await buildingRegistry.EffectiveBuildingLevelAsync(dfNodeId, LingtianRules.BuildingId, clock.UtcNow, default));
    }

    /// <summary>迁移脚本 0091_v90_to_v91.sql 可在最新库上幂等重放无报错。</summary>
    [Fact]
    public async Task Migration0091_IsIdempotentOnLatestSchema()
    {
        var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("v91 迁移幂等测试"));
        await PostgresTestSchema.EnsureAsync(source);
        var migrationPath = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "migrations", "0091_v90_to_v91.sql"));
        Assert.True(File.Exists(migrationPath), $"未找到迁移脚本：{migrationPath}");
        var sql = await File.ReadAllTextAsync(migrationPath);

        // 将共享测试库版本临时对齐至 v90（保存后续版本以便测试后无损恢复），连续两次重放 0091 验证从 v90 升级与 v91 幂等重放均无报错
        var higherVersions = new List<int>();
        await using (var prepConn = await source.OpenConnectionAsync())
        {
            await using var readHigher = prepConn.CreateCommand();
            readHigher.CommandText = "SELECT version FROM platform.schema_version WHERE version > 90 ORDER BY version";
            await using var reader = await readHigher.ExecuteReaderAsync();
            while (await reader.ReadAsync()) higherVersions.Add(reader.GetInt32(0));
            await reader.CloseAsync();

            await using var trim = prepConn.CreateCommand();
            trim.CommandText = "DELETE FROM platform.schema_version WHERE version > 90";
            await trim.ExecuteNonQueryAsync();
        }

        try
        {
            for (var i = 0; i < 2; i++)
            {
                await using var conn = await source.OpenConnectionAsync();
                await using var cmd = conn.CreateCommand();
                cmd.CommandText = sql;
                await cmd.ExecuteNonQueryAsync();
            }

            await using var verifyConn = await source.OpenConnectionAsync();
            await using var versionCmd = verifyConn.CreateCommand();
            versionCmd.CommandText = "SELECT max(version) FROM platform.schema_version";
            Assert.Equal(91, Convert.ToInt32(await versionCmd.ExecuteScalarAsync()));
        }
        finally
        {
            if (higherVersions.Count > 0)
            {
                await using var restoreConn = await source.OpenConnectionAsync();
                foreach (var v in higherVersions)
                {
                    await using var ins = restoreConn.CreateCommand();
                    ins.CommandText = "INSERT INTO platform.schema_version(version, applied_at) VALUES ($1, now()) ON CONFLICT (version) DO NOTHING";
                    ins.Parameters.AddWithValue(v);
                    await ins.ExecuteNonQueryAsync();
                }
            }
        }
    }

    private static async Task SqlAsync(NpgsqlDataSource source, string sql, params object[] args)
    {
        await using var cmd = source.CreateCommand(sql);
        foreach (var arg in args) cmd.Parameters.AddWithValue(arg);
        await cmd.ExecuteNonQueryAsync();
    }

    private static async Task<double> AssetBalanceAsync(NpgsqlDataSource source, Guid playerId, string assetId)
    {
        await using var cmd = source.CreateCommand("SELECT COALESCE(quantity, 0) FROM economy.player_asset_balances WHERE player_id=$1 AND asset_id=$2 AND variant=''");
        cmd.Parameters.AddWithValue(playerId);
        cmd.Parameters.AddWithValue(assetId);
        return Convert.ToDouble(await cmd.ExecuteScalarAsync() ?? 0d);
    }
}
