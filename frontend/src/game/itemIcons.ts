import { resolveCdnAssetUrl } from './cdnAssets.ts'

/**
 * 图标资源注册表。
 *
 * 约定：只要在 `frontend/src/assets/items/` 下放入以「资源 ID」命名的图片，
 * 前端就会自动用该图片替代纯文本名称渲染；没有对应图片的条目自动回退为原有的文字瓦片。
 *
 * 资源 ID 即配置表里的 `id`，覆盖三类：
 * - 物品 / 材料：`item.qi-gathering-pill`、`currency.spirit-stone`
 * - 装备：`equipment.qingfeng-sword`
 * - 功法战技：`ability.heavy-slash`
 *
 * 双源分发：
 * - 官方构建挂载私有 HD CDN 清单且 CDN 正常时，自动优先返回高清 CDN 地址并登记同源回退映射；
 * - 开源构建或 CDN 故障/单图加载失败时，自动无缝回退至随前端发布的同源 48px `.webp`。
 */
const webpModules = typeof import.meta.env?.MODE === 'string'
  ? (import.meta.glob('../assets/items/*.webp', {
      eager: true,
      query: '?url',
      import: 'default',
    }) as Record<string, string>)
  : {}

const ICONS_BY_ITEM_ID = new Map<string, string>()

/** 按「去扩展名的文件名 = 资源 ID」把 glob 结果登记进映射。 */
function registerIconModules(modules: Record<string, string>): void {
  for (const [modulePath, url] of Object.entries(modules)) {
    const fileName = modulePath.slice(modulePath.lastIndexOf('/') + 1)
    ICONS_BY_ITEM_ID.set(fileName.replace(/\.webp$/i, ''), url)
  }
}

registerIconModules(webpModules)

