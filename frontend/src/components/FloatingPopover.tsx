import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { applyCdnImageFallback, isCdnAssetUrl } from '../game/cdnAssets'

import { formatChineseSplitNumber, formatNumber } from '../game/format'
import { getT } from '../i18n'
import { ValueText } from './ValueText'
export {
  computeSafeFloatingPosition,
  type FloatingPlacement,
  type FloatingGap,
  type PositionResult,
  type ComputeSafeFloatingPositionOptions,
} from './floatingPosition'
import {
  computeSafeFloatingPosition,
  type FloatingPlacement,
  type FloatingGap,
  type PositionResult,
} from './floatingPosition'
import { hasOpenEscPopover, isImeComposingKeyEvent, isTopEscPopover, popEscPopover, pushEscPopover } from './Modal'
export { hasOpenEscPopover }

/**
 * 气泡与菜单的修仙视觉色调
 */
export type FloatingTone = 'gold' | 'jade' | 'qi' | 'danger' | 'purple' | 'muted' | 'emerald' | 'cyan' | 'crimson' | 'slate' | 'amber'

/**
 * 气泡标准预设尺寸
 * - small: 240px (紧凑型，适合属性/简述)
 * - medium: 300px (标准型，适合装备/物品/技能/根基，视觉工整统一)
 * - large: 380px (宽阔型，适合战报/复杂对比/多列数据)
 * - auto: 自适应宽度 (根据内容自动收缩展开)
 */
export type FloatingSize = 'small' | 'medium' | 'large' | 'auto'

/**
 * 附属卡片定义（支持多气泡组合）
 */
export interface FloatingAsideCard {
  id?: string
  mark?: string
  title: string
  subtitle?: ReactNode
  tone?: FloatingTone
  lines?: readonly (string | ReactNode)[]
  content?: ReactNode
  /** 自定义内容卡片的预估条目行数（供双列高度均衡计算，避免被误判为 340px 重型面板） */
  estimatedRowCount?: number
  /** 是否以单行模式展示 (左侧标题，右侧具体数值) */
  isSingleRow?: boolean
}

/**
 * 通用数量详细副气泡构建工具
 * 标题：数量（或自定义）
 * 内容：具体数值（中文四位分段）
 * 结构：1 行展示
 */
function createQuantityAsideCard(
  quantity: number | bigint | string,
  title = getT()('common.quantity')
): FloatingAsideCard {
  return {
    id: 'quantity-aside-card',
    title,
    tone: 'gold',
    isSingleRow: true,
    lines: [formatChineseSplitNumber(quantity)],
  }
}

/**
 * 通用升级进度副气泡构建参数
 */
export interface ProgressAsideCardOptions {
  id?: string
  mark?: string
  title?: string
  level?: number
  currentExp: number
  maxExp: number
  maxed?: boolean
  maxedLabel?: string
  tone?: FloatingTone
  subLabel?: string
}

/**
 * 通用升级进度独立副气泡构建工具
 * 标题：升级进度（或自定义）
 * 徽记：参悟 / 技艺 等
 * 副标题：Lv.X (xx.x%) 或 已臻化境
 * 内容：当前进度数值与修仙渐变色进度条
 */
export function createProgressAsideCard(options: ProgressAsideCardOptions): FloatingAsideCard {
  const t = getT()
  const {
    id = 'progress-aside-card',
    mark,
    title = t('common.upgradeProgress'),
    level,
    currentExp,
    maxExp,
    maxed = false,
    maxedLabel = t('common.maxLevelReached'),
    tone = 'gold',
    subLabel,
  } = options

  const ratio = maxed
    ? 100
    : maxExp > 0
      ? Math.min(100, Math.max(0, (currentExp / maxExp) * 100))
      : 100

  const subtitle = subLabel ?? (maxed
    ? maxedLabel
    : level !== undefined
      ? `Lv.${level} (${ratio.toFixed(1)}%)`
      : `${ratio.toFixed(1)}%`)

  const lines = maxed
    ? [maxedLabel]
    : [
        t('common.currentProgress', {
          current: formatNumber(Math.floor(currentExp)),
          max: formatNumber(Math.floor(maxExp)),
        }),
      ]

  return {
    id,
    mark,
    title,
    subtitle,
    tone,
    lines,
    content: (
      <div className="daohua-floating-aside-progress" aria-hidden="true">
        <div
          className={`daohua-floating-aside-progress-fill compound-stat-progress-fill pill-tone--${tone}`}
          style={{ width: `${ratio}%` }}
        />
      </div>
    ),
  }
}

/**
 * 通用描述/说明独立副气泡构建参数
 */
export interface DescriptionAsideCardOptions {
  id?: string
  mark?: string
  title?: string
  subtitle?: string
  description?: ReactNode
  lines?: readonly (string | ReactNode)[]
  tone?: FloatingTone
  content?: ReactNode
}

/**
 * 通用描述/说明独立副气泡构建工具
 * 适用场景：在已有主卡片旁并排挂载独立的说明信息窗，对特定机制、规则或资质倾向进行独立解读。
 */
export function createDescriptionAsideCard(options: DescriptionAsideCardOptions): FloatingAsideCard {
  const t = getT()
  const {
    id = 'description-aside-card',
    mark,
    title = t('common.description'),
    subtitle,
    description,
    lines,
    tone = 'qi',
    content,
  } = options

  return {
    id,
    mark,
    title,
    subtitle,
    tone,
    lines,
    content: (
      <>
        {description && (
          <div className="daohua-floating-aside-desc">
            {typeof description === 'string' ? (
              <ValueText text={description} />
            ) : (
              description
            )}
          </div>
        )}
        {content}
      </>
    ),
  }
}

/**
 * 估算附属副卡片在当前修仙视觉规约下的排版高度与列偏好
 */
function estimateAsideCardMetrics(card: FloatingAsideCard): { height: number; preferLeft: boolean } {
  // 1. 数量单行副卡片：标的本体直接数量属性，高度极低（约 38px），天然偏好吸附主卡下方
  if (card.isSingleRow || card.id === 'quantity-aside-card') {
    return { height: 38, preferLeft: true }
  }

  // 2. 坊市市场行情：标的交易属性，高度相对紧凑且结构规整（约 150-170px），天然契合左列主卡片下方
  if (card.id?.startsWith('aside-market-')) {
    return { height: 160, preferLeft: true }
  }

  // 2b. 物品获取途径来源副气泡：高度适中（约 140-180px），结构紧凑
  if (card.id?.startsWith('aside-item-sources-')) {
    return { height: 160, preferLeft: false }
  }

  // 3. 升级进度卡（含进度条）
  if (card.id?.includes('progress')) {
    return { height: 110, preferLeft: false }
  }

  // 4. 描述说明卡（如六维资质倾向说明）
  if (card.id?.includes('description')) {
    return { height: 120, preferLeft: false }
  }

  // 5. 显式声明条目行数的加成/状态副卡片（如 BonusAsideList）：按真实行数估算，避免多状态特质/功法第二张卡误拆至主卡下方
  if (typeof card.estimatedRowCount === 'number') {
    return { height: 50 + card.estimatedRowCount * 26, preferLeft: false }
  }

  // 6. 功法战技参悟 / 雷达图等重型技能面板：高度通常在 300-360px，强烈偏好右列
  if (card.id?.startsWith('aside-manual-') || card.content) {
    return { height: 340, preferLeft: false }
  }

  // 7. 普通加成/词缀副卡片按 lines 行数估算：head (约 34px) + lines * 24px + padding (16px)
  const linesCount = card.lines?.length ?? 0
  const estimated = 50 + linesCount * 24
  return { height: estimated, preferLeft: false }
}

