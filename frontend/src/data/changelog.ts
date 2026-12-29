/** 更新日志条目分类标识 */
export type ChangelogCategory = 'feature' | 'balance' | 'fix' | 'optimize'

/** 单个分类下的更新条目组 */
export interface ChangelogSection {
  readonly category: ChangelogCategory
  /** 支持 `{{kind:id|label}}` 富文本词条的简练更新条目 */
  readonly items: readonly string[]
}

/** 单期更新日志记录 */
export interface ChangelogEntry {
  /** 更新日期（YYYY-MM-DD，按时间倒序排列） */
  readonly date: string
  /** 对应版本范围或发布版本号（渲染于卡片头部版本徽记，避免在正文与数值胶囊混排） */
  readonly versionLabel: string
  /** 本期更新标题 */
  readonly title: string
  /** 本期简述导语 */
  readonly summary: string
  /**
   * 独立更新公告弹框识别键：
   * 仅当发布带新 `noticeId` 的版本纪要时，才对尚未读过该 `noticeId` 的玩家自动弹出一次更新公告；
   * 平时不发新日志或仅做常规维护更新时，不修改 `noticeId` 即不会重复弹窗打扰玩家。
   */
  readonly noticeId?: string
  readonly sections: readonly ChangelogSection[]
}

export const CHANGELOG_DISMISSED_STORAGE_KEY = 'daohua.changelog.dismissedNoticeIds'

/**
 * 《道化太初》玩家向更新日志清单（最新日期排在最前）
 */
