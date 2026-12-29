'use strict'
const el = id => document.getElementById(id)
const i18n = window.TandemI18n
const t = (key, vars) => i18n.t(key, vars)
let key = '', devices = [], accountNames = [], timer, lockedAt, revision = 0
let issued = new Set()
let activeDialogDevice
let noticeState = null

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

function lock() {
  revision++
  key = ''
  devices = []
  accountNames = []
  activeDialogDevice = undefined
  clearTimeout(lockedAt)
  el('editor').close()
  el('workspace').hidden = true
  el('gate').hidden = false
  issued.clear()
  el('accountList').replaceChildren()
  for (const id of ['key','card','account','username','search','url']) el(id).value = ''
  for (const id of ['pin','line','known','accounts','rows']) el(id).replaceChildren()
  el('share').hidden = true
  el('key').focus()
}

async function request(...fields) {
  const current = revision
  let response
  try {
    response = await fetch('/admin', {
      method: 'POST', headers: { 'X-Tandem-Key': key, 'X-Tandem-Lang': i18n.getLocale() }, body: fields.join('\t'),
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000)
    })
  } catch {
    throw Error(t('err.unreachable'))
  }
  const text = await response.text()
  if (current !== revision) throw Error(t('err.locked'))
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
  el('title').textContent = device ? t('dialog.revokeTitle', { name: device.name }) : t('dialog.addTitle')
  el('hint').textContent = device ? t('dialog.revokeHint') : t('dialog.addHint')
  el('confirm').textContent = device ? t('dialog.revokeConfirm') : t('dialog.addConfirm')
  el('confirm').classList.toggle('danger', !!device)
}

function edit(device) {
  activeDialogDevice = device || null
  el('change').reset()
  el('account').readOnly = el('card').readOnly = !!device
  el('account').value = device ? device.account : el('accounts').value
  el('card').value = device?.card || ''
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
    choose.onclick = () => { el('username').value = name; clearLine(); el('url').focus() }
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

el('unlock').onsubmit = task(el('unlock').querySelector('button'), async () => {
  key = el('key').value.trim()
  el('key').value = ''
  if (!/^[0-9a-f]{32}$/.test(key)) throw Error(t('err.invalidCode'))
  el('pin').textContent = await request('init')
  await refresh()
  page(true)
  el('gate').hidden = true
  el('workspace').hidden = false
  lockedAt = setTimeout(lock, 30 * 60 * 1000)
})
el('devicesTab').onclick = task(el('devicesTab'), async () => { page(false); await refresh() })
el('serverTab').onclick = task(el('serverTab'), async () => { page(true); await refresh() })
el('theme').onclick = () => {
  const root = document.documentElement
  root.dataset.theme = getComputedStyle(root).colorScheme === 'dark' ? 'light' : 'dark'
}
el('lock').onclick = lock
window.addEventListener('pagehide', lock)
el('search').oninput = el('accounts').onchange = render
el('newDevice').onclick = () => edit(null)
el('refresh').onclick = task(el('refresh'), async () => { await refresh(); notifyKey('notice.refreshed') })
el('cancel').onclick = () => el('editor').close()
el('editor').addEventListener('close', () => { activeDialogDevice = undefined })
el('change').onsubmit = task(el('confirm'), async () => {
  const remove = el('card').readOnly
  await request(remove ? 'remove' : 'add', el('account').value.trim(), el('card').value.trim())
  el('editor').close()
  if (!remove) { el('search').value = ''; el('accounts').value = '' }
  await refresh()
  notifyKey(remove ? 'notice.revoked' : 'notice.registered')
})
function updateIssue() {
  const reset = issued.has(el('username').value.trim())
  el('issue').textContent = reset ? t('accounts.submitReset') : t('accounts.submitCreate')
  el('accountHint').textContent = reset ? t('accounts.hintReset') : t('accounts.hintCreate')
}
function clearLine() {
  el('line').replaceChildren()
  el('share').hidden = true
  updateIssue()
}
el('url').oninput = el('username').oninput = el('dismiss').onclick = clearLine
el('connection').onsubmit = task(el('issue'), async () => {
  const url = el('url').value.trim()
  const name = el('username').value.trim()
  const reset = issued.has(name)
  if (reset && !window.confirm(t('accounts.confirmReset', { name }))) return
  clearLine()
  const line = await request(reset ? 'rotate' : 'create', name, url)
  if (el('server').hidden || url !== el('url').value.trim() || name !== el('username').value.trim()) return
  el('line').textContent = line
  el('share').hidden = false
  issued.add(name)
  updateIssue()
  await refresh()
})
el('copyLine').onclick = () => copy(el('line').textContent)

for (const select of document.querySelectorAll('select.lang-select')) {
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
