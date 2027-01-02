'use strict'
const el = id => document.getElementById(id)
const i18n = window.TandemI18n || {
  getLocale: () => 'en',
  t: key => key,
  setMode() {},
  onChange() {},
  apply() {}
}
const t = (key, vars) => i18n.t(key, vars)
let key = '', devices = [], accountNames = [], timer, lockedAt, revision = 0
let issued = new Set()
let activeDialogDevice
let noticeState = null
const sessionName = 'tandem.admin.v1'
const lifetime = 30 * 60 * 1000
let expires = 0

function showNotice(message) {
  const notice = el('notice')
  // Dialogs live in the browser top layer, so feedback must follow them.
  ;(el('editor').open ? el('editor') : document.body).append(notice)
  notice.textContent = message
  notice.hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => { notice.hidden = true; noticeState = null }, 4500)
}

function notify(message) {
  noticeState = { raw: message }
  showNotice(message)
}

function notifyKey(msgKey, vars) {
  noticeState = { key: msgKey, vars }
  showNotice(t(msgKey, vars))
}

function lock(preserve = false) {
  revision++
  if (!preserve) {
    try { sessionStorage.removeItem(sessionName) } catch { /* Storage may be disabled. */ }
  }
  key = ''
  expires = 0
  devices = []
  accountNames = []
  activeDialogDevice = undefined
  clearTimeout(lockedAt)
  el('editor').close()
  clearLoginResult()
  el('workspace').hidden = true
  el('gate').hidden = false
  issued.clear()
  el('accountList').replaceChildren()
  for (const id of ['key','card','account','username','search','publicKey']) el(id).value = ''
  for (const id of ['pin','known','accounts','rows']) el(id).replaceChildren()
  el('key').focus()
}

function checkExpiry() {
  if (!key || Date.now() >= expires) {
    lock()
    throw Error(t('err.expired'))
  }
}

async function request(...fields) {
  checkExpiry()
  const current = revision
  let response
  try {
    response = await fetch('./admin', {
      method: 'POST', headers: { 'X-Tandem-Key': key, 'X-Tandem-Lang': i18n.getLocale() }, body: fields.join('\t'),
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000)
    })
  } catch {
    throw Error(t('err.unreachable'))
  }
  const text = await response.text()
  if (current !== revision) throw Error(t('err.locked'))
  checkExpiry()
  if (response.status === 401) lock()
  if (!response.ok) throw Error(response.headers.get('content-type')?.startsWith('text/plain') && text || t('err.failed'))
  return text
}

function task(button, action) {
  return async event => {
    event.preventDefault()
    if (button.disabled) return
    button.disabled = true
    try { await action() } catch (err) { notify(err.message) }
    finally { button.disabled = false }
  }
}

async function copy(value) {
  try { await navigator.clipboard.writeText(value); notifyKey('notice.copied') }
  catch { window.prompt(t('prompt.copy'), value) }
}

function renderDialogText() {
  const device = activeDialogDevice
  if (!device) return
  el('title').textContent = t('dialog.revokeTitle', { name: device.name })
  el('hint').textContent = t('dialog.revokeHint')
  el('confirm').textContent = t('dialog.revokeConfirm')
  el('confirm').classList.add('danger')
}

function edit(device) {
  activeDialogDevice = device
  el('change').reset()
  el('account').readOnly = el('card').readOnly = true
  el('account').value = device.account
  el('card').value = device.card
  renderDialogText()
  el('editor').showModal()
  if (device) el('cancel').focus()
}

function node(tag, text) {
  const element = document.createElement(tag)
  element.textContent = text
  return element
}