export const CHANGELOG_ENTRIES: readonly ChangelogEntry[] = [
  {
    date: '2026-12-27',
    versionLabel: 'v0.3.36',
    title: '商会觉醒石小份开拍，金丹道途加成翻倍',
    summary: '商会觉醒石拆成更多小份整包供全服竞拍，金丹道途每品加成翻倍；奇物与法宝分栏并支持同时穿戴载具与普通奇物。',
    sections: [
      {
        category: 'feature',
        items: [
          '拍卖行商会每日觉醒石改为 5 组 × 2 个（起拍总价 2000 灵石）和 4 组 × 5 个（起拍总价 4000 灵石），每日仍共 30 个，按北京时间 00:00 刷新、21:00 截标，不再生成 10 个与 20 个整大包。',
          '奇物与法宝分行展示，载具与普通奇物可同时穿戴，换配装互不冲突。',
        ],
      },
      {
        category: 'balance',
        items: [
          '九条金丹道途的每品加成翻倍，金丹品级带来的道途收益更显著。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '法宝详情只列可用库存并新增灵力条，获取与使用条件移至悬停入口查看。',
          '修复手机端好友与队伍聊天会话区高度异常导致输入框被顶出屏幕的问题。',
        ],
      },
    ],
  },
  {
    date: '2026-12-24',
    versionLabel: 'v0.3.35',
    title: '渡九重劫，结金丹，御法宝，妖兽立绘焕新',
    summary: '金丹期开放，可一路修至半步元婴。穿过悬海天关，探访不夜妖都，收集炼制法宝的材料。法宝详情与金丹操作界面焕新，并更新一批妖兽与角色头像。',
    sections: [
      {
        category: 'feature',
        items: [
          '首次挑战金丹天劫需修为全满，每次开劫消耗修为上限的 50%。战败后获得一层「历劫」，下次渡劫时提高伤害和吸收伤害的能力。修为达到一半就能再战，也可先在模拟器中免费试闯九重。',
          '悬海天关与不夜妖都新增两座追忆副本。新功法{{ability:ability.huanchaojia|唤潮甲}}可召来潮甲蟹吸引敌人，{{ability:ability.zhaoyingya|唤影鸦}}可召来影鸦快速攻击。两者都能助战 12 秒。',
          '金丹可储存自身灵力上限的 100% 至 300%，品级越高，储量越大。默认在自身灵力不足 50% 时，金丹会在自动回灵时额外补给，最多再补本次回复量的 4 倍。',
          '通关追忆副本有机会获得法宝主材，配合{{item:item.yunling-stone|蕴灵石}}可炼制{{item:item.fabao-wanjianxia|万剑匣}}等 8 件法宝。法宝可强化、可交易。',
          '可分别设置金丹何时为你补灵、你何时为法宝供灵。法宝威能取决于实际耗灵量，强化提高储灵上限，耗灵相同时威能不变。',
          '新增独立奇物槽，四阶共 20 件奇物，可随配装切换。{{item:equipment.qiwu-chengfengzhuye|乘风竹叶}}兼顾赶路与寻怪，{{item:equipment.qiwu-chiyufeisuo|赤羽飞梭}}专注赶路。另有奇物可缩短消耗品冷却、增强效果或有机会免除消耗。',
        ],
      },
      {
        category: 'balance',
        items: [
          '斗法和竞技场中的最终伤害与气血回复量均降低 75%。{{trait:trait.shengjizhanfang|生机绽放}}仍按降低前的治疗量叠层。',
          '物理与法术减伤改按攻击者等级计算。内视可预览面对同境界对手时的减伤比例。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '法宝详情新增储灵上限、供灵、耗灵与专属效果的图标属性条，八件法宝的核心作用和数值一眼可查。',
          '统一金丹页面卡片、按钮和路径选择的颜色、圆角与高度，重选、渡劫、凝丹操作更整齐。',
          '天榜、追忆副本、模拟器和更新提示改用更直接的说法，减少难懂的内部术语。',
          '更新妖兽与角色立绘，补齐各自的辨识部件，缩小头像后仍能看清差异。',
          '竞技场报名时锁定角色成长，每场开赛前仍可针对对手改选配装，同一场的各局共用一套。晋级签表可定位自己，还能将本人的参赛角色卡保存为图片。',
          '观战与回放可全屏查看，悬停可看状态详情和层数。战报能区分普攻、反伤、特质与装备被动，反伤不再误播出手动作。',
          '无冷却功法排在前面、使用条件互相矛盾或无限行动挡住后续队列时，相关位置会出现提醒。可关闭同类提醒，也可在「设置 → 引导」中恢复。',
          '「其他 → 数值表」可查战斗公式、升级所需经验和各等级的基准属性。',
        ],
      },
    ],
  },
  {
    date: '2026-12-19',
    versionLabel: 'v0.3.34',
    title: '竞技场开赛，野外讨伐可分场配装',
    summary: '带上心仪的配装报名参赛，离线也能打完比赛，不影响日常挂机。野外遇到妖王或斗法时，也能自动换上专用配装。',
    sections: [
      {
        category: 'feature',
        items: [
          '竞技场每周日举办天下第一大会，每周二、四、六举办境界论道。比赛日北京时间 18:00 截止报名，可单次或长期报名，截止前可更换参赛配装。比赛不消耗背包里的战斗用品。',
          '正式比赛可实时观战，赛后可逐局回放、拖动进度或调速。对方主动公开配装后，还能从角色名片发起模拟切磋，双方都没有战损。',
          '单人和组队讨伐都能分别指定普通战、妖王战和斗法的配装。特殊战结束后恢复普通配装。组队斗法时全队一同出战，也可能匹配到单人对手。',
          '新增灵阶特质{{trait:trait.shenhuawuyue|身化五岳}}：物攻和术攻归零，气血与灵力上限减半。1 级时，双攻之和、扣除的气血上限的 20% 和扣除的灵力上限的 10% 一并转为额外护甲。',
        ],
      },
      {
        category: 'balance',
        items: [
          '野外组队与单人每波最多遇到 3 只妖兽，寻敌速度取队员平均值。按开场人数计算，2、3、4、5 人队每人分别获得基础击杀经验的 80%、70%、65%、60%，再扣除个人等级惩罚。',
          '{{ability:ability.shuangji-yin|双极转换·阴}}将物攻转为额外术攻，1 级转化率提高至 75%，每级再加 1.5 个百分点。{{ability:ability.shuangji-yang|双极转换·阳}}将术攻转为额外物攻，1 级提高至 25%，每级再加 0.5 个百分点。两者都不受技能增幅影响。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '单人战斗也会锁定开场配装。解锁后可提前调整装备、功法、特质和战斗用品，等下次行动再生效，不影响本次后续战斗。',
          '内视、配装和模拟器统一了特质配置窗口，可先预览整套特质的加成，再一次保存。',
          '顶栏工具菜单新增挂机模式入口，修复了左上角境界牌匾与连接状态灯重叠的问题。',
        ],
      },
    ],
  },
  {
    date: '2026-12-18',
    versionLabel: 'v0.3.33',
    title: '半步筑基可炼筑基丹，新增天品特质「适应装甲」',
    summary: '突破前就能备好筑基丹。双极转换会随战斗中的攻击变化，寻怪时回复效果继续生效，纯战斗增益暂停计时。',
    sections: [
      {
        category: 'feature',
        items: [
          '新增天品特质{{trait:trait.shiyingzhuangjia|适应装甲}}：受到的术法伤害全部按物理伤害结算，五行不变。术法抗性转为护甲，术法减伤和固定术法减免也转为对应的物理减伤与减免。1 级转化率为 100%，每升一级提高 5 个百分点。',
        ],
      },
      {
        category: 'balance',
        items: [
          '{{item:item.zhuji-pill|筑基丹}}的炼制门槛从筑基一层降至半步筑基（30 级），每炉仍消耗 1200 万{{item:item.ganwu|感悟}}。',
          '{{ability:ability.shuangji-yin|双极转换·阴}}将当前物理攻击的 30% 转为额外术法攻击，{{ability:ability.shuangji-yang|双极转换·阳}}将当前术法攻击的 15% 转为额外物理攻击。原攻击归零，转入量随战斗中的增益和减益实时变化。',
          '双极转换只保留 1 层，持续 60 秒，期间不能再次施放任一方向。若曾设置需要 2 层或更多层才出手，请调整释放条件。',
          '单人和组队寻怪时，持续回复类消耗品继续回复并扣减剩余时间，纯战斗类消耗品保留剩余时间，开战后再继续计时。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '寻怪时可查看持续消耗品的剩余时间。战斗属性详情会合并来源和比例相同的加成，基础属性面板不再重复列出。',
          '特质说明突出显示关键数值，适应装甲的说明中可直接查看相关属性与伤害类型。',
        ],
      },
      {
        category: 'fix',
        items: [
          '修正战斗模拟器在单人和组队寻怪期间的持续回复量与消耗品剩余时间，使推演结果与实战一致。',
        ],
      },
    ],
  },
  {
    date: '2026-12-16',
    versionLabel: 'v0.3.32',
    title: '个人洞府与灵田开放、青玉莲灯看板娘上线与金丹渡劫升级',
    summary: '开放个人洞府与专属灵田建筑，上线「青玉莲灯少女」互动看板娘与多气泡情报播报；新增净煞符、天罡护体符、太清化劫丹与血祭阵盘并扩展负面状态释放条件，同步重构金丹七道天劫磨炼与二段式渡劫流程。',
    sections: [
      {
        category: 'feature',
        items: [
          '开放个人洞府系统与专属建筑「灵田」：道友可开辟个人洞府并修筑灵田，同地点的洞府与宗门建筑增益可叠加生效，洞府内支持正常开展各类历练、组队与斗法。',
          '新增通用净化与护体战斗符丹及阵盘：推出净煞符、天罡护体符、太清化劫丹与血祭阵盘，并在战斗释放条件中新增负面状态数量与层数判定。',
          '上线「青玉莲灯少女」互动看板娘：支持自由拖拽缩放、浮标收起、多部位互动与多气泡情报播报，实时联动境界突破、稀世掉落、坊市成交与传音提醒。',
        ],
      },
      {
        category: 'balance',
        items: [
          '重构金丹须弥、不朽、踏虚、长生、青华、天殇、沧溟七大道途的天劫磨炼机制，使各道途渡劫试炼更契合对应流派特色。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '升级金丹渡劫为二段式凝丹流程：首次凝丹前可自由择道后再渡劫，击破至少一重天劫即可解锁正式凝丹且各道途已渡重数独立保留；发起渡劫改为置顶插队，不再清空原有行动队列。',
          '优化看板娘智能掉落筛选与物品直达：自动过滤常规资源与制造交易提示，点击稀世掉落气泡可直达储物袋并高亮定位对应物品。',
          '优化行动详情底部快捷入口：角色空闲时展示当前地点可用的采集、挖掘与讨伐快捷入口，执行生活行动时仅展示当前行动本身，赶路与强化时自动隐藏无关按钮。',
        ],
      },
      {
        category: 'fix',
        items: [
          '修复雾梦泽泽畔荒径与迷雾泽心节点的雾灵草采集显示配置遗漏。',
          '修复首次使用觉醒石时界面可能卡在加载状态的问题。',
        ],
      },
    ],
  },
  {
    date: '2026-12-14',
    versionLabel: 'v0.3.31',
    title: '突破金丹与九重天劫上线、战斗特效重铸与妖兽强度调优',
    summary: '开放金丹境界突破、十五道途留存切换与九重天劫试炼；战斗释放条件新增「剩余读条时间」与「且 / 或」逻辑组合，同步重铸复古战斗与普攻六式特效、下调各阶妖兽全属性倍率与高阶功法灵力消耗，优化金丹渡劫入口，并修复境界徽章提示与战斗自动消耗品等异常。',
    sections: [
      {
        category: 'feature',
        items: [
          '开放突破金丹玩法：42 级半步金丹圆满后可凝结金丹并择定十五条金丹道途，支持多道途留存与随配装方案切换，同步开启九重天劫渡劫试炼。',
          '战斗功法与消耗品释放条件新增「剩余读条时间」判定，并支持多条条件之间自由组合「且 / 或」逻辑，精细控制出手与打断时机。',
        ],
      },
      {
        category: 'balance',
        items: [
          '重构各境界妖兽基准数值模型并移除 18 级后额外递增补丁：普通妖兽、精英大妖与妖王首领的全属性倍率调整为 70% / 90% / 120%，气血倍率调整为 1 倍 / 2 倍 / 5 倍。',
          '下调 18 级及以上高阶功法的灵力消耗系数，并将天阶绝招的灵力消耗减半。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '全面重铸正式战斗视觉表现，升级普攻六式随机招式与五态十五变体结算特效，并锁定立绘中心呈现。',
          '优化金丹渡劫入口：历练列表不再直接展示金丹天劫，半步金丹圆满后可通过突破按钮择道并经二次确认直入天劫战场。',
        ],
      },
      {
        category: 'fix',
        items: [
          '修复单人战斗倒地瞬间仍可能误触发自动消耗品导致异常的问题。',
          '修复修为圆满但尚未突破时，境界徽章悬浮提示显示等级偏高 1 级的问题。',
          '修复传音中输入自定义表情包后紧接正文文字时，被误合并为失效图片链接的问题。',
        ],
      },
    ],
  },
  {
    date: '2026-12-13',
    versionLabel: 'v0.3.30',
    title: '生机绽放重做、等阶抗性缩放调整、传音表情包托管与多项战斗修复',
    summary: '重做「生机绽放」为直接治疗蓄能整秒爆发机制，调整等阶抗性缩放倍率与「血气化盾」波末转化口径；升级传音月卡表情包托管压缩与图标云端加载加速，并集中修复符箓跨槽冷却、战中阵盘续补、组队复活及论道富文本等多项体验问题。',
    sections: [
      {
        category: 'balance',
        items: [
          '{{trait:trait.shengjizhanfang|生机绽放}} 重做为蓄能爆发机制：自身造成的全部直接治疗（主动直疗功法、战斗瞬回丹药与 {{trait:trait.xueqihuadun|血气化盾}} 波末治疗，含满血溢出）按 100% 积为层数（同场跨波保留，阵亡或结束行动清空），开战后每秒消耗全部层数对全体存活敌方造成等额术法威力伤害。',
          '{{trait:trait.xueqihuadun|血气化盾}} 每波战斗结束时剩余护盾等量转化为治疗，不再受治疗增幅加成。',
          '各等阶的动态抗性缩放倍率调整为等阶的平方（一阶 1 倍、二阶 4 倍、三阶 9 倍……），高阶抗性点数的减伤收益进一步提升。',
        ],
      },
      {
        category: 'fix',
        items: [
          '修复通用槽与术法位之间切换即时符箓、或通过配装卸空通用槽符箓时冷却未同步共享，以及组队团灭复活或冷却自然到期后旧冷却残留的问题。',
          '修复单人及组队战斗中条件触发类阵盘与持续消耗品在战中耗尽后未能及时自动续补、波内停用或替换后旧阵盘增益残留，以及组队同伴战内复活未重铺在途阵盘增益的问题。',
          '修复单人倒地后进入组队、秘境或队列轮转时可能以零气血开战，以及单人追忆秘境入场未提前应用绑定配装的问题。',
          '修复同道斗法同波集火与同刻互杀时的结算偏差，以及斗法战报中多段单体攻击目标重复显示、装备被动缺少详情卡片的问题。',
          '修复 {{item:item.zhuji-pill|筑基丹}} 与 {{item:item.reverse-fate-pill|逆命丹}} 在物品图鉴和获取途径中误标为炼丹等级而非境界门槛的问题。',
          '修复宗门、商城与社交页面偶发加载卡死或切换账号后状态残留，以及切换地点后原地点公共建筑弹窗未自动关闭的问题。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '传音系统新增月卡专属表情包持久托管与动图自动压缩，并升级头像、物品图标与常用表情的云端加载加速与异常自动回退。',
          '论道帖子与官方处理说明补齐功法、特质、状态及行动悬浮详情卡片，列表摘要与区域地点胶囊同步完善展示并按已感知节点准确判定可见性。',
          '打击类符箓减益、装备被动效果与各地静态设施补齐悬浮详情卡片与触发器联动，传音与列表中非装备物品不再误显强化等级。',
          '优化浅色主题下论道状态徽标、灵根标签、排行榜名次、传音表情提示与演武结果表的文字对比度，并完善多层弹窗与新手引导的退出键分层关闭及键盘操作体验。',
        ],
      },
    ],
  },
  {
    date: '2026-12-12',
    versionLabel: 'v0.3.29',
    title: '感悟货币上线、筑基丹定量抵扣与技艺收益口径调整',
    summary: '百艺精进新增伴生「感悟」，筑基丹与逆命丹改以定量感悟炼制，凝练根基按颗数抵扣修为；同时统一隐藏地点的有效神识判定、内视六维「总值（基础）」展示与配装按玩法记忆，并修复多处战斗结算与界面显示问题。',
    noticeId: 'notice-20261212-v0.3.29',
    sections: [
      {
        category: 'balance',
        items: [
          '技艺精进的收获拆为两部分：六成仍直接化入底蕴，另六成凝为 {{item:item.ganwu|感悟}}，正收获时两者各至少 1 点。',
          '{{item:item.ganwu|感悟}} 为百艺精进间凝就的道途灵光，系于己身，不可易手亦不可弃置；可直接使用，按 1:1 转化为底蕴。',
          '{{item:item.zhuji-pill|筑基丹}} 炼制改为固定消耗 1200 万 {{item:item.ganwu|感悟}}，所需炼丹等级下调至 31 级。凝练根基时不再固定一枚减八成，而按本次可抵扣额度自动核算所需丹数——每枚抵扣 1000 万修为、单次最多抵扣八成，不足一枚按一枚计。',
          '{{item:item.reverse-fate-pill|逆命丹}} 炼制同步改以定量 {{item:item.ganwu|感悟}} 为引，配方境界豁免改按是否含 {{item:item.ganwu|感悟}} 等特殊消耗识别。',
          '{{trait:trait.manggongchuxihuo|慢工出细活}} 不再对含 {{item:item.ganwu|感悟}} 等特殊消耗的配方生效，避免额外产出与特殊成本叠加。',
        ],
      },
      {
        category: 'fix',
        items: [
          '修复秘境战中原地复活时，末位存活同伴恰在周期结算节点阵亡会被误判为全灭，导致单人误判战败、组队一直等到超时的问题。',
          '修复同刻出手下阵盘受击反击与击杀连锁的目标判定未按实际存活计算，可能命中已阵亡单位的问题。',
          '修复以符箓即时击杀目标后，阵亡单位残留读条未清理的问题。',
          '修复强化确认记录清理后，状态未及时推送到客户端的问题。',
          '修复优先插队与赶路途中追加队列时，行动开始地点可能丢失或误绑为出发地的问题。',
          '修复在线移动抵达新节点后，该地公共建筑投影空白、静置状态未同步的问题。',
          '修复技艺收获在尾数恰为半点时被少算 1 点（如 4.5 记为 4），底蕴与 {{item:item.ganwu|感悟}} 现与界面预估完全一致。',
          '修复使用 {{item:item.ganwu|感悟}} 或 {{item:item.zhuji-pill|筑基丹}} 时，若队列中的行动恰好到结算时刻，可能被误报「数量不足」的问题。',
          '修复前往已抵达的隐藏地点、或排队续行时被误判神识不足，以及战斗中抵站会打断当前遭遇的问题。',
          '修复传音输入框在文字中间键入或插入表情时光标跳至末尾、中文输入法选词按回车误触发提交，以及秘法目标选择框点击无响应与悬停说明一闪而过的问题。',
          '修复单人战斗中即时恢复丹药误按战外上限截断气血灵力，以及极低气血下阵盘反伤效果异常回血等结算边界问题。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '隐藏地点的神识门槛统一改按含根基加成的有效神识判定，与内视面板所见数值一致，不再出现面板可见却提示神识不足无法前往。',
          '内视与玩家名片的六维改为「总值（基础）」展示，如力道 128（96），根基加成收益一眼可辨。',
          '配装选择按玩法分别记忆上次所用，未选择过时默认不使用；所选配装被删除后自动回退为不使用。',
          '创建队伍时可直接设定队伍人数上限，省去建队后再调整。',
          '内功六维雷达图在比例超过 400% 时不再外环截断失真；多状态特质与技能的悬浮说明不再错位分裂或撑宽主列。',
          '多层窗口下的回车与退出键只作用于最上层，避免误关下层窗口。',
          '图鉴配方与战斗生涯面板补齐感悟消耗与产出展示，特殊配方可按当前境界换算实际所需数量。',
          '道友反馈板块细分「全部 / 待解决 / 已采纳 / 已解决 / 已修复」五档状态筛选，问题处理进度一目了然。',
          '战斗、配装与玩家名片补齐双组消耗品槽与全栏域覆盖机制悬停说明；挂机终端与演武模拟器补齐装备强化等级、护盾及功法状态悬浮卡片详情。',
        ],
      },
    ],
  },
  {
    date: '2026-12-01',
    versionLabel: 'v0.3.28',
    title: '命中闪避慢尾曲线、重击阻尼减伤、跃迁行进速率与战斗表现优化',
    summary: '重塑命中闪避与双抗减伤曲线，跃迁升级为群体移形与行进速率增益，血剑符改以精血祭出；同步重写技能特质机制说明、优化密集跳字避让和护盾内视展示。',
    noticeId: 'notice-20261201-v0.3.28',
    sections: [
      {
        category: 'balance',
        items: [
          '第一层物理护甲与法术抗性减伤升级为重击阻尼平方曲线：常规伤害段与原手感一致，超高爆发会被额外阻尼削弱，防秒杀能力更稳定。',
          '命中与闪避对抗改为根号慢尾曲线：低闪避时更难出现离奇连闪，高闪避堆叠仍会稳定提升闪避机会但收益更平滑，具体概率可在内视属性悬浮说明中查看。',
          '{{ability:ability.yueqian|跃迁}} 强化为全体友方增益：施加 3 层 {{buff:buff.yixing|移形}}，并额外授予 20 层 {{buff:buff.xingjin-sulv|行进速率}}（每层提升 1% 行动速度，功法成长转化为更多层数）。',
          '{{item:item.jian-talisman|血剑符}} 改以精血为引：祭出消耗当前气血 5%，伤害除物理攻击与固定威力外额外计入最大生命 20% 折算，未命中仍会消耗符箓并进入冷却。',
          'Buff 类成长口径统一为增加层数或延长持续时间，单层效果不再被额外放大，战斗状态强度更直观可控。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '47 项先天特质与多门功法说明重写为「意境一句 + 机制明细」双层文案，自动按当前等级折算实际效果，修复冷却、层数、内功经验与双刃剑惩罚等描述失真。',
          '战斗伤害、治疗、闪避跳字会根据当前仍在屏幕上的数字自动错位避让，密集出手时不再全部叠成一团；数字描边同步收窄，画面更清爽。',
          '战内护盾改为在内视详情的增益组中独立展示剩余值，不再混叠在气血条内，点击单位详情即可确认护盾余量。',
          '坊市标的卡片角标默认展示全服在售数量；悬浮卡片与复合加成标签遇长文本时自动折行，减少溢出遮挡。',
        ],
      },
      {
        category: 'fix',
        items: [
          '修复竖屏行动页自动消耗品槽位尺寸溢出、悬浮卡片长文本撑破边界及坊市复合加成标签超宽遮挡问题。',
        ],
      },
    ],
  },
  {
    date: '2026-11-29',
    versionLabel: 'v0.3.24 ~ v0.3.27',
    title: '追忆装备专属特效、瞬回生命丹药、新流派功法符箓与直伤符箓命中检定',
    summary: '实装四件追忆副本装备专属特效并整体晋升品阶，新增三档瞬回生命丹药、九项新流派特质、三门武学与五张战斗符箓，直伤符箓接入命中闪避检定，同步上线 18/30 级技艺装备、对弈八阶匹配、排行图腾与顶栏收拢优化。',
    noticeId: 'notice-20261129-v0.3.27',
    sections: [
      {
        category: 'feature',
        items: [
          '追忆副本专属装备全面升级并实装四大专属特效：{{item:equipment.changhu-pendant|伥虎镇魂佩}}与 {{item:item.qingyun-secret-crystal|青云秘晶}}、{{item:equipment.golden-ape-cloak|金背撼岳甲}}与 {{item:item.boundary-spirit-shard|断界灵魄晶}} 升为玄品，{{item:equipment.starfall-crown|星陨镇灵冠}}与 {{item:item.starfall-astral-core|星陨玄核}}、{{item:equipment.wuyin-spirit-sword|雾隐青冥剑}}与 {{item:item.wumeng-sword-soul|剑冢凝魄石}} 升为地品并按新品阶重配白板属性；同步赋予【恶雷】（暴击追加木属性术法伤害，固定 5 秒冷却）、【坚决 / 参天决意】（受击叠双抗，满 30 层后每次行动触发全敌土属性物理反震）、【星陨】（开战 10 秒陨落全敌火伤并附 {{buff:buff.ranhun|燃烧}}）与【青冥剑意】（开战即获 5 层 {{buff:buff.jianyi|剑意}}）四项装备特效。',
          '炼丹新增三档瞬间回复生命丹药：{{item:item.huiyuan-powder|回元散}}（1 级，瞬回 300% 自动回血量）、{{item:item.xumai-balm|续脉膏}}（9 级，400%）与 {{item:item.dahuan-pill|大还丹}}（18 级，500%）；均按角色战时有效生命自动回复并受治疗加成增幅，固定 60 秒冷却，默认气血不高于 70% 时自动服用。',
          '拓展战斗流派体系：新增 {{trait:trait.zhenfadashi|阵法大师}}、{{trait:trait.fufaji|符法·疾}}、{{trait:trait.fufapozhen|符法·破阵}}、{{trait:trait.fufatiangang|符法·天罡}}、{{trait:trait.fufatianming|符法·天命}}、{{trait:trait.yangjianshu|养剑术}}、{{trait:trait.cangfeng|藏锋}}、{{trait:trait.xueqihuadun|血气化盾}}、{{trait:trait.shanshenbu|闪身步}} 九项先天特质，新增 {{ability:ability.gangqi-huti|罡气护体}}、{{ability:ability.benglie|迸裂}}、{{ability:ability.tiangang-duanyue|天罡断岳}} 三门功法（附对应秘籍残卷），新增 {{item:item.shenxing-talisman|神行符}}、{{item:item.dingshen-talisman|定神符}}、{{item:item.jian-talisman|血剑符}}、{{item:item.nuyan-talisman|怒焰符}}、{{item:item.yinshen-talisman|隐身符}} 五张战斗符箓及战内护盾机制。',
          '新增练气 18 级与筑基 30 级两套共 14 件生活技艺进阶装备（效率提升 20% 与 30%）；强化类技艺工具新增固定强化成功率加成（1 级、18 级、30 级分别提供 +3%、+5%、+7%，与强化消耗品加算并受高阶成功率上限约束）。',
          '对弈斗地主脱离组队迁入「同道 → 对弈」独立子页，开放凡阶至帝阶八档全局跨队匹配、十倍底注验资托管与实时匹配人数显示。',
          '全服十二排行榜新增专属国风图腾，任一个人榜前 50 名修士将在传音聊天展示最高排名徽标；道友攻略详情与编辑页支持一键分享至传音频道，点击即可直达阅读。',
        ],
      },
      {
        category: 'balance',
        items: [
          '直伤型战斗符箓接入命中与闪避检定：{{item:item.leiji-talisman|雷击符}}、{{item:item.jian-talisman|血剑符}} 改为参与纯命中与闪避对抗（计入双方战斗经验修正，不参与破招与化解），未命中时仍消耗符箓、灵力并进入冷却；{{item:item.tianlei-formation-disk|天雷阵盘}}、{{item:item.xuesha-formation-disk|血煞阵盘}} 反击及 {{item:item.dingshen-talisman|定神符}}、{{item:item.nuyan-talisman|怒焰符}} 保持不变。',
          '「身家」展示、组队门槛与对应排行榜口径暂切换为「道行」，按境界、根基、战斗装备等级与强化、携带功法与特质综合折算修士战力积累。',
          '同道斗法与战斗升级为双阵营完全对称同刻结算，支持同刻出手互杀判平；微调一阶头部与腿部防具的攻防属性配比，并调优 {{trait:trait.shanshenbu|闪身步}}（天品 15 点）、{{trait:trait.xueqihuadun|血气化盾}}（灵阶 20 点）与 {{trait:trait.fufatiangang|符法·天罡}}（玄品 8 点）的品阶与消耗。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '顶栏右上角工具按钮收拢为单一展开/收起菜单（默认收起）：横屏向左浮动展开、竖屏向下纵向展开，完整呈现体力、社区外链、仙门传书与太极深浅色切换；收起态下有未读邮件或待领附件时自动上提红点提醒。',
          '竖屏坊市品类筛选与对弈品级选择收拢为高密度紧凑下拉框，大幅释放浏览空间；补全 22 枚新功法、追忆装备、符箓与秘境材料图标，并统一全界面数值单位格式展示。',
        ],
      },
      {
        category: 'fix',
        items: [
          '全系统战斗状态层数统一为非负整数（{{trait:trait.xuyi|蓄意}} 等状态改为整数累积），消除小数层数显示；修复攻略编辑器按钮误触发、头像尺寸挤压与传音排名徽标前缀显示问题。',
        ],
      },
    ],
  },
  {
    date: '2026-11-26',
    versionLabel: 'v0.3.16 ~ v0.3.23',
    title: '追忆副本与模拟器推演、符阵技艺伤害、大地图移速与攻防强化平衡',
    summary: '上线追忆副本十波闯关及模拟器追忆副本推演、符箓与阵法技艺每级伤害增幅、境界大地图移速加成、强化高阶成功率收敛与互斥消耗品、紧凑斗法记录、礼包兑换码（附公开码 dhtc，更多福利见官方 QQ 群 940886387）、道友攻略与灵石打赏、配装付费查看及剑杖攻防平衡。',
    noticeId: 'notice-20261126-v0.3.22',
    sections: [
      {
        category: 'feature',
        items: [
          '战斗模拟器新增「追忆副本」推演模式：与野外讨伐共享 1~5 人配置，支持多选追忆副本及虚境三档、现世八阶共 11 档难度，按挑战次数推演并统计通关率、止步波次、等效耗体及每点体力与每小时修为、净产值对比。',
          '新增「历练 → 追忆副本」十波闯关玩法：驻留青云古涧、古道断界、星陨古墟、雾梦剑冢所在地点即可单人或组队挑战（支持助战模式，不耗体力不计收益）；开放虚境三档与现世八阶共 11 档难度（现世难度怪物等级随队伍最高境界动态跃升），通关必掉 {{item:item.qingyun-secret-crystal|青云秘晶}}、{{item:item.boundary-spirit-shard|断界灵魄晶}}、{{item:item.starfall-astral-core|星陨玄核}}、{{item:item.wumeng-sword-soul|剑冢凝魄石}}，用于炼器锻造 {{item:equipment.changhu-pendant|伥虎镇魂佩}}、{{item:equipment.golden-ape-cloak|金背撼岳甲}}、{{item:equipment.starfall-crown|星陨镇灵冠}}、{{item:equipment.wuyin-spirit-sword|雾隐青冥剑}}（现世各阶亦有概率直接掉落成品）。',
          '新增「战斗统计 → 斗法记录」明细回看：完整记录当前行动内最近 20 场同道斗法的逐次出手（单场上限 1000 次行动），涵盖普攻、功法、丹药符箓、阵盘反击、先天特质触发与气血灵力周期回复，清晰标注物理、术法、真实伤害与五行属性及暴击、闪避、破招、化解状态。',
          '新增「礼包兑换」功能（「设置 → 账号 → 礼包兑换」）：输入兑换口令即可直接领取对应道途好礼。本次附赠公开兑换码 dhtc（不区分大小写），其余活动与隐藏兑换码请道友前往官方 QQ 群 940886387（也可于顶栏或「设置 → 关于」快捷复制群号）获取！',
          '新增「道友 → 攻略」板块与打赏体系：任一个人排行榜位列前 50 名的修士每日可撰写发布 1 篇万字图文攻略（支持排版、内置表情、颜文字、插图及物品/地点悬浮图鉴引用）；支持按热度与打赏双排序，作者可设免费或 1~100,000 {{item:currency.spirit-stone|灵石}} 解锁门槛，道友亦可向心仪攻略自由打赏（解锁与打赏扣除 10% 手续费后 90% 实时入账作者）。',
          '新增「设置 → 隐私」付费查看装配：角色名片配装可见性升级为「公开 / 付费查看 / 完全隐藏」三态；选择付费查看后，非同队修士查看名片时可支付设定灵石解锁当日查看权限（维持至北京时间当日零点）。',
          '新增筑基期专属「根基」常驻养成：30 级半步筑基满修为后可消耗修为凝练根基，每点根基提供 +1% 全六维加成（筑基破境需任意有效六维达 99），上限从 30 点起随小、中、大境界突破阶梯拓展。',
          '新增完整英文语言包与多语言切换支持；宗门「同门」列表升级为「在线 / 挂机中 / 已离线」三态展示，超时彻底离线的成员将显示简化离线时长。',
        ],
      },
      {
        category: 'balance',
        items: [
          '符箓与阵法技艺新增对应伤害成长：每级符箓技艺提供 +1% 符箓伤害增幅（作用于 {{item:item.leiji-talisman|雷击符}} 等伤害型符箓），每级阵法技艺提供 +1% 阵法伤害增幅（作用于 {{item:item.tianlei-formation-disk|天雷阵盘}}、{{item:item.xuesha-formation-disk|血煞阵盘}} 等伤害型阵盘反击，不影响非伤害效果与维系代价），于内视技艺与战斗面板同步展示。',
          '收敛装备高阶强化成功率并启用辅助消耗品互斥：秘法技艺等级高于强化目标等级时，仅对超出部分每级乘算提升 0.5% 成功率，且 +11 及以上单次强化成功率封顶 45%；同类强化成功率辅助消耗品（如 {{item:item.cuiling-powder|淬灵粉}} 与 {{item:item.guling-sand|固灵砂}}）改为互斥不可叠加，配置新物品将自动顶替旧槽位，已同时装载的自动保留高阶物品。',
          '校准剑修与杖修输出平衡：上调 {{ability:ability.heavy-slash|重斩}}、{{ability:ability.chain-strike|连环}}、{{ability:ability.heavy-clouds|重云}}、{{ability:ability.star-piercer|贯星}}、{{ability:ability.zhanyu|斩玉}}、{{ability:ability.shunshan|瞬闪}}、{{ability:ability.pojun|破军}} 七门物理伤害功法的倍率与基础伤害；同时将全部法系武器、防具与副手附带的技能增幅点数调整为同装备法术增伤点数的一半，使同境界剑修与杖修清怪效率回归均衡。',
          '全服攻防与特质平衡：玩家境界基础护甲、法抗及体魄、经脉提供的固定双抗翻倍，装备生命等防御属性强化（装备固定回血按穿戴者中境界分段阶梯成长）；同步重调特质品阶阶梯与双刃剑负面补偿，修复高品阶倒挂并将含双攻词条的特质一级数值减半。',
          '调整输出装备百分比主攻与固定主攻权衡，将部分主攻预算挪入既有防御词条；逐级妖兽共享属性基准同步装备攻防配平，整体历练攻防节奏更稳健。',
          '开天门高灵根约束：当总灵根点数超过 300 时，须先将全部可用灵根点数分配完毕方可开天门（300 点及以下保持原规则）。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '新增大地图境界移速加成：每晋升一次中境界大地图移动速度提升 +5%，每突破一次大境界提升 +30%（大境界入口不重复计入中境界，线性叠加），大地图面板与启程确认弹窗同步展示当前移速倍率与折算耗时。',
          '传音社交体验升级：支持消息引用回复与便捷分享，改为点击气泡本体展开操作弹层并将复读与点赞胶囊行内并排，浏览更紧凑顺手。',
          '组队讨伐默认锁定功法与装备切换防止战斗中误操作；坊市挂单缺少档位时默认填入参考价，战斗详情页窄屏效率条独立成行，更新日志页新增固定页头并支持列表内滚动。',
        ],
      },
      {
        category: 'fix',
        items: [
          '修复并发点击未读传书时红点偶发滞后、宗门驻地与历史战报多语言文本漏译及英文界面属性提示高亮问题。',
          '实装斗地主开局底注托管担保，加固坊市盘口报价刻度校验与过期卖单挂单放行；修复装配栏文字裁切、战斗面板上限收缩卡滞、断线重连日志恢复与登录错误提示多语言显示等稳定性问题。',
        ],
      },
    ],
  },
  {
    date: '2026-11-18',
    versionLabel: 'v0.3.15',
    title: '秘法化灵等级挂钩与战斗重连稳定性优化',
    summary: '调整秘法化灵的单轮耗时与成功率规则以匹配物品等级，修复断线重连时阵盘与技能冷却恢复偏差及切换账号状态隔离问题。',
    noticeId: 'notice-20261118-v0.3.15',
    sections: [
      {
        category: 'balance',
        items: [
          '秘法「化灵」单轮耗时与成功率改为按物品基础等级（不含装备强化加值）计算：基础耗时调整为 5 + 0.3 ×（物品等级 - 1）秒（1 级物品仍为 5 秒）；基础成功率 100%，当秘法技艺等级低于物品等级时，每低 1 级成功率降低 5%（最低 20%）。化灵失败时物品焚毁且不产出 {{item:currency.spirit-stone|灵石}}，当轮秘法技艺经验与神识经验照常获得，秘法界面同步展示实时耗时与成功率。',
        ],
      },
      {
        category: 'fix',
        items: [
          '修复断线重连或离线恢复战斗时 {{item:item.juling-formation-disk|聚灵阵盘}} 等阵盘触发时机与技能冷却偶发偏差的问题，并修正多步自动赶路恢复与功法残卷优先入队的边界校验。',
          '优化切换账号时的传书、签到与传音状态隔离，修复连续查看多名同道角色名片时偶发信息串显的问题。',
        ],
      },
    ],
  },
  {
    date: '2026-11-17',
    versionLabel: 'v0.3.11 ~ v0.3.14',
    title: '字符挂机终端、斗法消耗品实装与体验优化',
    summary: '新增纯字符命令行挂机视图与战斗特效开关，斗法全面支持战斗消耗品与完整受击表现，升级表情包跨设备同步并修正强化装备回收折算。',
    sections: [
      {
        category: 'feature',
        items: [
          '「设置 → 显示」新增纯字符命令行挂机视图：以无图像的简洁文字面板实时展示境界修为、气血灵力、行动进度、字符血条、掉落记录与补给余量，右上角支持一键切换中英文指标显示。',
          '同道斗法全面接入战斗自动消耗品（丹药、符箓及 {{item:item.tianlei-formation-disk|天雷阵盘}}、{{item:item.xuesha-formation-disk|血煞阵盘}} 等阵盘），按实际触发消耗库存，并禁止在初入搜寻与重伤复活期间发起或应战斗法。',
          '传音表情包上限提升至 100 个，支持跨设备同步与批量勾选管理；新增服务器更新维护提示页，发版期间可自动检测恢复并刷新进入游戏。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '战斗详情面板左上角新增「特效」开关（关闭后仅保留伤害数字）；切出浏览器标签页或后台返回时自动清理积压动画，避免画面瞬时卡顿。',
          '优化每日签到气运抽取曲线，降低连续抽到低档签文的概率，连签收益更平稳。',
        ],
      },
      {
        category: 'balance',
        items: [
          '修正高阶强化装备的系统回收价折算规则：强化折旧改为按该装备可用保护材料的最低单价计算，修复 {{item:equipment.duanchen-blade|断尘残刃剑}} 等高基础价值装备强化后回收价异常虚高的问题。',
        ],
      },
      {
        category: 'fix',
        items: [
          '补全斗法结算回放中的伤害、暴击、破招、招架、治疗及尾帧受击表现；修复多项极端情况下的战斗状态清理与坊市挂单结算稳定性问题。',
        ],
      },
    ],
  },
  {
    date: '2026-11-16',
    versionLabel: 'v0.3.8 ~ v0.3.10',
    title: '雾梦泽秘境开放、五门新功法与每日签到上线',
    summary: '开放第四张历练地图「雾梦泽」与五门二阶功法，上线每日签到领功德系统，补齐全部缺失图标与心法护体特效并放开讨伐行动境界限制。',
    sections: [
      {
        category: 'feature',
        items: [
          '开放新地图「雾梦泽」（24~30 级，由 {{location:node.scorched-pines|畸木焦林}} 向北前往 {{location:node.mist-edge|泽畔荒径}}、{{location:node.venom-fen|毒瘴浅沼}}、{{location:node.mist-heart|迷雾泽心}}、{{location:node.sword-abyss|剑冢沉潭}}），开启 {{action:combat.sweep-wumeng-marsh|讨伐 雾梦泽}}，迎战精英 {{enemy:enemy.abyss-black-croc|寒潭玄鳄}}、{{enemy:enemy.nine-head-guiche|九首鬼车}} 与镇渊妖王 {{enemy:enemy.mist-sword-wraith|雾隐剑魄}}，可掉落 {{item:item.black-croc-scale|玄鳄逆鳞}}、{{item:item.guiche-crimson-plume|鬼车赤翎}}、{{item:item.dragon-pearl|龙珠}} 等奇珍材料。',
          '新增五门二阶主动功法及对应秘籍残卷：{{ability:ability.tianlei-po|天雷破}}（命中附加 {{buff:buff.mabi|麻痹}}，降低闪避、招架与行动速度）、{{ability:ability.zhuoxin|灼心}}（叠加大额 {{buff:buff.ranhun|燃烧}}）、{{ability:ability.shunshan|瞬闪}}（联动 {{buff:buff.yixing|移形}} 并在消耗移形击杀时重置冷却）、{{ability:ability.shangui-yao|山鬼谣}}（群体施加 {{buff:buff.ganlu|甘露}} 持续回血）、{{ability:ability.pojun|破军}}（横扫群敌并获得移形与减伤状态 {{buff:buff.shibukedang|势不可挡}}）。',
          '新增「每日签到」系统（位于「其他 / 更多 → 签到」，每日首次上线或跨零点自动弹出）：每日可抽取 10~999 {{item:item.gongde-bound|功德·绑定}}，连续签到可稳步提升期望收益并查看签运。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '补齐新地图妖兽立绘、奇珍、功法秘籍与宗门大殿等 35 项美术图标；补全十门内功心法的周天护体光效及 {{trait:trait.xuyi|蓄意}} 特效，并重做五门新功法的战斗演出。',
          '放开各地图讨伐行动的境界解锁门槛（原等级改为推荐参考等级，道友可自由越级挑战），并将全部秘籍与残卷的物品等级、品阶与最低掉落妖兽对齐。',
        ],
      },
      {
        category: 'balance',
        items: [
          '上调 {{item:item.storage-bag.broken|破损的储物袋}} 的功德产出（20% 概率获得 10~20 {{item:item.gongde|功德}}，1% 概率获得 100~300 功德），并简化物品卡片上的掉落概率展示。',
          '18 级以上的妖兽按超出等级获得全属性成长加成（普通与精英每级 +2%，妖王每级 +3%），使中高阶历练强度与道友特质、灵根成长相匹配。',
        ],
      },
    ],
  },
  {
    date: '2026-11-15',
    versionLabel: 'v0.3.7',
    title: '仙门传书、修行帮助指南与百艺减负调优',
    summary: '上线顶栏仙门传书邮件与五章修行帮助手册，百艺生活技艺经验全面翻倍并同步产出底蕴，补齐剑系武器物理增伤与多项界面体验细节。',
    sections: [
      {
        category: 'feature',
        items: [
          '新增「仙门传书」邮件系统（顶栏右上角常驻传书入口与未读红点），支持阅读传书、一键领取灵石功德等附件奖励，重要传书支持长期保留。',
          '「其他 / 更多」分组新增「帮助」修行指南弹窗，收录五章十四节图文教程，新手引导完成或跳过后可随时查阅。',
        ],
      },
      {
        category: 'optimize',
        items: [
          '优化「开天门」竖屏双页签布局（天门 / 加成切换）并新增首次规则说明弹窗；大地图跨区域关口节点新增醒目的青玉色「交界」角标，竖屏战斗详情支持一键全屏专注浏览。',
          '顶部行动栏新增剩余总耗时与当前材料可支撑次数估算；更新日志与战报中的功法、特质、建筑、状态词条全面支持悬浮查看图鉴详情。',
        ],
      },
      {
        category: 'balance',
        items: [
          '生活百艺减负提速：采集、炼丹、锻造、制符、阵法等技艺经验获取全面翻倍，消耗下级装备的进阶锻造再享双倍经验，且每次获得技艺经验均等额增加底蕴。',
          '为 {{item:equipment.qingfeng-sword|青锋剑}}、{{item:equipment.xuantie-sword|玄铁长剑}}、{{item:equipment.pogang-sword|破罡剑}}、{{item:equipment.duanchen-blade|断尘残刃剑}} 补齐物理伤害加成词条，与同阶法器强度对齐；精英与妖王击杀经验倍率分别提升至 10 倍与 40 倍。',
        ],
      },
    ],
  },
  {
    date: '2026-11-14',
    versionLabel: 'v0.3.3 ~ v0.3.6',
    title: '天榜排行、演武特效升级与大地图重塑',
    summary: '新增天榜竞争与配装隐私保护，全面升级战斗技能演出与大地图节点视效，并实装移形/灼烧新流派体系。',
    noticeId: 'notice-20261114-v0.3.6',
    sections: [
      {
        category: 'feature',
        items: [
          '新增「天榜」系统，整点刷新修为、战力与百艺榜名录；设置中新增配装隐私开关，可隐藏自身装备与功法配置。',
          '战斗技能与普攻连段特效全面重制，新增天品特质 {{trait:trait.jianyuxin|剑与心}}（12 点消耗）、{{trait:trait.huoshen|火神}}（12 点消耗）及功法 {{ability:ability.yueqian|跃迁}}、{{ability:ability.zhanyu|斩玉}}、{{ability:ability.huoyan-fengbao|火焰风暴}}，支持 {{buff:buff.yixing|移形}} 变招（踏云）与 {{buff:buff.ranhun|燃烧}} 叠加灼烧。',
          '大地图节点全面翻新：节点尺寸翻倍并升级古匾样式，地图上直接标出妖王与精英角标；点击文中的 {{location:node.rock-beach|清石水滩}} 等地名即可直达节点。',
        ],
      },
      {
        category: 'balance',
        items: [
          '1~30 级境界与六维根基升级经验整体大幅下调（前 30 级更平顺），同步调平 {{item:equipment.qingfeng-sword|青锋剑}}、{{item:equipment.xuantie-sword|玄铁长剑}}、{{item:equipment.bishui-robe|碧水灵袍}}、{{item:equipment.ningshui-charm|凝水灵符}} 等多件一、二阶装备数值。',
          '对齐 {{item:equipment.duanchen-blade|断尘残刃剑}}、{{item:equipment.pogang-sword|破罡剑}} 等七件特殊装备的穿戴等级与配方，并将宗门驻地建筑建造所需材料全部减半。',
        ],
      },
      {
        category: 'fix',
        items: [
          '修复战斗触发条件判定、组队收益结算与离线挂机掉率边界异常；统一全界面国风矢量与手绘图标，并同步万象图鉴条目。',
        ],
      },
    ],
  },
  {
    date: '2026-11-13',
    versionLabel: 'v0.3.2',
    title: '战斗模拟器提速与三阶修炼开放',
    summary: '大幅提升战斗模拟器推演响应速度，补全高阶吐纳行动并修正敌方施法频率与小游戏结算细节。',
    sections: [
      {
        category: 'feature',
        items: [
          '重构内置战斗模拟器：无需等待加载即可秒级完成多地点演武测算与收益对比，结果与实战完全一致。',
          '新增 9 级三阶修炼行动 {{action:cultivation.ningqi-guiyuan|凝气归元}}（10 秒/轮，获得基础修为并额外恢复 +40 灵力，附带经脉/根骨各 50% 根基经验）。',
        ],
      },
      {
        category: 'balance',
        items: [
          '下调 {{enemy:enemy.wood-spirit|木灵}} 与 {{enemy:enemy.fire-spirit|火灵}} 的灵力上限至单次施法水平，限制连续高频施法。',
        ],
      },
      {
        category: 'fix',
        items: [
          '修复组队模式下消耗品触发条件偶发冻结的问题；放行斗地主三次抢地主后的终局倍率校验。',
        ],
      },
    ],
  },
  {
    date: '2026-11-12',
    versionLabel: 'v0.2.10 ~ v0.3.1',
    title: '特质定格系统、前期法术加强与热更免退',
    summary: '重整特质生效与同道界面结构，加强前期法术伤害并优化日常更新在线体验。',
    sections: [
      {
        category: 'feature',
        items: [
          '战斗特质支持按条件入战生效（{{trait:trait.chujian|初见}}、{{trait:trait.bukandaowo|看不到我}}、{{trait:trait.woyaodashige|我要打十个}}、{{trait:trait.dantiaowang|单挑王}}、{{trait:trait.xuyi|蓄意}}），并在装配视图增加特质栏与装备槽位排序。',
          '同道页签收拢进统一导航栏，斗地主新增全屏模式与倒计时校准；移动端支持高清美术资源按需更新。',
        ],
      },
      {
        category: 'balance',
        items: [
          '下调前期杂兵等级并移除低阶怪身上的 {{ability:ability.chain-strike|连环}} 技能；小幅上调 {{ability:ability.palm-lightning|掌心雷}}、{{ability:ability.blazing-blast|轰炎}}、{{ability:ability.lightning-attraction|雷光引}}、{{ability:ability.tide|潮汐}} 等技能固伤。',
        ],
      },
      {
        category: 'fix',
        items: [
          '修复秘法感悟经验等级计算偏差、{{item:item.cuiling-powder|淬灵粉}} / {{item:item.guling-sand|固灵砂}} 对非强化行动误扣次数及组队复活读条跨波次残留的问题。',
          '优化日常版本更新兼容机制，常规更新不再强制中断在线道友的登录状态。',
        ],
      },
    ],
  },
  {
    date: '2026-11-11',
    versionLabel: 'v0.2.9',
    title: '斗地主玩法、建筑入模拟与消耗品长效计扣',
    summary: '道友消遣小游戏上线，清石水滩配齐初始阵法，自动消耗品按实战消耗精确计扣。',
    sections: [
      {
        category: 'feature',
        items: [
          '新增同道队伍小游戏「斗地主」；强化与秘法界面的行动完成后支持继续追加队列，无需反复切页。',
          '为 {{location:node.rock-beach|清石水滩}} 配置初始 1 级 {{building:building.rejuvenation-array|回春阵}} 与 5 级 {{building:building.mana-regen-array|回元阵}}，战斗模拟器同步纳入建筑与队友战力。',
        ],
      },
      {
        category: 'fix',
        items: [
          '支持耐久与多槽消耗品按战斗实长精确扣减（优化 {{item:item.juling-formation-disk|聚灵阵盘}}、{{item:item.zhixue-powder|止血散}}、{{item:item.dingshen-incense|定神香}} 自动栏位策略），修复战报中即时回血回蓝偶现缺失的问题。',
        ],
      },
    ],
  },
  {
    date: '2026-11-10',
    versionLabel: 'v0.2.7 ~ v0.2.8',
    title: '传音图床与面板扩展体验升级',
    summary: '完善传音发图看图体验与面板空间调度，补全低阶怪技能与秘籍掉落。',
    sections: [
      {
        category: 'feature',
        items: [
          '传音聊天支持直传图片与点击大图灯箱预览，新增表情包管理删除与过期自动重传机制；传音与日志面板标题栏右上角新增扩展/收起按钮。',
          '为 {{enemy:enemy.demonized-rabbit|魔化野兔}} 与 {{enemy:enemy.armored-bear|铁甲熊}} 补齐 {{ability:ability.heavy-slash|重斩}}、{{ability:ability.chain-strike|连环}} 技能及 {{item:item.tome.heavy-slash|《重斩秘籍》}}、{{item:item.fragment.heavy-slash|《重斩·残卷》}} 等秘籍掉落。',
        ],
      },
    ],
  },
]