/**
 * 附属卡片双列高度均衡与多模块堆叠分发算法
 *
 * 当副卡片 >= 2 张时，将副卡片均衡分配到左列（主卡下方）与右列，
 * 避免右侧单列无节制下垂（突破屏幕底部安全边界），充分利用主卡片下方的闲置空间。
 */
export function balanceAsideColumns(
  asideCards: readonly FloatingAsideCard[],
  size: FloatingSize = 'medium',
  maxColumnHeight = 650
): { leftAsides: FloatingAsideCard[]; rightAsides: FloatingAsideCard[] } {
  if (asideCards.length <= 1) {
    return { leftAsides: [], rightAsides: [...asideCards] }
  }

  const baseMainHeight =
    size === 'small' ? 220 : size === 'large' ? 380 : size === 'auto' ? 240 : 300

  const leftAsides: FloatingAsideCard[] = []
  const rightAsides: FloatingAsideCard[] = []

  let leftH = baseMainHeight
  let rightH = 0

  for (const card of asideCards) {
    const { height, preferLeft } = estimateAsideCardMetrics(card)

    // 若具备明确偏好左列（如数量、坊市价格），且加入后左列未超过安全高度上限，或当前左列比右列低
    if (preferLeft) {
      if (leftH + height <= maxColumnHeight || leftH < rightH) {
        leftAsides.push(card)
        leftH += height + 8
        continue
      }
    }

    // 常规卡片：若左列比右列矮，且放入左列不会突破安全高度，贪心放入左列填补空隙
    if (leftH + height <= maxColumnHeight && leftH < rightH) {
      leftAsides.push(card)
      leftH += height + 8
    } else {
      rightAsides.push(card)
      rightH += height + 8
    }
  }

  // 兜底保护：若所有副卡都被塞入了左列导致右列为空，但副卡有 >= 2 张，将最后一张移至右列保持双列对称感
  if (rightAsides.length === 0 && leftAsides.length >= 2) {
    const moved = leftAsides.pop()
    if (moved) {
      rightAsides.push(moved)
    }
  }

  return { leftAsides, rightAsides }
}

/**
 * 同步浮层内复合属性加成行的单行/行内折行态：
 * 单行放得下时保留经典「左标签 + 右数值」两端对齐；
 * 仅当内容超出卡片可用宽度时挂载 `is-wrapped-inline`，切换为内联文本流——
 * 首行紧跟在胶囊标题后展示，仅超出右边界的部分折至下一行并与标题左对齐。
 */
function syncWrappedBonusLabels(floatingEl: HTMLElement, force = false): void {
  const labels = floatingEl.querySelectorAll<HTMLElement>(
    '.daohua-bonus-aside-list .compound-bonus-label, .daohua-floating-card-line-item .compound-bonus-label, .daohua-floating-aside-lines .compound-bonus-label'
  )
  if (labels.length === 0) return

  // 仅对首次挂载、文本变化或容器宽度变化的行重新测量，避免高频心跳重渲染时无意义重排
  const targets: HTMLElement[] = []
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]
    const containerW = label.parentElement?.clientWidth ?? label.clientWidth
    const sig = `${containerW}:${label.textContent ?? ''}`
    if (force || label.dataset.wrapSig !== sig) {
      label.dataset.wrapSig = sig
      targets.push(label)
    }
  }
  if (targets.length === 0) return

  // 先读完各行容器宽度再统一切换样式，避免每行强制同步一次布局。
  for (const label of targets) label.classList.remove('is-wrapped-inline')

  // 批量测量每行在未折行态下的自然宽度是否超出可用宽度
  const overflowing: HTMLElement[] = []
  for (let i = 0; i < targets.length; i++) {
    const label = targets[i]
    if (label.clientWidth > 0 && label.scrollWidth > label.clientWidth + 1) {
      overflowing.push(label)
    }
  }

  for (let i = 0; i < overflowing.length; i++) {
    overflowing[i].classList.add('is-wrapped-inline')
  }
}

/**
 * 检查当前是否偏好触屏/点击交互（移动端或无 hover 能力的设备）
 */
function isTouchPointerDevice(): boolean {
  if (typeof window === 'undefined') return false
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(pointer: coarse), (hover: none)').matches
  }
  return 'ontouchstart' in window || navigator.maxTouchPoints > 0
}


/**
 * 获取或创建专用的全局 Floating Portal 容器，确保 z-index 并在任何界面顶层
 */
let floatingPortalRoot: HTMLElement | null = null

function getOrCreateFloatingPortalRoot(): HTMLElement {
  if (typeof document === 'undefined') return null as unknown as HTMLElement
  const targetHost =
    document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : document.body
  if (!floatingPortalRoot || !floatingPortalRoot.isConnected) {
    let existing = document.getElementById('daohua-floating-root')
    if (!existing) {
      existing = document.createElement('div')
      existing.id = 'daohua-floating-root'
      existing.className = 'daohua-floating-portal-root'
      targetHost.appendChild(existing)
    }
    floatingPortalRoot = existing
  }
  if (floatingPortalRoot.parentElement !== targetHost) {
    targetHost.appendChild(floatingPortalRoot)
  }
  return floatingPortalRoot
}

// 上下文：支持嵌套浮层与关闭传递
interface FloatingContextValue {
  close: () => void
}

const FloatingContext = createContext<FloatingContextValue | null>(null)

/** 供浮层内容（如 FloatingMenuItem）读取的关闭句柄；不在浮层内渲染时返回 null */
export function useFloatingContext(): FloatingContextValue | null {
  return useContext(FloatingContext)
}

/**
 * 通用 FloatingPopover 属性定义
 */