function render() {
  const q = el('search').value.trim().toLowerCase(), account = el('accounts').value
  const results = devices.filter(d => (!account || d.account === account) && `${d.account} ${d.card}`.toLowerCase().includes(q))
  el('count').textContent = t('devices.count', { devices: results.length, accounts: new Set(results.map(d => d.account)).size })
  el('empty').hidden = !!devices.length
  const rows = el('rows')
  rows.replaceChildren()
  if (!devices.length) return
  if (!results.length) { rows.append(node('p', t('devices.noMatch'))); return }
  const header = node('div','')
  header.className = 'row labels'
  for (const label of [t('devices.colName'), t('devices.colAccount'), t('devices.colFingerprint'), t('devices.colActions')]) header.append(node('span',label))
  rows.append(header)
  for (const d of results) {
    const row = node('div',''), actions = node('div','')
    row.className = 'row'
    const card = node('button', t('devices.copyCard')), revoke = node('button', t('devices.revoke'))
    card.onclick = () => copy(d.card)
    revoke.className = 'remove'
    revoke.onclick = () => edit(d)
    actions.append(card, revoke)
    const fingerprint = node('code',`${d.pk.slice(0,8)} ··· ${d.pk.slice(-8)}`)
    fingerprint.title = d.pk
    row.append(node('strong',d.name),node('span',d.account),fingerprint,actions)
    rows.append(row)
  }
}

function renderAccounts() {
  const accounts = accountNames
  el('accountList').replaceChildren(node('h2', t('accounts.existingHeading', { count: accounts.length })))
  for (const name of accounts) {
    const row = node('div','')
    const choose = node('button', issued.has(name) ? t('accounts.manageKey') : t('accounts.enableLogin'))
    choose.onclick = () => { el('username').value = name; clearLine(); el('publicKey').focus() }
    const view = node('button', t('accounts.deviceCount', { count: devices.filter(d => d.account === name).length }))
    view.onclick = () => { el('accounts').value = name; el('search').value = ''; render(); page(false); refresh().catch(err => notify(err.message)) }
    row.append(node('strong',name),view,choose)
    el('accountList').append(row)
  }
  const filter = el('accounts'), old = filter.value
  filter.replaceChildren(new Option(t('devices.filterAll'),''), ...accounts.map(a => new Option(a,a)))
  if (accounts.includes(old)) filter.value = old
  el('known').replaceChildren(...accounts.map(a => new Option(a,a)))
}

async function refresh() {
  const list = await request('list')
  devices = list ? list.split('\n').map(line => {
    const [account, card] = line.split(' ')
    const [,pk,name] = card.split('.')
    return {account,card,pk,name}
  }) : []
  issued = new Set((await request('accounts')).split('\n').filter(Boolean))
  accountNames = [...new Set([...issued, ...devices.map(d => d.account)])].sort()
  renderAccounts()
  updateIssue()
  render()
}

function page(server) {
  clearLine()
  el('server').hidden = !server
  el('devices').hidden = server
  el('serverTab').setAttribute('aria-pressed', server)
  el('devicesTab').setAttribute('aria-pressed', !server)
}

