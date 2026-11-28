/** 动效只持有本局的视觉任务；取消和播完都交回给玩法，由玩法对齐已提交的状态。 */
export function createMotion(field) {
  const doc = field.ownerDocument
  const view = doc.defaultView
  const reduce = view.matchMedia('(prefers-reduced-motion: reduce)')
  const layer = doc.createElement('div')
  layer.className = 'mg-motion'
  layer.setAttribute('aria-hidden', 'true')
  layer.inert = true
  field.append(layer)

  const scenes = new Set()
  let disposed = false
  let { width, height } = field.getBoundingClientRect()

  function cancel() {
    for (const scene of scenes) scene.cancel()
  }

  const observer = new view.ResizeObserver(([entry]) => {
    const next = entry.contentRect
    if (width === next.width && height === next.height) return
    width = next.width
    height = next.height
    cancel()
  })
  observer.observe(field)
  field.addEventListener('scroll', cancel, true)
  view.addEventListener('resize', cancel)
  doc.addEventListener('visibilitychange', cancel)
  reduce.addEventListener('change', cancel)

  async function run(present) {
    let cancelled = disposed || reduce.matches || doc.hidden || !layer.clientWidth || !layer.clientHeight
    let origin
    const stops = new Set()
    const scene = {
      get cancelled() { return cancelled },
      async animate(node, keyframes, options) {
        if (cancelled) return
        const animation = node.animate(keyframes, options)
        const stop = () => animation.cancel()
        stops.add(stop)
        try {
          await animation.finished
        } catch (error) {
          // WAAPI 以 AbortError 结束取消的 finished；真实错误仍然向上传递。
          if (error.name !== 'AbortError') throw error
        } finally {
          stops.delete(stop)
          animation.cancel()
        }
      },
      async fly(visual, from, to, { duration = 360, delay = 0, lift = 36, tilt = 9, fromScale, toScale = 1 } = {}) {
        if (cancelled || !from.width || !from.height || !to.width || !to.height) return
        const token = at('mg-flight', to)
        token.append(visual)
        const dx = from.left + from.width / 2 - to.left - to.width / 2
        const dy = from.top + from.height / 2 - to.top - to.height / 2
        const startScale = fromScale ?? Math.min(from.width / to.width, from.height / to.height)
        const keyframes = Array.from({ length: 13 }, (_, i) => {
          const t = i / 12
          const arc = 4 * t * (1 - t)
          const size = startScale + (toScale - startScale) * t + .07 * arc
          return {
            offset: t,
            transform: `translate(${dx * (1 - t)}px, ${dy * (1 - t) - lift * arc}px) rotate(${tilt * arc}deg) scale(${size})`,
            opacity: 1,
          }
        })
        try {
          await scene.animate(token, keyframes, { duration, delay, easing: 'cubic-bezier(.25,.58,.28,1)' })
        } finally {
          token.remove()
        }
      },
      async burst(rect, {
        color = '#f2d798', count = 6, radius = Math.max(13, Math.min(36, Math.max(rect.width, rect.height) * .72)),
        duration = 320, delay = 0,
      } = {}) {
        if (cancelled || !rect.width || !rect.height) return
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
        const effect = at('mg-burst', { left: x, top: y, width: 0, height: 0 })
        effect.style.color = color
        const ring = doc.createElement('i')
        ring.className = 'mg-motion-ring'
        ring.style.setProperty('--motion-radius', `${radius}px`)
        effect.append(ring)
        const sparkCount = Math.min(10, count)
        const sparks = Array.from({ length: sparkCount }, (_, i) => {
          const spark = doc.createElement('i')
          spark.className = 'mg-motion-spark'
          effect.append(spark)
          const angle = (i / sparkCount - .2) * Math.PI * 2
          const spread = radius * (.7 + i % 3 * .16)
          return scene.animate(spark, [
            { transform: 'translate(0, 0) rotate(45deg) scale(.55)', opacity: .95 },
            { transform: `translate(${Math.cos(angle) * spread}px, ${Math.sin(angle) * spread}px) rotate(85deg) scale(.12)`, opacity: 0 },
          ], { duration, delay: delay + 14 * (i % 3), easing: 'cubic-bezier(.18,.68,.25,1)' })
        })
        try {
          await Promise.all([
            scene.animate(ring, [
              { transform: 'scale(.22)', opacity: .9 },
              { transform: 'scale(.63)', opacity: .54, offset: .36 },
              { transform: 'scale(1)', opacity: 0 },
            ], { duration, delay, easing: 'ease-out' }),
            ...sparks,
          ])
        } finally {
          effect.remove()
        }
      },
      wait(ms) {
        if (cancelled) return Promise.resolve()
        return new Promise(resolve => {
          const stop = () => {
            view.clearTimeout(timer)
            stops.delete(stop)
            resolve()
          }
          const timer = view.setTimeout(stop, ms)
          stops.add(stop)
        })
      },
      cancel() {
        cancelled = true
        for (const stop of stops) stop()
        stops.clear()
      },
    }

    function at(className, rect) {
      // 一批动画共享同一个坐标原点；布局变化作废整批，不在帧内测量。
      origin ??= layer.getBoundingClientRect()
      const node = doc.createElement('div')
      node.className = className
      node.style.cssText = `left:${rect.left - origin.left}px;top:${rect.top - origin.top}px;width:${rect.width}px;height:${rect.height}px`
      layer.append(node)
      return node
    }

    scenes.add(scene)
    try {
      return await present(scene)
    } finally {
      scene.cancel()
      scenes.delete(scene)
    }
  }

  return {
    get disposed() { return disposed },
    run,
    cancel,
    dispose() {
      disposed = true
      cancel()
      observer.disconnect()
      field.removeEventListener('scroll', cancel, true)
      view.removeEventListener('resize', cancel)
      doc.removeEventListener('visibilitychange', cancel)
      reduce.removeEventListener('change', cancel)
      layer.remove()
    },
  }
}