// 金丹期沿用同类图元。秘籍与残卷取对应招式的同系列图，不改实体标识与词条。
const jindanIcons: Record<string, string> = {
  'item.universal-fragment': 'item.fragment.huangting-jing',
  'item.tianshu-qipei': 'item.cangwu-tianshu-crystal',
  'item.fabao-zijinhulu': 'item.dahuan-pill',
  'item.bihuo-yu': 'item.fire-feather',
  'item.fabao-bihuozhao': 'equipment.xuanji-shield',
  'item.cangming-yinsui': 'item.water-spirit-core',
  'item.zhaoying-sha': 'item.guling-sand',
  'item.fabao-sanshengjing': 'equipment.bagua-disk',
  'item.ningshuang-po': 'item.hanxuan-iron',
  'item.fabao-xuanbingzhu': 'item.dragon-pearl',
  'item.fabao-fantianyin': 'item.starfall-astral-core',
  'item.changming-yaosui': 'item.demon-core',
  'item.fabao-wanjianxia': 'equipment.wuyin-spirit-sword',
  'item.duanjie-tong': 'item.refined-iron',
  'item.fabao-dangmoling': 'equipment.huichun-bell',
  'item.fabao-shixuefan': 'equipment.tool-jiugong-flag',
  'item.chaosheng-zao': 'item.ningxue-grass',
  'item.huohuan-sha': 'item.chixiao-feather',
  'item.chenxing-jingsha': 'item.zhenling-sand',
  'item.jingxu-cao': 'item.wuling-grass',
  'item.zhenhai-xuantie': 'item.refined-hanxuan-iron',
  'item.rirong-cao': 'item.herb-essence',
  'item.dengxin-teng': 'item.qingming-wood',
  'item.ye-qingtong': 'item.dark-iron',
  'item.wuying-tai': 'item.spirit-pine-crystal',
  'item.rijing-sha': 'item.zixiao-thunder-crystal',
  'item.fusang-zhi': 'item.peach-wood',
  'item.chaowen-jia': 'item.black-croc-scale',
  'item.chitan-yu': 'item.fire-feather',
  'item.jinge-fen': 'item.cuiling-powder',
  'item.chenbei-shi': 'item.rock-fang',
  'item.duanlian-jin': 'item.refined-iron',
  'item.chihuo-sui': 'item.alchemy-flame',
  'item.jiaolei-zhu': 'item.dragon-pearl',
  'item.sisuo-tongfu': 'item.xuanyu-ore',
  'item.jinggu-yu': 'item.golden-ape-bone',
  'item.canque-haiyin': 'item.broken-spirit-core',
  'item.suijin-chi': 'item.beast-fang',
  'item.huhuo-xin': 'item.alchemy-flame',
  'item.qingtong-liaoya': 'item.sha-fang',
  'item.mo-ling': 'item.chixiao-feather',
  'item.yexun-ling': 'item.broken-blade',
  'item.jiri-zhusha': 'item.zhixue-powder',
  'item.wuying-wei': 'item.beast-bone',
  'item.xianri-hui': 'item.rock-fang',
  'item.xuanhai-yu': 'item.water-spirit-core',
  'item.buye-jinzhi': 'item.starfall-astral-core',
  'ability.fenchaoshi': 'ability.tide',
  'ability.huanchaojia': 'ability.gangqi-huti',
  'ability.weihaijue': 'ability.huoyan-fengbao',
  'ability.zhaohaijue': 'ability.qingping-melody',
  'ability.jieliuzhan': 'ability.jinghong',
  'ability.duanlangzhan': 'ability.zhanyu',
  'ability.zhuifengwulianzhan': 'ability.chain-strike',
  'ability.lipihuashan': 'ability.heavy-slash',
  'ability.wanjianguizong': 'ability.jinghong',
  'ability.guilanyin': 'ability.ganlu',
  'ability.chenbeizhang': 'ability.heavy-clouds',
  'ability.fuhai': 'ability.guixu',
  'ability.zhuyingjue': 'ability.shunshan',
  'ability.mingmuzhou': 'ability.cunshen-jue',
  'ability.sanhua': 'ability.huanxisha',
  'ability.liejiahou': 'ability.taunt',
  'ability.xuandengyin': 'ability.chengfeng-yuxu',
  'ability.zhaoyingya': 'ability.zhuiyue',
  'ability.fenshenjue': 'ability.fenxue-gong',
  'ability.tunri': 'ability.blazing-blast',
  'ability.jingxijing': 'ability.tuna-gong',
  'ability.zhenhaijing': 'ability.tiebu-shan',
  'ability.zhaoyejing': 'ability.huangting-jing',
  'ability.jingluo': 'ability.fuyue',
}
for (const [id, source] of Object.entries(jindanIcons)) {
  const pairs = [[id, source]]
  if (id.startsWith('ability.') && id !== 'ability.jingluo') {
    for (const prefix of ['item.tome.', 'item.fragment.']) {
      pairs.push([id.replace('ability.', prefix), source.replace('ability.', prefix)])
    }
  }
  for (const [key, from] of pairs) {
    const url = ICONS_BY_ITEM_ID.get(from)
    if (url && !ICONS_BY_ITEM_ID.has(key)) ICONS_BY_ITEM_ID.set(key, url)
  }
}

/**
 * 解析资源图标同源标清兜底地址（不经过 CDN）。
 */
export function resolveItemIconFallbackUrl(itemId?: string | null): string | undefined {
  if (!itemId) return undefined
  const key = itemId.trim()
  // 奇物暂借饰品占位；放入同名图标后自动优先使用原图。
  return ICONS_BY_ITEM_ID.get(key) ?? (key.startsWith('equipment.qiwu-') ? ICONS_BY_ITEM_ID.get('equipment.bibo-pendant') : undefined)
}

/**
 * 解析资源图标地址（CDN 正常时自动采用 HD 高清图，异常或开源部署时返回同源标清图）。
 * @param itemId 资源唯一 ID（物品 / 装备 / 功法，如 `item.qi-gathering-pill`、`ability.heavy-slash`）
 * @returns 图标 URL；该资源没有配备图片时返回 `undefined`，调用方需回退到文本渲染。
 */
export function resolveItemIconUrl(itemId?: string | null): string | undefined {
  if (!itemId) return undefined
  const key = itemId.trim()
  const localUrl = resolveItemIconFallbackUrl(key)
  if (!localUrl) return undefined
  return resolveCdnAssetUrl(`item:${key}`, localUrl) ?? localUrl
}

/** 该资源是否配有专用图标。 */
export function hasItemIcon(itemId?: string | null): boolean {
  return resolveItemIconFallbackUrl(itemId) !== undefined
}