type StorageReader = Pick<Storage, 'getItem'>
type StorageWriter = Pick<Storage, 'getItem' | 'setItem'>

function defaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    // 禁止站点存储时，访问 localStorage 属性本身也可能抛出 SecurityError。
    return null
  }
}

/** 解析当前最新带有更新公告弹窗标识的日志条目；若历史或近期版本未设 noticeId，则返回 null。 */
export function resolveLatestNoticeEntry(entries: readonly ChangelogEntry[] = CHANGELOG_ENTRIES): ChangelogEntry | null {
  for (const entry of entries) {
    if (entry.noticeId && entry.noticeId.trim().length > 0) {
      return entry
    }
  }
  return null
}

/** 读取玩家已关闭过的更新公告 noticeId 集合（仅解析合法字符串数组，容错损坏的本地存储）。 */
export function readDismissedNoticeIds(storage: StorageReader | null = defaultStorage()): Set<string> {
  if (!storage) return new Set()
  try {
    const raw = storage.getItem(CHANGELOG_DISMISSED_STORAGE_KEY)
    if (!raw) return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0))
  } catch {
    return new Set()
  }
}

/** 持久记录玩家已读并关闭的更新公告 noticeId。 */
export function dismissChangelogNotice(
  noticeId: string,
  storage: StorageWriter | null = defaultStorage(),
): Set<string> {
  const next = readDismissedNoticeIds(storage)
  const trimmed = noticeId.trim()
  if (!trimmed) return next
  next.add(trimmed)
  if (!storage) return next
  try {
    storage.setItem(CHANGELOG_DISMISSED_STORAGE_KEY, JSON.stringify([...next]))
  } catch {
    // 无痕模式或存储满额时降级为当前会话内已关闭，不阻断主流程。
  }
  return next
}

/** 判断某期带公告标识的更新日志是否需要向当前玩家首次自动弹窗。 */
export function shouldShowChangelogNotice(
  entry: ChangelogEntry | null | undefined,
  dismissedIds: ReadonlySet<string>,
): boolean {
  if (!entry?.noticeId) return false
  return !dismissedIds.has(entry.noticeId)
}