export interface FloatingPopoverProps {
  /** 触发元素，支持 JSX 或渲染函数 (props: { isOpen, toggle }) */
  children: ReactNode | ((props: { isOpen: boolean; toggle: () => void }) => ReactNode)
  /** 浮层内容，支持 JSX 或渲染函数 (props: { close }) */
  content: ReactNode | ((props: { close: () => void }) => ReactNode)
  /** 触发方式：hover (桌面端默认带延时), click, 或 manual (受控模式) */
  trigger?: 'hover' | 'click' | 'manual'
  /** 优选悬浮方向，默认 'bottom' */
  placement?: FloatingPlacement
  /** 悬浮卡片预设标准尺寸，默认 'medium' (固定 300px 规整宽度) */
  size?: FloatingSize
  /** 自定义精确宽度 (支持 number 如 320，或 string 如 '340px') */
  width?: number | string
  /** 悬浮窗与触发器间隙，支持单一数值或按方位配置 { top, bottom, left, right }，默认 8px */
  gap?: FloatingGap
  /** 视口内安全边距，默认 10px */
  padding?: number
  /** hover 展开延时 (ms)，默认 80ms */
  openDelay?: number
  /** hover 关闭延时 (ms)，默认 120ms */
  closeDelay?: number
  /** 浮层额外 CSS 类名 */
  className?: string
  /** 触发器包裹层额外 CSS 类名 */
  triggerClassName?: string
  /** 点击触发器的可访问名称。 */
  triggerLabel?: string
  /** 触发器标签类型，默认 'span' */
  triggerAs?: 'span' | 'div' | 'button'
  /** 是否启用 display: contents，使包裹层对父级 flex/grid 布局完全透明 */
  displayContents?: boolean
  /** 是否支持内部操作。纯提示默认点击穿透，超长提示可滑动、轻触收起。 */
  interactive?: boolean
  /** 是否阻止触发器点击事件冒泡，默认 false（绝不吞掉业务点击事件） */
  stopClickPropagation?: boolean
  /** 是否禁用 */
  disabled?: boolean
  /** 受控状态：是否展开 */
  open?: boolean
  /** 受控状态变化回调 */
  onOpenChange?: (open: boolean) => void
  /** 是否在点击浮层内部时自动关闭，默认 false */
  closeOnContentClick?: boolean
  /** 是否在按 Escape 时关闭，默认 true */
  closeOnEsc?: boolean
  /** 自定义样式 */
  style?: CSSProperties
  /** tabIndex */
  tabIndex?: number
  /** 附属气泡列表（支持多气泡同时显示组合，支持数组或惰性计算函数） */
  asideCards?: readonly FloatingAsideCard[] | (() => readonly FloatingAsideCard[])
  /** 可选关联数值：若提供，自动生成独立的数量详细副气泡（标题：数量，内容：具体数值） */
  quantity?: number | bigint | string
  /** 数量副气泡标题，默认取 i18n 词条 common.quantity */
  quantityTitle?: string
  /** 触发器右键（contextmenu）回调：供「右键直接使用」等快捷交互挂载，回调内自行 preventDefault；
      仅桌面端生效——触屏端长按（原生 contextmenu）由组件统一改为展示本触发器 hover 详情气泡，不转发业务回调 */
  onContextMenu?: (e: React.MouseEvent) => void
  /** 实际落位变化回调：每次重定位产出 actualPlacement（含上下翻转结果）时同步通知，
      供宿主侧按悬浮卡真实方向避让附件元素（如瓦片框外条件按钮） */
  onPlacementChange?: (placement: FloatingPlacement) => void
  /** 上下落位时优先缩进锚点一侧，避免盖住另一侧的独立操作 */
  fitAnchorSide?: boolean
  /** 外部锚点元素：提供后浮层以该元素为锚点做定位、判外点击排除与滚动跟随
      （manual 受控模式下让待选列表等浮层贴靠任意槽位元素）；缺省用自身触发器 */
  anchorEl?: HTMLElement | null
}

/**
 * 外部命令式控制句柄定义
 */
export interface FloatingPopoverHandle {
  /** 打开浮层 */
  open: () => void
  /** 关闭浮层 */
  close: () => void
  /** 切换开闭 */
  toggle: () => void
  /** 当前是否处于展开状态 */
  isOpen: boolean
}

/**
 * 通用修仙风悬浮气泡/菜单核心组件 (FloatingPopover)
 *
 * 核心机制与特性：
 * 1. 独立 Portal 挂载：通过全局专用 #daohua-floating-root 挂载到 body，避免受父级 overflow: hidden 裁剪与 z-index 层叠上下文限制；
 * 2. 视口边缘避让 (Safe Viewport Clamping)：自动进行上下/左右翻转检测并严格夹持在安全可视区域内；
 * 3. 触屏/鼠标双模适配：桌面端默认带防抖延时 hover 打开；移动端/触控设备自动切为轻量点击展示；
 * 4. 普通悬停提示穿透背景点击，超长提示按整组滚动，点外部关闭；
 * 5. 多气泡组合排布：支持主卡片 + 附属气泡群 (asideCards) 以及数量副气泡 (createQuantityAsideCard) 联动展示。
 */
const DISMISS_HOVER_POPOVERS_EVENT = 'daohua:dismiss-hover-popovers'
let lastInteractivePopoverOpenedAt = 0

/** 从悬停操作切到交互浮层或弹窗时，收起当前说明并阻止延时重开。 */
export function dismissHoverPopovers() {
  lastInteractivePopoverOpenedAt = Date.now()
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DISMISS_HOVER_POPOVERS_EVENT))
}