async function unlock(value, deadline, server) {
  const codeLength = el('key').maxLength || 32
  if (value.length !== codeLength || !/^[0-9a-f]+$/.test(value)) throw Error(t('err.invalidCode', { length: codeLength }))
  key = value
  expires = deadline
  clearTimeout(lockedAt)
  lockedAt = setTimeout(lock, expires - Date.now())
  el('pin').textContent = await request('init')
  const origin = window.location
  if (!el('accountUrl').value && origin?.protocol === 'https:') {
    el('accountUrl').value = `${origin.origin}/account`
  }
  await refresh()
  page(server)
  el('gate').hidden = true
  el('workspace').hidden = false
}
const submit = el('unlock').querySelector('button')
el('unlock').onsubmit = task(submit, async () => {
  const value = el('key').value.trim()
  el('key').value = ''
  await unlock(value, Date.now() + lifetime, true)
})
el('devicesTab').onclick = task(el('devicesTab'), async () => { page(false); await refresh() })
el('serverTab').onclick = task(el('serverTab'), async () => { page(true); await refresh() })
el('theme').onclick = () => {
  const root = document.documentElement
  root.dataset.theme = getComputedStyle(root).colorScheme === 'dark' ? 'light' : 'dark'
}
el('lock').onclick = () => lock()
// Pass the session to a reload in this tab only. Never extend the original deadline.
window.addEventListener('pagehide', () => {
  if (!el('workspace').hidden && key && expires > Date.now()) {
    try {
      sessionStorage.setItem(sessionName, JSON.stringify({ key, expires, server: el('devices').hidden }))
    } catch { /* With storage disabled, reload requires a new login. */ }
  }
  lock(true)
})
window.addEventListener('pageshow', async event => {
  let saved
  try {
    const raw = sessionStorage.getItem(sessionName)
    sessionStorage.removeItem(sessionName)
    if (!raw || event.persisted || performance.getEntriesByType('navigation')[0]?.type !== 'reload') return
    saved = JSON.parse(raw)
  } catch { return }
  if (!Number.isSafeInteger(saved?.expires) || saved.expires <= Date.now() || saved.expires > Date.now() + lifetime) return
  submit.disabled = true
  try { await unlock(saved.key, saved.expires, saved.server !== false) }
  catch (err) { lock(); notify(err.message) }
  finally { submit.disabled = false }
})
document.addEventListener('visibilitychange', () => { if (key && Date.now() >= expires) lock() })
el('search').oninput = el('accounts').onchange = render
el('refresh').onclick = task(el('refresh'), async () => { await refresh(); notifyKey('notice.refreshed') })
el('cancel').onclick = () => el('editor').close()
el('editor').addEventListener?.('close', () => { activeDialogDevice = undefined })
el('change').onsubmit = task(el('confirm'), async () => {
  await request('remove', el('account').value.trim(), el('card').value.trim())
  el('editor').close()
  await refresh()
  notifyKey('notice.revoked')
})
function updateIssue() {
  const reset = issued.has(el('username').value.trim())
  el('publicKey').required = reset
  el('issue').textContent = reset ? t('accounts.submitReset') : t('accounts.submitCreate')
  el('accountHint').textContent = reset ? t('accounts.hintReset') : t('accounts.hintCreate')
}
function clearLoginResult() {
  el('loginLine').value = ''
  el('loginResult').hidden = true
}
function clearLine() {
  el('publicKey').value = ''
  clearLoginResult()
  updateIssue()
}
const hex = buffer => Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('')
async function generateLogin(name) {
  let url
  try { url = new URL(el('accountUrl').value.trim()) } catch { throw Error(t('err.accountUrl')) }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw Error(t('err.accountUrl'))
  }
  const pin = el('pin').textContent
  if (!/^[a-f0-9]{64}$/.test(pin)) throw Error(t('err.failed'))
  const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
  const publicKey = hex(await crypto.subtle.exportKey('raw', pair.publicKey))
  const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey)
  const seed = hex(Uint8Array.from(atob(d.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0)))
  return { publicKey, line: `${url.href} ${pin} ${name} ${seed}` }
}
el('username').oninput = clearLine
el('copyLogin').onclick = () => copy(el('loginLine').value)
el('connection').onsubmit = task(el('issue'), async () => {
  const publicKey = el('publicKey').value.trim()
  const name = el('username').value.trim()
  const reset = issued.has(name)
  if (reset && !window.confirm(t('accounts.confirmReset', { name }))) return
  const current = revision
  const generated = publicKey ? null : await generateLogin(name)
  if (current !== revision) throw Error(t('err.locked'))
  await request(reset ? 'rotate' : 'create', name, generated?.publicKey ?? publicKey)
  clearLine()
  if (generated) {
    el('loginLine').value = generated.line
    el('loginResult').hidden = false
    el('copyLogin').focus()
  } else {
    notifyKey('notice.accountRegistered')
  }
  issued.add(name)
  updateIssue()
  await refresh()
})

for (const select of document.querySelectorAll?.('select.lang-select') || []) {
  select.addEventListener('change', event => {
    i18n.setMode(event.target.value)
  })
}

i18n.onChange(() => {
  if (!el('workspace').hidden) {
    renderAccounts()
    render()
  }
  updateIssue()
  if (el('editor').open && activeDialogDevice !== undefined) {
    renderDialogText()
  }
  if (!el('notice').hidden && noticeState && noticeState.key) {
    el('notice').textContent = t(noticeState.key, noticeState.vars)
  }
})

i18n.apply()
updateIssue()
