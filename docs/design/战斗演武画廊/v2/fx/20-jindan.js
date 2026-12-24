/** 金丹功法：复用既有弹道、阵地和周天绘制器，独立注册招式与受击反馈。 */
(function (FX) {
  'use strict';

  var elements = { metal: '金', wood: '木', water: '水', fire: '火', earth: '土', none: '无相' };

  function register(slug, name, glyph, category, element, sourceId, desc, mode) {
    var source = FX.resolve(sourceId);
    var internal = category === 'internal';
    var targetMode = mode || source.targetMode;
    var def = {
      id: 'ability.' + slug,
      name: name,
      glyph: glyph,
      category: category,
      element: element,
      elementLabel: internal ? 'T4 心法周天' : elements[element] + '系',
      subtitle: '金丹 · ' + desc,
      tags: ['金丹', internal ? '周天' : category === 'physical' ? '外功' : '术法'],
      accent: source.accent,
      desc: desc,
      targetMode: targetMode,
      duration: source.duration,
      create: function (env) {
        // 不继承原招式的飘字与治疗、护盾演示数值；真实战斗数值由生产适配器提供。
        return source.create(Object.assign({}, env, {
          bladeCount: slug === 'zhuifengwulianzhan' ? 5 : slug === 'duanlangzhan' ? 2 : undefined,
          hit: function (info) {
            if (!info.targetIds) return env.hit(info);
            var hit = Object.assign({}, info, { badge: internal ? '周天·' + name : name });
            if (slug === 'guilanyin') {
              hit.skin = 'shield';
              hit.shield = hit.heal;
            } else {
              delete hit.shield;
            }
            delete hit.heal;
            env.hit(hit);
          },
        }));
      },
    };
    if (internal) {
      def.persistentScope = 'internal';
      def.createPersistent = source.createPersistent;
    }
    FX.register(def);
  }

  // 悬海天关：分潮用水色月刃，覆海用整面潮墙；鲸落仅妖王施放。
  register('fenchaoshi', '分潮式', '潮', 'physical', 'water', 'ability.heavy-clouds', '双弧水刃横扫敌阵');
  register('duanlangzhan', '断浪斩', '浪', 'physical', 'water', 'ability.chain-strike', '双刀叠浪截断潮头');
  register('zhuifengwulianzhan', '追风五连斩', '追', 'physical', 'metal', 'ability.chain-strike', '五道金锋追风连斩');
  register('lipihuashan', '力劈华山', '劈', 'physical', 'earth', 'ability.heavy-slash', '重刃开山震起裂地尘暴');
  register('wanjianguizong', '万剑归宗', '剑', 'physical', 'metal', 'ability.heavy-clouds', '剑雨归阵逐敌落锋');
  register('huanchaojia', '唤潮甲', '甲', 'spell', 'water', 'item.xuandun-talisman', '玄青甲光召来潮甲蟹');
  register('weihaijue', '煨海诀', '煨', 'spell', 'fire', 'ability.zhuoxin', '炎蛇聚火引爆余烬');
  register('zhaohaijue', '照海诀', '照', 'spell', 'water', 'item.jingtao-talisman', '水镜翻浪削弱双攻', 'single');
  register('jieliuzhan', '截流斩', '截', 'physical', 'metal', 'ability.zhanyu', '霜锋一闪截断读条');
  register('guilanyin', '归澜印', '澜', 'spell', 'water', 'ability.ganlu', '灵露凝印护住一友');
  register('chenbeizhang', '沉碑掌', '碑', 'physical', 'earth', 'item.zhenyue-formation-disk.proc', '掌落如碑裂地震岩');
  register('jingxijing', '鲸息经', '息', 'internal', 'none', 'ability.tuna-gong', '吐纳潮汐涵养灵力');
  register('zhenhaijing', '镇海经', '镇', 'internal', 'none', 'ability.xuanyue-zhenyuan', '三峰镇海护持双抗');
  register('fuhai', '覆海', '覆', 'spell', 'water', 'ability.tide', '悬海翻覆巨浪压阵');
  register('jingluo', '鲸落', '鲸', 'physical', 'earth', 'ability.zhuiyue', '负岳鲸沉重压全阵');

  // 不夜妖都：召鸦借金羽剑翼显影，逐影用悬剑环身，区分两种普攻流起手。
  register('zhuyingjue', '逐影诀', '逐', 'physical', 'metal', 'ability.taibai-jianjing', '悬剑逐影疾攻汲血');
  register('sanhua', '散华', '华', 'spell', 'wood', 'ability.palm-lightning', '木雷破法驱散增益');
  register('mingmuzhou', '明目咒', '明', 'spell', 'none', 'ability.huanxisha', '清辉洗目照破迷障');
  register('liejiahou', '裂甲吼', '吼', 'physical', 'earth', 'item.pogang-talisman', '声震全阵摧裂甲胄');
  register('xuandengyin', '悬灯引', '灯', 'spell', 'fire', 'ability.pozhen-melody', '赤金旗火引军疾攻');
  register('fenshenjue', '焚身诀', '焚', 'spell', 'fire', 'ability.yuhuo-zhiwang', '燃血化焰催动术攻');
  register('tunri', '吞日', '日', 'spell', 'fire', 'tribulation.binghuo-jielei', '烈日凝火焚击一敌');
  register('zhaoyingya', '唤影鸦', '鸦', 'spell', 'metal', 'ability.jinghong', '金羽展翼唤出影鸦');
  register('zhaoyejing', '照夜经', '夜', 'internal', 'none', 'ability.cunshen-jue', '灵台天目照彻长夜');
})(window.DaoHuaPixelFX);