export const FloatingPopover = React.forwardRef<FloatingPopoverHandle, FloatingPopoverProps>(
  function FloatingPopover(
    {
      children,
      content,
      trigger = 'hover',
      placement = 'bottom',
      size = 'medium',
      width,
      gap = 8,
      padding = 10,
      openDelay = 80,
      closeDelay = 120,
      className = '',
      triggerClassName = '',
      triggerAs = 'span',
      displayContents = false,
      interactive = true,
      stopClickPropagation = false,
      triggerLabel,
      disabled = false,
      open: controlledOpen,
      onOpenChange,
      closeOnContentClick = false,
      closeOnEsc = true,
      style,
      tabIndex,
      asideCards,
      quantity,
      quantityTitle,
      onContextMenu,
      onPlacementChange,
      fitAnchorSide,
      anchorEl,
    },
    ref
  ) {
    const isControlled = controlledOpen !== undefined
    const [internalOpen, setInternalOpen] = useState(false)
    const rawOpen = isControlled ? controlledOpen : internalOpen
    const isOpen = !disabled && rawOpen

    const id = useId()
    const anchorRef = useRef<HTMLElement>(null)
    const floatingRef = useRef<HTMLDivElement>(null)
    const openTimerRef = useRef<number | null>(null)
    const closeTimerRef = useRef<number | null>(null)
    const repositionRafRef = useRef<number | null>(null)
    const longPressTimerRef = useRef<number | null>(null)
    const touchStartPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
    const isLongPressActiveRef = useRef(false)
    const suppressClickUntilRef = useRef(0)

    const onOpenChangeRef = useRef(onOpenChange)
    onOpenChangeRef.current = onOpenChange
    const lastPlacementRef = useRef<FloatingPlacement | null>(null)
    const onPlacementChangeRef = useRef(onPlacementChange)
    onPlacementChangeRef.current = onPlacementChange

    // 初始坐标先放到屏幕外：浮层挂载后由 useLayoutEffect 立即完成首次测量定位，避免在 (0,0) 闪一帧。
    const [pos, setPos] = useState<PositionResult>({
      left: -9999,
      top: -9999,
      actualPlacement: placement,
      scale: 1,
    })
    const preview = !interactive && trigger === 'hover'
    const scrollablePreview = preview && pos.scrollHeightLimit !== undefined

    const setOpen = useCallback(
      (nextOpen: boolean) => {
        if (disabled && nextOpen) return
        if (openTimerRef.current) {
          window.clearTimeout(openTimerRef.current)
          openTimerRef.current = null
        }
        if (closeTimerRef.current) {
          window.clearTimeout(closeTimerRef.current)
          closeTimerRef.current = null
        }
        if (!isControlled) {
          setInternalOpen(nextOpen)
        }
        onOpenChangeRef.current?.(nextOpen)
      },
      [disabled, isControlled]
    )

    useEffect(() => {
      if (!disabled) return
      if (openTimerRef.current) {
        window.clearTimeout(openTimerRef.current)
        openTimerRef.current = null
      }
      if (closeTimerRef.current) {
        window.clearTimeout(closeTimerRef.current)
        closeTimerRef.current = null
      }
      if (longPressTimerRef.current) {
        window.clearTimeout(longPressTimerRef.current)
        longPressTimerRef.current = null
      }
      if (rawOpen) {
        if (!isControlled) {
          setInternalOpen(false)
        }
        onOpenChangeRef.current?.(false)
      }
    }, [disabled, isControlled, rawOpen])

    const handleOpen = useCallback(() => {
      if (disabled) return
      if (trigger === 'hover' && Date.now() - lastInteractivePopoverOpenedAt < 250) return
      if (openTimerRef.current) window.clearTimeout(openTimerRef.current)
      if (closeTimerRef.current) {
        window.clearTimeout(closeTimerRef.current)
        closeTimerRef.current = null
      }
      if (openDelay <= 0) {
        setOpen(true)
      } else {
        openTimerRef.current = window.setTimeout(() => {
          if (trigger === 'hover' && Date.now() - lastInteractivePopoverOpenedAt < 250) return
          setOpen(true)
        }, openDelay)
      }
    }, [disabled, openDelay, setOpen, trigger])

    const handleClose = useCallback(() => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current)
      if (openTimerRef.current) {
        window.clearTimeout(openTimerRef.current)
        openTimerRef.current = null
      }
      if (closeDelay <= 0) {
        setOpen(false)
      } else {
        closeTimerRef.current = window.setTimeout(() => {
          setOpen(false)
        }, closeDelay)
      }
    }, [closeDelay, setOpen])

    const handleToggle = useCallback(() => {
      if (disabled) return
      if (isOpen) {
        setOpen(false)
      } else {
        setOpen(true)
      }
    }, [disabled, isOpen, setOpen])

    useImperativeHandle(
      ref,
      () => ({
        open: () => setOpen(true),
        close: () => setOpen(false),
        toggle: handleToggle,
        isOpen,
      }),
      [handleToggle, isOpen, setOpen]
    )

    const getEffectiveAnchorElement = useCallback((): HTMLElement | null => {
      if (anchorEl) return anchorEl
      if (!anchorRef.current) return null
      let current: HTMLElement = anchorRef.current
      // 穿透一层或多层 display: contents 包裹容器，确保锚点定位取到真实渲染盒
      let depth = 0
      while (depth < 4 && current.firstElementChild instanceof HTMLElement) {
        const rect = current.getBoundingClientRect()
        const isContents = current.classList.contains('daohua-floating-trigger--contents')
        if ((displayContents && depth === 0) || isContents || rect.width === 0 || rect.height === 0) {
          current = current.firstElementChild
          depth += 1
          continue
        }
        break
      }
      return current
    }, [anchorEl, displayContents])

    // 精确重新计算并更新位置
    const updatePosition = useCallback(() => {
      if (!isOpen || !anchorRef.current || !floatingRef.current) return
      const targetAnchor = getEffectiveAnchorElement()
      if (!targetAnchor) return
      // 锚点已被 React 重挂载/移除时直接关闭：沿用游离矩形会把浮层夹到视口角隅，
      // 表现为无征兆地跳到角落。
      if (!targetAnchor.isConnected) {
        setOpen(false)
        return
      }
      const anchorRect = targetAnchor.getBoundingClientRect()
      // 浮层尺寸必须取未变换布局尺寸：入场动画 scale(0.96→1) 会污染
      // getBoundingClientRect，首次定位按缩小态算出的坐标要等下一次重测量
      // （滚动/ResizeObserver/resize 触发）才跳回正确位置——即"打开一秒后突然移动"。
      const floatingEl = floatingRef.current
      // 纯提示中的主副卡合用一条滚动轴。已限高时也要用内容的实际高度重算，
      // 否则测量会在“已裁切的高度”和“自然高度”之间来回跳动。
      const floatingSize = {
        width: floatingEl.offsetWidth,
        height: preview ? floatingEl.scrollHeight : floatingEl.offsetHeight,
      }
      const result = computeSafeFloatingPosition(anchorRect, floatingSize, placement, {
        gap,
        padding,
        fitAnchorSide,
        minScale: preview && !fitAnchorSide ? 0.8 : undefined,
      })
      setPos((prev) => {
        if (
          prev.left === result.left &&
          prev.top === result.top &&
          prev.actualPlacement === result.actualPlacement &&
          prev.scale === result.scale &&
          prev.scrollHeightLimit === result.scrollHeightLimit
        ) {
          return prev
        }
        return result
      })
      if (lastPlacementRef.current !== result.actualPlacement) {
        lastPlacementRef.current = result.actualPlacement
        onPlacementChangeRef.current?.(result.actualPlacement)
      }
    }, [fitAnchorSide, gap, getEffectiveAnchorElement, isOpen, padding, placement, preview, setOpen])

    useLayoutEffect(() => {
      if (isOpen) {
        if (floatingRef.current) {
          syncWrappedBonusLabels(floatingRef.current)
        }
        updatePosition()
      }
    }, [asideCards, content, isOpen, quantity, updatePosition])

    // 监听视口变化、滚动、手势滑动和浮层大小变动
    useEffect(() => {
      if (!isOpen) return undefined

      const handleReposition = () => {
        if (floatingRef.current) {
          syncWrappedBonusLabels(floatingRef.current, true)
        }
        updatePosition()
      }

      // 滚动与手势处理：
      // 1. 只响应「包含锚点的滚动容器」的 scroll（文档/窗口滚动时 target=document，
      //    document.contains(anchor) 同样成立）。其他面板自滚——例如底部日志
      //    append 后自动 scrollTop 到底、侧栏滚动——与锚点无关，必须忽略，
      //    否则会误关已打开的气泡，造成类似全局刷新的联动；
      // 2. 非交互 hover 气泡（tooltip 语义）：锚点所在容器滚动即收起，等同原生
      //    title 提示。否则每个 scroll 事件都同步 getBoundingClientRect +
      //    React 重渲染整个气泡子树 + backdrop-filter 重绘背景，
      //    密集列表（坊市网格）悬停滚动必卡。滚动停稳后悬停会重新弹出；
      // 3. click / interactive 浮层跟随锚点重定位，但用 rAF 节流——
      //    一帧最多测量一次，scroll 高频事件不再逐事件重渲染。
      const handleScrollOrTouchMove = (event: Event) => {
        if (event.type === 'scroll') {
          const target = event.target
          const anchor = anchorEl ?? anchorRef.current
          if (!(target instanceof Node) || !anchor || !target.contains(anchor)) {
            return
          }
          if (trigger === 'hover' && !interactive) {
            setOpen(false)
            return
          }
        } else if (isTouchPointerDevice() && trigger === 'hover') {
          if (event.target instanceof Node && floatingRef.current?.contains(event.target)) return
          // 触屏滑动页面时平滑收起提示，防止遮挡正在滚动的视线
          setOpen(false)
          return
        }
        if (repositionRafRef.current === null) {
          repositionRafRef.current = window.requestAnimationFrame(() => {
            repositionRafRef.current = null
            updatePosition()
          })
        }
      }

      window.addEventListener('resize', handleReposition)
      window.addEventListener('scroll', handleScrollOrTouchMove, true)
      window.addEventListener('touchmove', handleScrollOrTouchMove, { passive: true })

      let resizeObserver: ResizeObserver | null = null
      if (typeof ResizeObserver !== 'undefined' && floatingRef.current) {
        resizeObserver = new ResizeObserver(() => {
          if (repositionRafRef.current === null) {
            repositionRafRef.current = window.requestAnimationFrame(() => {
              repositionRafRef.current = null
              if (floatingRef.current) {
                syncWrappedBonusLabels(floatingRef.current)
              }
              updatePosition()
            })
          }
        })
        resizeObserver.observe(floatingRef.current)
        // 超长卡组的外层尺寸固定，内部图标加载、内容增减只会改变列高。
        if (preview) {
          for (const column of floatingRef.current.children) resizeObserver.observe(column)
        }
        const targetAnchor = getEffectiveAnchorElement()
        if (targetAnchor) {
          resizeObserver.observe(targetAnchor)
        }
      }

      return () => {
        window.removeEventListener('resize', handleReposition)
        window.removeEventListener('scroll', handleScrollOrTouchMove, true)
        window.removeEventListener('touchmove', handleScrollOrTouchMove)
        if (repositionRafRef.current !== null) {
          window.cancelAnimationFrame(repositionRafRef.current)
          repositionRafRef.current = null
        }
        resizeObserver?.disconnect()
      }
    }, [anchorEl, isOpen, setOpen, trigger, interactive, preview, updatePosition])

    // 仅在非 hover 浮层真正进入展开态时收起已有悬停气泡，避免父组件高频重渲染反复误关内部子说明卡
    useEffect(() => {
      if (!isOpen || trigger === 'hover') return
      dismissHoverPopovers()
    }, [isOpen, trigger])

    // 处理全局点击空白处关闭 (Outside PointerDown / Click) 以及 Escape 键关闭
    // 采用非侵入式被动关闭，绝对不拦截用户对其他按钮的点击
    useEffect(() => {
      if (!isOpen) return undefined
      const escToken = closeOnEsc ? pushEscPopover() : null

      const handlePointerDownOutside = (event: PointerEvent | MouseEvent) => {
        const target = event.target as Node | null
        if (!target) return
        // 操作提醒不是一次新的选择，关闭提醒不应同时关闭正在使用的选择器。
        if (target instanceof Element && target.closest('.floating-hint')) return
        if (
          anchorRef.current?.contains(target)
          || anchorEl?.contains(target)
          || floatingRef.current?.contains(target)
        ) {
          return
        }
        // 静默关闭气泡，不阻止任何原生事件传递
        setOpen(false)
      }

      const handleKeyDown = (event: KeyboardEvent) => {
        if (closeOnEsc && event.key === 'Escape') {
          if (isImeComposingKeyEvent(event)) {
            return
          }
          if (escToken && !isTopEscPopover(escToken)) {
            return
          }
          event.preventDefault()
          // 仅最内层栈顶浮层消费掉 Esc，立即阻断同级捕获监听与后续模态窗监听，杜绝内外双关。
          event.stopPropagation()
          event.stopImmediatePropagation()
          setOpen(false)
        }
      }
      const handleDismissHover = () => {
        if (trigger === 'hover') setOpen(false)
      }

      document.addEventListener('pointerdown', handlePointerDownOutside, true)
      document.addEventListener('keydown', handleKeyDown, true)
      if (trigger === 'hover' && typeof window !== 'undefined') {
        window.addEventListener(DISMISS_HOVER_POPOVERS_EVENT, handleDismissHover)
      }

      return () => {
        popEscPopover(escToken)
        document.removeEventListener('pointerdown', handlePointerDownOutside, true)
        document.removeEventListener('keydown', handleKeyDown, true)
        if (trigger === 'hover' && typeof window !== 'undefined') {
          window.removeEventListener(DISMISS_HOVER_POPOVERS_EVENT, handleDismissHover)
        }
      }
    }, [anchorEl, closeOnEsc, isOpen, setOpen, trigger])

    // 清理定时器
    useEffect(() => {
      return () => {
        if (openTimerRef.current) window.clearTimeout(openTimerRef.current)
        if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current)
        if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current)
      }
    }, [])

    // 长按展开的可滚动浮层可能覆盖原触点，松手时浏览器会把模拟点击发给 Portal 内的新元素。
    // 两处共用 React 捕获阶段，避免触发购买或立即关卡，也不为每个背包格挂原生点击监听。
    const resetLongPressClick = () => {
      isLongPressActiveRef.current = false
      suppressClickUntilRef.current = 0
    }
    const handleCaptureClick = (e: React.MouseEvent) => {
      if (!isLongPressActiveRef.current && (!suppressClickUntilRef.current || Date.now() >= suppressClickUntilRef.current)) return
      if (e.detail === 0) return
      resetLongPressClick()
      e.preventDefault()
      e.stopPropagation()
      e.nativeEvent.stopImmediatePropagation()
    }

    // 交互事件处理：智能兼容 Touch / Mouse，绝不破坏业务点击
    const handleTriggerMouseEnter = () => {
      if (trigger === 'hover' && !isTouchPointerDevice()) {
        handleOpen()
      }
    }

    const handleTriggerMouseLeave = () => {
      if (trigger === 'hover' && !isTouchPointerDevice()) {
        handleClose()
      }
    }

    const clearLongPress = useCallback(() => {
      if (longPressTimerRef.current) {
        window.clearTimeout(longPressTimerRef.current)
        longPressTimerRef.current = null
      }
    }, [])

    const handleTriggerPointerDown = (e: React.PointerEvent) => {
      if (disabled) return
      resetLongPressClick()
      // 仅对触屏输入启动长按检测，鼠标输入保留桌面原生 hover 语义
      if (e.pointerType !== 'touch') return
      if (trigger !== 'hover') return

      touchStartPosRef.current = { x: e.clientX, y: e.clientY }
      clearLongPress()

      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null
        isLongPressActiveRef.current = true
        handleOpen()
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          try {
            navigator.vibrate(15)
          } catch {
            // 静默忽略宿主不支持或禁用的振动
          }
        }
      }, 350)
    }

    const handleTriggerPointerMove = (e: React.PointerEvent) => {
      if (e.pointerType !== 'touch') return
      if (!longPressTimerRef.current) return
      const dx = e.clientX - touchStartPosRef.current.x
      const dy = e.clientY - touchStartPosRef.current.y
      // 容差滑动 > 10px 判定为玩家在滚动列表或滑动屏幕，立即取消长按检测
      if (dx * dx + dy * dy > 100) {
        clearLongPress()
      }
    }

    const handleTriggerPointerUp = (e: React.PointerEvent) => {
      if (e.pointerType !== 'touch') return
      clearLongPress()
      if (isLongPressActiveRef.current) {
        // 从松手开始计时，长时间按住也只抑制本手势派生的点击。
        isLongPressActiveRef.current = false
        suppressClickUntilRef.current = Date.now() + 600
        e.preventDefault()
      }
    }

    const handleTriggerPointerCancel = (e: React.PointerEvent) => {
      if (e.pointerType !== 'touch') return
      clearLongPress()
      resetLongPressClick()
    }

    const handleTriggerClick = (e: React.MouseEvent) => {
      if (disabled) return
      if (stopClickPropagation) {
        e.stopPropagation()
      }
      if (trigger === 'click') {
        handleToggle()
      } else if (isTouchPointerDevice()) {
        // 触屏模式下，如果触发器没有被其他更深层按钮处理，做轻量展示切换，不阻止默认动作与冒泡。
        // 两种场景跳过本次轻量弹出，避免 hover 详情气泡与业务浮层叠层：
        // 1. 点击落在触发器内部的交互控件（按钮/链接/输入框等）上——业务操作优先；
        // 2. 触发器嵌套在另一个 click 触发的浮层内（如背包物品行：外菜单内详情气泡）——
        //    本次点击即将冒泡打开外层菜单，气泡跟着弹出会压在菜单上。
        const target = e.target as HTMLElement | null
        const self = e.currentTarget as HTMLElement
        if (target && target !== self && target.closest('button, a, input, select, textarea, [role="button"], [role="menuitem"]')) {
          return
        }
        if (self.parentElement?.closest('[data-floating-trigger="click"]')) {
          return
        }
        handleToggle()
      }
    }

    const handleTriggerContextMenu = (e: React.MouseEvent) => {
      if (isTouchPointerDevice()) {
        // 触屏端长按（浏览器原生派发 contextmenu）统一改为展示本触发器的 hover 详情气泡：
        // 屏蔽系统右键/长按菜单，并阻断冒泡防止外层业务右键回调（如背包格「快捷使用」）被长按误触发
        e.preventDefault()
        e.stopPropagation()
        if (trigger === 'hover') {
          handleOpen()
        }
        return
      }
      onContextMenu?.(e)
    }

    const handleFloatingMouseEnter = () => {
      if ((interactive || scrollablePreview) && trigger === 'hover' && !isTouchPointerDevice()) {
        if (closeTimerRef.current) {
          window.clearTimeout(closeTimerRef.current)
          closeTimerRef.current = null
        }
      }
    }

    const handleFloatingMouseLeave = () => {
      if ((interactive || scrollablePreview) && trigger === 'hover' && !isTouchPointerDevice()) {
        handleClose()
      }
    }

    const handleFloatingContentClick = (e: React.MouseEvent) => {
      if (closeOnContentClick || scrollablePreview) {
        setOpen(false)
      }
      if (interactive || scrollablePreview) {
        e.stopPropagation()
      }
    }

    const triggerContent = typeof children === 'function'
      ? children({ isOpen, toggle: handleToggle })
      : children

    const handleTriggerKeyDown = (e: React.KeyboardEvent) => {
      if (disabled || trigger !== 'click' || triggerAs === 'button') return
      if (e.key !== 'Enter' && e.key !== ' ') return
      const target = e.target as HTMLElement | null
      if (
        target
        && target !== e.currentTarget
        && target.closest('button, a, input, select, textarea, [role="menuitem"]')
      ) {
        return
      }
      e.preventDefault()
      if (stopClickPropagation) e.stopPropagation()
      handleToggle()
    }

    const triggerProps = {
      'aria-label': triggerLabel,
      'aria-controls': isOpen ? id : undefined,
      'aria-expanded': isOpen,
      'aria-haspopup': 'dialog' as const,
      className: `daohua-floating-trigger ${displayContents ? 'daohua-floating-trigger--contents' : ''} ${triggerClassName}`.trim(),
      'data-floating-trigger': trigger,
      'data-floating-placement': fitAnchorSide ? pos.actualPlacement : undefined,
      onClick: handleTriggerClick,
      onClickCapture: trigger === 'hover' ? handleCaptureClick : undefined,
      onContextMenu: handleTriggerContextMenu,
      onKeyDown: handleTriggerKeyDown,
      onMouseEnter: handleTriggerMouseEnter,
      onMouseLeave: handleTriggerMouseLeave,
      onPointerCancel: handleTriggerPointerCancel,
      onPointerDown: handleTriggerPointerDown,
      onPointerMove: handleTriggerPointerMove,
      onPointerUp: handleTriggerPointerUp,
      tabIndex,
    }

    // triggerAs="button" 必须显式声明 type="button"，避免位于 <form> 内时按默认 submit 行为误触表单提交
    const triggerElement = triggerAs === 'button' ? (
      <button {...triggerProps} disabled={disabled} ref={anchorRef as RefObject<HTMLButtonElement>} type="button">
        {triggerContent}
      </button>
    ) : triggerAs === 'div' ? (
      <div {...triggerProps} ref={anchorRef as RefObject<HTMLDivElement>}>
        {triggerContent}
      </div>
    ) : (
      <span {...triggerProps} ref={anchorRef as RefObject<HTMLSpanElement>}>
        {triggerContent}
      </span>
    )

    const portalRoot = isOpen && typeof document !== 'undefined' ? getOrCreateFloatingPortalRoot() : null

    useEffect(() => {
      if (!isOpen || typeof document === 'undefined') return undefined
      const syncFullscreenHost = () => {
        getOrCreateFloatingPortalRoot()
      }
      document.addEventListener('fullscreenchange', syncFullscreenHost)
      return () => document.removeEventListener('fullscreenchange', syncFullscreenHost)
    }, [isOpen])

    let floatingElement: ReactNode = null

    // 仅在浮层实际展开且挂载节点存在时，才进行内容求值、附属卡片构建与 Portal 挂载（彻底懒求值）
    if (isOpen && portalRoot) {
      const resolvedAsideCards = typeof asideCards === 'function' ? asideCards() : asideCards
      const mergedAsideCards: FloatingAsideCard[] = resolvedAsideCards ? [...resolvedAsideCards] : []
      if (quantity !== undefined) {
        mergedAsideCards.unshift(createQuantityAsideCard(quantity, quantityTitle))
      }
      const hasAside = mergedAsideCards.length > 0

      // 双列高度均衡分发计算：当附属卡片 >= 2 时自动将适合的副卡均衡分发至左列主卡下方
      const { leftAsides, rightAsides } = balanceAsideColumns(mergedAsideCards, size)

      const renderedContentNode =
        typeof content === 'function' ? content({ close: () => setOpen(false) }) : content

      const customCardStyle: CSSProperties = {}
      if (width !== undefined) {
        customCardStyle.width = typeof width === 'number' ? `${width}px` : width
      }

      const renderAsideCardNode = (aside: FloatingAsideCard, key: string, inMainColumn = false) => (
        <div
          className={`daohua-floating-card daohua-floating-aside-card daohua-floating-aside-card--${
            aside.tone ?? 'gold'
          }${inMainColumn ? ' daohua-floating-aside-card--in-main' : ''}`}
          data-aside-id={aside.id}
          key={key}
        >
          <span className="daohua-floating-corner daohua-floating-corner--tl" />
          <span className="daohua-floating-corner daohua-floating-corner--tr" />
          <span className="daohua-floating-corner daohua-floating-corner--bl" />
          <span className="daohua-floating-corner daohua-floating-corner--br" />

          {aside.isSingleRow ? (
            <div className="daohua-floating-aside-single-row">
              <strong className="daohua-floating-aside-title">{aside.title}</strong>
              <span className="daohua-floating-aside-val">
                {aside.lines?.[0] ?? aside.subtitle ?? ''}
              </span>
            </div>
          ) : (
            <>
              <div className="daohua-floating-aside-head">
                {aside.mark && (
                  <span className="daohua-floating-aside-mark">{aside.mark}</span>
                )}
                <strong className="daohua-floating-aside-title">{aside.title}</strong>
                {aside.subtitle && (
                  <span className="daohua-floating-aside-sub">{aside.subtitle}</span>
                )}
              </div>

              {aside.lines && aside.lines.length > 0 && (
                <ul className="daohua-floating-aside-lines">
                  {aside.lines.map((line, lineIdx) => (
                    <li key={lineIdx}>{line}</li>
                  ))}
                </ul>
              )}

              {aside.content && (
                <div className="daohua-floating-aside-custom">{aside.content}</div>
              )}
            </>
          )}
        </div>
      )

      floatingElement = createPortal(
        <FloatingContext.Provider value={{ close: () => setOpen(false) }}>
          <div
            className={`daohua-floating-layer ${hasAside ? 'daohua-floating-layer--composite' : ''} ${
              interactive || scrollablePreview ? 'daohua-floating-layer--interactive' : 'daohua-floating-layer--passthrough'
            }${pos.scale < 1 ? ' daohua-floating-layer--scaled' : ''}`}
            data-preview={preview || undefined}
            data-scrollable={scrollablePreview || undefined}
            data-placement={pos.actualPlacement}
            id={id}
            onClick={handleFloatingContentClick}
            onClickCapture={trigger === 'hover' ? handleCaptureClick : undefined}
            onPointerDownCapture={trigger === 'hover' ? resetLongPressClick : undefined}
            onMouseEnter={handleFloatingMouseEnter}
            onMouseLeave={handleFloatingMouseLeave}
            ref={floatingRef}
            style={{
              position: 'fixed',
              left: `${pos.left}px`,
              top: `${pos.top}px`,
              maxHeight: scrollablePreview ? pos.scrollHeightLimit : undefined,
              zIndex: 10000,
              transformOrigin: 'top left',
              '--floating-scale': pos.scale,
              transform: `scale(${pos.scale})`,
              ...style,
            } as CSSProperties}
          >
            {/* 主列：承载主气泡面板，并在副卡较多时吸附承载左列副卡片 */}
            <div
              className={`daohua-floating-column daohua-floating-column--main${
                hasAside ? ' daohua-floating-column--with-aside' : ''
              }`}
            >
              <div
                className={`daohua-floating-card daohua-floating-card--main daohua-floating-card--${size} ${className}`.trim()}
                role="tooltip"
                style={customCardStyle}
              >
                {/* 四角修仙古典折角装饰 */}
                <span className="daohua-floating-corner daohua-floating-corner--tl" />
                <span className="daohua-floating-corner daohua-floating-corner--tr" />
                <span className="daohua-floating-corner daohua-floating-corner--bl" />
                <span className="daohua-floating-corner daohua-floating-corner--br" />

                {/* 顶部金华流光线 */}
                <div className="daohua-floating-shimmer-bar" />

                {/* 卡片主体内容 */}
                <div className="daohua-floating-body">{renderedContentNode}</div>
              </div>

              {leftAsides.map((aside, idx) =>
                renderAsideCardNode(aside, aside.id ?? `left-aside-${idx}`, true)
              )}
            </div>

            {/* 副列：承载右侧其余附属卡片 */}
            {rightAsides.length > 0 && (
              <div className="daohua-floating-column daohua-floating-column--aside daohua-floating-aside-group">
                {rightAsides.map((aside, idx) =>
                  renderAsideCardNode(aside, aside.id ?? `right-aside-${idx}`, false)
                )}
              </div>
            )}
          </div>
        </FloatingContext.Provider>,
        portalRoot
      )
    }

    return (
      <>
        {triggerElement}
        {floatingElement}
      </>
    )
  }
)

