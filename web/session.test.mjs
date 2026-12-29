import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const app = readFileSync(new URL('./public/app.js', import.meta.url), 'utf8')
const key = 'a'.repeat(32)

test('reload revalidates the tab without extending its lifetime or restoring a locked session', async () => {
  const data = new Map()
  let now = 1000, accepted = key, calls = 0
  const sessionStorage = {
    getItem: name => data.get(name) ?? null,
    setItem: (name, value) => data.set(name, value),
    removeItem: name => data.delete(name)
  }
  async function load(type = 'reload') {
    const events = {}, elements = {}
    const el = id => elements[id] ??= {
      hidden: id === 'workspace', value: '', dataset: {}, classList: { add() {} },
      querySelector: el, replaceChildren() {}, setAttribute() {}, append() {}, close() {}, focus() {}
    }
    const listen = (name, fn) => { events[name] = fn }
    runInNewContext(app, {
      document: { getElementById: el, createElement: el, body: el('body'), addEventListener: listen },
      window: { addEventListener: listen }, performance: { getEntriesByType: () => [{ type }] },
      sessionStorage, Date: { now: () => now }, Option: function () {}, AbortSignal,
      setTimeout() {}, clearTimeout() {}, async fetch(url, { headers, body }) {
        calls++
        const ok = headers['X-Tandem-Key'] === accepted
        return { ok, status: ok ? 200 : 401, headers: { get: () => 'text/plain' }, text: async () => body === 'init' ? 'pin' : '' }
      }
    })
    await events.pageshow?.({ persisted: false })
    return { el, leave: () => events.pagehide(), async login() {
      el('key').value = key
      await el('unlock').onsubmit({ preventDefault() {} })
      assert.equal(el('workspace').hidden, false)
    } }
  }
  let tab = await load('navigate')
  await tab.login()
  await tab.el('devicesTab').onclick({ preventDefault() {} })
  tab.leave()
  now += 20 * 60_000
  const before = calls
  tab = await load()
  assert.equal(tab.el('workspace').hidden, false)
  assert.equal(tab.el('devices').hidden, false)
  assert.ok(calls > before)
  tab.leave()
  now += 11 * 60_000
  tab = await load()
  assert.equal(tab.el('workspace').hidden, true)
  assert.equal(data.size, 0)
  await tab.login()
  tab.el('lock').onclick()
  tab.leave()
  tab = await load()
  assert.equal(tab.el('workspace').hidden, true)
  await tab.login()
  tab.leave()
  accepted = 'b'.repeat(32)
  tab = await load()
  assert.equal(tab.el('workspace').hidden, true)
  assert.equal(data.size, 0)
})
