window.__ModuleLoader__.load({
  id: 'dsh-flow-flatten',
  factory(require) {
    'use strict'

    /* ---------- 这个插件为什么要存在 ----------
       DSH 会话面板只有一个滚动容器 [data-conversation-scroll]。
       只要它还是 overflow-y:auto 的滚动盒，Chromium 就会为它维护**一张撑满
       全部内容高度的合成层**：实测 69 条消息 → 1643×43000 px ≈ 259 MB RGBA，
       长会话 183000 px ≈ 1.15 GB。JS 堆只有 320 MB 左右，剩下 900 MB 全是这块
       堆外光栅。强杀 GC 只能回收 46–63 MB，所以看起来“内存爆满但查不出泄漏”。

       实测（两次独立验证）：把 overflow-y 改成 hidden，布局零位移
       （scrollHeight / clientHeight 完全不变），合成层像素
       91,631,342 → 21,461,437（350 MB → 82 MB RGBA）；第二次 62,174,406 → 3,915,769。
       也就是说：巨型层来自“存在一个可滚动盒”，不是内容太高。

       已否证的路线（别再试）：content-visibility:auto（会让滚动总高塌陷）、
       contain:paint（totalPx 零变化）、position:static 去合成触发器（ws 不变）、
       DocumentFragment 摘除 React 子节点（滚动总高爆到 126379，致命）、
       display:none + 等高占位（掉 318 MB 但会回涨）。

       代价：overflow:hidden 会把原生滚轮/键盘滚动一起禁掉。所以本插件必须
       自己把滚动接回来（见 bindFallbackInput），否则会话就不能滚了。 */

    const STYLE_ID = 'dsh-flow-flatten-style'
    const SCROLL_SEL = '[data-conversation-scroll]'

    // 只钉 overflow-y。overflow-x / scrollbar-gutter / flex 等都保持宿主原样，
    // 少改一条就少一条回归面。
    const CSS = SCROLL_SEL + '{overflow-y:hidden !important}'

    let styleEl = null
    let bound = false
    let disposed = false
    const cleanups = []

    function ensureStyle() {
      if (disposed) return
      const head = document.head || document.documentElement
      if (!head) return
      if (!styleEl || !styleEl.isConnected) {
        // 复用可能已存在的同 id 节点，避免热重载后叠两份。
        styleEl = document.getElementById(STYLE_ID)
        if (!styleEl) {
          styleEl = document.createElement('style')
          styleEl.id = STYLE_ID
          styleEl.textContent = CSS
          head.appendChild(styleEl)
        } else {
          styleEl.textContent = CSS
        }
      }
      writeDiag()
    }

    function findScroller() {
      try { return document.querySelector(SCROLL_SEL) } catch (error) { return null }
    }

    /* ---------- 诊断面 ----------
       全部状态写到 <html> 的 data-* 上，用 CDP 一句话就能读：
       document.documentElement.dataset.dshFlowFlatten
       不要靠 console.log —— 生产里没人看得到。 */
    function writeDiag() {
      if (disposed) return
      try {
        const el = findScroller()
        const root = document.documentElement
        if (!root) return
        root.setAttribute('data-dsh-flow-flatten', 'on')
        if (el) {
          const cs = getComputedStyle(el)
          root.setAttribute('data-dsh-flow-flatten-ov', cs.overflowY)
          root.setAttribute('data-dsh-flow-flatten-h', String(el.scrollHeight))
        }
      } catch (error) { /* no DOM yet */ }
    }

    /* ---------- 把滚动接回来 ----------
       overflow:hidden 之后：
       - scrollTop / scrollBy / scrollTo 仍然有效（宿主自己的 onWheel 就是调
         scrollport.scrollBy(...)，所以宿主那条通路不受影响）；
       - 原生滚轮、PageUp/PageDown/Home/End/方向键 失效。
       这里补一个**兜底**：先完全放行事件，下一帧再看 scrollTop 有没有变；
       没变才自己滚。这样宿主已经处理过的事件绝不会被滚两次。 */
    function scrollStep(el, delta) {
      const before = el.scrollTop
      el.scrollTop = before + delta
      return el.scrollTop !== before
    }

    function installWheelFallback() {
      function onWheel(event) {
        if (disposed || event.defaultPrevented) return
        const el = findScroller()
        if (!el) return
        if (!el.contains(event.target) && event.target !== el) return
        const delta = event.deltaY
        if (!delta) return
        const before = el.scrollTop
        // 放行：让宿主（WidthControls.onWheel / installDraftWheel）先处理。
        setTimeout(function () {
          if (disposed) return
          if (el.scrollTop !== before) return
          const prev = el.scrollTop
          el.scrollTop = prev + delta
        }, 0)
      }
      // 非 passive：保底能 preventDefault（这里其实不用，但拿到事件顺序保障）。
      document.addEventListener('wheel', onWheel, { passive: true, capture: false })
      cleanups.push(function () { document.removeEventListener('wheel', onWheel, { capture: false }) })
    }

    const KEY_DELTAS = {
      PageDown: function (h) { return h * 0.9 },
      PageUp: function (h) { return -h * 0.9 },
      ArrowDown: function () { return 60 },
      ArrowUp: function () { return -60 },
      Home: function () { return -1e9 },
      End: function () { return 1e9 },
    }

    function installKeyFallback() {
      function onKey(event) {
        if (disposed || event.defaultPrevented) return
        if (event.altKey || event.ctrlKey || event.metaKey) return
        const target = event.target
        // 输入框 / 可编辑区 / 下拉里不接管，避免抢走光标移动。
        if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || ''))) return
        const make = KEY_DELTAS[event.key]
        if (!make) return
        const el = findScroller()
        if (!el) return
        const before = el.scrollTop
        setTimeout(function () {
          if (disposed) return
          if (el.scrollTop !== before) return
          const h = el.clientHeight || 600
          const delta = make(h)
          const prev = el.scrollTop
          el.scrollTop = Math.max(0, prev + delta)
        }, 0)
      }
      document.addEventListener('keydown', onKey, true)
      cleanups.push(function () { document.removeEventListener('keydown', onKey, true) })
    }

    /* ---------- 容器重建后重贴样式 ----------
       宿主是 React 渲染，对话切换 / 布局切换时 [data-conversation-scroll]
       节点可能被替换。<style> 是选择器匹配，节点换了也照样命中，理论上不用管；
       但为了诊断属性跟着更新，这里挂一个轻量 MutationObserver。 */
    function installObserver() {
      if (typeof MutationObserver !== 'function') return
      let pending = false
      const observer = new MutationObserver(function () {
        if (pending || disposed) return
        pending = true
        setTimeout(function () {
          pending = false
          ensureStyle()
        }, 200)
      })
      observer.observe(document.documentElement, { childList: true, subtree: true })
      cleanups.push(function () { try { observer.disconnect() } catch (error) { /* gone */ } })
    }

    return {
      inject: [],
      apply(ctx) {
        // A module instance can be activated again after its Cordis fiber was
        // disposed (disable / enable, or a plugin reload that keeps the
        // browser module cached). The cleanup below sets `disposed`; start the
        // new activation by clearing it before ensureStyle / input binding.
        disposed = false

        // 样式不依赖任何服务，立即贴。
        ensureStyle()

        if (!bound) {
          bound = true
          installWheelFallback()
          installKeyFallback()
          // [yg-fix 20261129] installObserver() removed: its 200ms-debounced
          // writeDiag() read getComputedStyle + scrollHeight on every React
          // mutation, forcing sync layout inside the host ResizeObserver cycle.
          // That produced 840x "ResizeObserver loop completed with undelivered
          // notifications" and wedged the renderer main thread. The style is a
          // CSS selector, so it survives scroller node replacement on its own.

          ctx.effect(function () {
            return function () {
              disposed = true
              bound = false
              for (const fn of cleanups) { try { fn() } catch (error) { /* gone */ } }
              cleanups.length = 0
              if (styleEl && styleEl.isConnected) { try { styleEl.remove() } catch (error) { /* gone */ } }
              styleEl = null
              try {
                const root = document.documentElement
                if (root) {
                  root.removeAttribute('data-dsh-flow-flatten')
                  root.removeAttribute('data-dsh-flow-flatten-ov')
                  root.removeAttribute('data-dsh-flow-flatten-h')
                }
              } catch (error) { /* no DOM */ }
            }
          }, 'flow-flatten: cleanup')
        }

        writeDiag()
      },
    }
  },
})
