import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

// The plugin ships as a browser script. Its lifecycle host is real Cordis from
// the installed DSH kernel; only the browser DOM is substituted below.
const cordisPath = process.env.DSH_CORDIS_MODULE
  ?? 'D:/Agent/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
const { Context } = await import(pathToFileURL(cordisPath).href)
const clientPath = fileURLToPath(new URL('../client.js', import.meta.url))
const clientSource = readFileSync(clientPath, 'utf8')
const wait = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))

function createDom() {
  const attributes = new Map()
  const styles = []
  const listeners = new Map()
  const scroller = {
    tagName: 'DIV',
    scrollTop: 0,
    scrollHeight: 4321,
    clientHeight: 900,
    isContentEditable: false,
  }
  scroller.contains = target => target === scroller

  const documentElement = {
    setAttribute(name, value) { attributes.set(name, String(value)) },
    getAttribute(name) { return attributes.get(name) ?? null },
    removeAttribute(name) { attributes.delete(name) },
  }
  const head = {
    appendChild(element) {
      element.isConnected = true
      styles.push(element)
      return element
    },
  }
  const document = {
    head,
    documentElement,
    createElement(tag) {
      assert.equal(tag, 'style')
      return {
        id: '',
        textContent: '',
        isConnected: false,
        remove() {
          const index = styles.indexOf(this)
          if (index !== -1) styles.splice(index, 1)
          this.isConnected = false
        },
      }
    },
    getElementById(id) {
      return styles.find(style => style.id === id) ?? null
    },
    querySelector(selector) {
      return selector === '[data-conversation-scroll]' ? scroller : null
    },
    addEventListener(type, listener, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
      const entries = listeners.get(type) ?? []
      entries.push({ listener, capture })
      listeners.set(type, entries)
    },
    removeEventListener(type, listener, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
      const entries = listeners.get(type) ?? []
      listeners.set(type, entries.filter(entry => entry.listener !== listener || entry.capture !== capture))
    },
  }
  function getComputedStyle(element) {
    assert.equal(element, scroller)
    const flattened = styles.some(style => style.textContent.includes('overflow-y:hidden'))
    return { overflowY: flattened ? 'hidden' : 'auto' }
  }
  function dispatch(type, event) {
    for (const { listener } of listeners.get(type) ?? []) listener(event)
  }
  return { attributes, styles, listeners, scroller, document, getComputedStyle, dispatch }
}

function loadPlugin(dom) {
  let registration
  const window = {
    __ModuleLoader__: {
      load(entry) { registration = entry },
    },
  }
  vm.runInNewContext(clientSource, {
    window,
    document: dom.document,
    getComputedStyle: dom.getComputedStyle,
    setTimeout,
    clearTimeout,
  }, { filename: clientPath })
  assert.equal(registration?.id, 'dsh-flow-flatten')
  assert.equal(typeof registration.factory, 'function')
  return registration.factory(() => {
    throw new Error('The plugin must not require host modules')
  })
}

test('Cordis lifecycle: activate, dispose, then activate the same module again', async () => {
  const dom = createDom()
  const plugin = loadPlugin(dom)
  const ctx = new Context()
  const assertActive = () => {
    assert.equal(dom.styles.length, 1)
    assert.equal(dom.attributes.get('data-dsh-flow-flatten'), 'on')
    assert.equal(dom.attributes.get('data-dsh-flow-flatten-ov'), 'hidden')
    assert.equal(dom.attributes.get('data-dsh-flow-flatten-h'), '4321')
    assert.equal(dom.listeners.get('wheel')?.length, 1)
    assert.equal(dom.listeners.get('keydown')?.length, 1)
    assert.deepEqual(dom.listeners.get('wheel').map(entry => entry.capture), [false])
    assert.deepEqual(dom.listeners.get('keydown').map(entry => entry.capture), [true])
  }
  const assertInactive = () => {
    assert.equal(dom.styles.length, 0)
    assert.equal(dom.attributes.has('data-dsh-flow-flatten'), false)
    assert.equal(dom.attributes.has('data-dsh-flow-flatten-ov'), false)
    assert.equal(dom.attributes.has('data-dsh-flow-flatten-h'), false)
    assert.equal(dom.listeners.get('wheel')?.length ?? 0, 0)
    assert.equal(dom.listeners.get('keydown')?.length ?? 0, 0)
  }

  const first = ctx.plugin(plugin)
  await wait()
  assertActive()
  await first.dispose()
  assertInactive()

  // Reuse the exact exports object returned by the browser module loader.
  // This is what a disable/enable cycle or a plugin reload does to a kept
  // module instance; recreating the factory would hide the closure bug.
  const second = ctx.plugin(plugin)
  await wait()
  assertActive()

  // Input fallback is live after reactivation, not just its DOM markers.
  dom.scroller.scrollTop = 100
  dom.dispatch('wheel', { defaultPrevented: false, target: dom.scroller, deltaY: 120 })
  await wait()
  assert.equal(dom.scroller.scrollTop, 220)

  // If the host already scrolled synchronously, the deferred fallback must not
  // add the wheel delta a second time.
  dom.scroller.scrollTop = 300
  dom.dispatch('wheel', { defaultPrevented: false, target: dom.scroller, deltaY: 120 })
  dom.scroller.scrollTop = 345
  await wait()
  assert.equal(dom.scroller.scrollTop, 345)

  dom.scroller.scrollTop = 0
  dom.dispatch('keydown', { defaultPrevented: false, target: dom.scroller, key: 'PageDown' })
  await wait()
  assert.equal(dom.scroller.scrollTop, 810)

  // A deferred scroll must not run after the owning Cordis plugin is gone.
  dom.dispatch('keydown', { defaultPrevented: false, target: dom.scroller, key: 'ArrowUp' })
  await second.dispose()
  await wait()
  assert.equal(dom.scroller.scrollTop, 810)
  assertInactive()
})