/**
 * 标准轻量 Tooltip 组件（用于简单文本提示）
 * 默认点击穿透；仅在说明长到无法完整展示时接收滚动和收起手势。
 */
export function FloatingTooltip({
  title,
  children,
  placement = 'top',
  tone = 'gold',
  size = 'auto',
  width,
  disabled,
  displayContents,
  triggerClassName,
}: {
  title: ReactNode
  children: ReactNode
  placement?: FloatingPlacement
  tone?: FloatingTone
  size?: FloatingSize
  width?: number | string
  disabled?: boolean
  displayContents?: boolean
  triggerClassName?: string
}): React.JSX.Element {
  if (!title || disabled) return <>{children}</>

  return (
    <FloatingPopover
      className={`daohua-floating-tooltip-simple daohua-floating-tooltip--${tone}`}
      closeDelay={60}
      content={<div className="daohua-floating-tooltip-text">{title}</div>}
      displayContents={displayContents}
      gap={6}
      interactive={false}
      openDelay={100}
      placement={placement}
      size={size}
      trigger="hover"
      triggerClassName={triggerClassName}
      width={width}
    >
      {children}
    </FloatingPopover>
  )
}

/** FloatingInfoCard 卡片 Props：标题、徽记、副标、词条行、属性网格与底部操作 */
export interface FloatingInfoCardProps {
  title: ReactNode
  /** 标题左侧图标地址（物品类卡片传入物品图标，缺省时不渲染） */
  titleIcon?: string
  badge?: ReactNode
  badgeTone?: FloatingTone
  subtitle?: ReactNode
  description?: ReactNode
  /** 词条 / 属性行 */
  lines?: readonly (string | ReactNode)[]
  /** 键值对网格，如 攻击 +120 / 品质 极品 */
  stats?: readonly { label: string; value: ReactNode; tone?: FloatingTone }[]
  /** 底部操作按钮或说明 */
  footer?: ReactNode
  className?: string
}

/**
 * 标准修仙信息卡片气泡组件 (FloatingInfoCard)
 *
 * 具备精致标题、徽记、副标、多行属性条目、富文本及可选操作项；
 * 作为 FloatingPopover 的 content/aside 卡片统一模板使用。
 */
export function FloatingInfoCard({
  title,
  titleIcon,
  badge,
  badgeTone = 'gold',
  subtitle,
  description,
  lines,
  stats,
  footer,
  className = '',
}: FloatingInfoCardProps): React.JSX.Element {
  return (
    <div className={`daohua-floating-info-card ${className}`.trim()}>
      {/* 头部区 */}
      <header className="daohua-floating-card-header">
        <div className="daohua-floating-card-title-row">
          <span className="daohua-floating-card-title-group">
            {titleIcon && (
              <img
                alt=""
                aria-hidden="true"
                className="daohua-floating-card-title-icon"
                data-hd-cdn={isCdnAssetUrl(titleIcon) ? 'true' : undefined}
                decoding="async"
                draggable={false}
                onError={isCdnAssetUrl(titleIcon) ? (e => applyCdnImageFallback(e.currentTarget)) : undefined}
                src={titleIcon}
              />
            )}
            <strong className="daohua-floating-card-title">{title}</strong>
          </span>
          {badge && (
            <span className={`daohua-floating-badge daohua-floating-badge--${badgeTone}`}>
              {badge}
            </span>
          )}
        </div>
        {subtitle && <div className="daohua-floating-card-subtitle">{subtitle}</div>}
      </header>

      {/* 描述段落 */}
      {description && <div className="daohua-floating-card-desc">{description}</div>}

      {/* 键值对网格 */}
      {stats && stats.length > 0 && (
        <div className="daohua-floating-card-stats">
          {stats.map((stat, idx) => (
            <div className="daohua-floating-stat-item" key={idx}>
              <span className="daohua-floating-stat-label">{stat.label}</span>
              <span
                className={`daohua-floating-stat-value daohua-floating-stat-value--${
                  stat.tone ?? 'gold'
                }`}
              >
                {stat.value}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* 词条条目列表 */}
      {lines && lines.length > 0 && (
        <ul className="daohua-floating-card-lines">
          {lines.map((line, idx) => (
            <li className="daohua-floating-card-line-item" key={idx}>
              {line}
            </li>
          ))}
        </ul>
      )}

      {/* 底部区 */}
      {footer && <footer className="daohua-floating-card-footer">{footer}</footer>}
    </div>
  )
}

/** 悬浮菜单单条目 Props */
export interface FloatingMenuItemProps {
  /** 条目主文案 */
  label: ReactNode
  /** 可选左侧图标 */
  icon?: ReactNode
  /** 可选右侧浅灰提示（如快捷键/余量） */
  hint?: ReactNode
  /** 修仙色调主题 */
  tone?: FloatingTone
  /** 是否禁用该条目 */
  disabled?: boolean
  /** 点击回调（触发后自动关闭所属浮层） */
  onClick?: (e: React.MouseEvent) => void
}

/**
 * 悬浮操作菜单单条目 (FloatingMenuItem)
 *
 * 点击执行回调后经 FloatingContext 自动关闭所在浮层，无需调用方手动收尾。
 */
export function FloatingMenuItem({
  label,
  icon,
  hint,
  tone = 'gold',
  disabled = false,
  onClick,
}: FloatingMenuItemProps): React.JSX.Element {
  const context = useFloatingContext()

  const handleClick = (e: React.MouseEvent) => {
    if (disabled) return
    onClick?.(e)
    context?.close()
  }

  return (
    <button
      className={`daohua-floating-menu-item daohua-floating-menu-item--${tone}`}
      disabled={disabled}
      onClick={handleClick}
      type="button"
    >
      {icon && <span className="daohua-floating-menu-icon">{icon}</span>}
      <span className="daohua-floating-menu-label">{label}</span>
      {hint && <span className="daohua-floating-menu-hint">{hint}</span>}
    </button>
  )
}

/** 悬浮菜单分隔线 */
export function FloatingMenuDivider(): React.JSX.Element {
  return <div className="daohua-floating-menu-divider" />
}

/** 悬浮菜单分组容器：可选组标题 + 条目列表 */
export function FloatingMenuGroup({
  title,
  children,
}: {
  title?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  return (
    <div className="daohua-floating-menu-group">
      {title && <div className="daohua-floating-menu-group-title">{title}</div>}
      <div className="daohua-floating-menu-group-items">{children}</div>
    </div>
  )
}
