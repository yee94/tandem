'use strict'
const el = id => document.getElementById(id)
let key = '', devices = [], timer, lockedAt, revision = 0
let issued = new Set()

function notify(message) {
  const notice = el('notice')
  // Dialogs live in the browser top layer, so feedback must follow them.
  ;(el('editor').open ? el('editor') : document.body).append(notice)
  notice.textContent = message
  notice.hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => { notice.hidden = true }, 4500)
}

function lock() {
  revision++
  key = ''
  devices = []
  clearTimeout(lockedAt)
  el('editor').close()
  el('workspace').hidden = true
  el('gate').hidden = false
  issued.clear()
  el('accountList').replaceChildren()
  for (const id of ['key','card','account','username','search','publicKey']) el(id).value = ''
  for (const id of ['pin','known','accounts','rows']) el(id).replaceChildren()
  el('key').focus()
}

async function request(...fields) {
  const current = revision
  let response
  try {
    response = await fetch('/admin', {
      method: 'POST', headers: { 'X-Tandem-Key': key }, body: fields.join('\t'),
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000)
    })
  } catch {
    throw Error('无法连接管理后台。请检查 SSH 隧道或重新启动 tandem-web。')
  }
  const text = await response.text()
  if (current !== revision) throw Error('后台已锁定。')
  if (response.status === 401) lock()
  if (!response.ok) throw Error(response.headers.get('content-type')?.startsWith('text/plain') && text || '操作失败，请检查后台状态。')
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
  try { await navigator.clipboard.writeText(value); notify('已复制') }
  catch { window.prompt('请手动复制', value) }
}

function edit(device) {
  el('change').reset()
  el('account').readOnly = el('card').readOnly = true
  el('account').value = device.account
  el('card').value = device.card
  el('title').textContent = `撤销 ${device.name} 的登记？`
  el('hint').textContent = '仅从服务器移除。如需在其他设备上记录永久撤销，请先从可信客户端移除。'
  el('confirm').textContent = '确认撤销'
  el('confirm').classList.add('danger')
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
  el('count').textContent = `${results.length} 台设备 · ${new Set(results.map(d => d.account)).size} 个账号`
  el('empty').hidden = !!devices.length
  const rows = el('rows')
  rows.replaceChildren()
  if (!devices.length) return
  if (!results.length) { rows.append(node('p', '没有匹配的设备，请更换搜索词或账号。')); return }
  const header = node('div','')
  header.className = 'row labels'
  for (const label of ['设备名称','所属账号','公钥指纹','操作']) header.append(node('span',label))
  rows.append(header)
  for (const d of results) {
    const row = node('div',''), actions = node('div','')
    row.className = 'row'
    const card = node('button','复制设备标识'), revoke = node('button','撤销')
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

async function refresh() {
  const list = await request('list')
  devices = list ? list.split('\n').map(line => {
    const [account, card] = line.split(' ')
    const [,pk,name] = card.split('.')
    return {account,card,pk,name}
  }) : []
  issued = new Set((await request('accounts')).split('\n').filter(Boolean))
  const accounts = [...new Set([...issued, ...devices.map(d => d.account)])].sort()
  el('accountList').replaceChildren(node('h2',`已有账号 · ${accounts.length}`))
  for (const name of accounts) {
    const row = node('div','')
    const choose = node('button',issued.has(name) ? '管理密钥' : '开通登录')
    choose.onclick = () => { el('username').value = name; clearLine(); el('publicKey').focus() }
    const view = node('button',`${devices.filter(d => d.account === name).length} 台设备`)
    view.onclick = () => { el('accounts').value = name; el('search').value = ''; render(); page(false); refresh().catch(err => notify(err.message)) }
    row.append(node('strong',name),view,choose)
    el('accountList').append(row)
  }
  updateIssue()
  const filter = el('accounts'), old = filter.value
  filter.replaceChildren(new Option('全部账号',''), ...accounts.map(a => new Option(a,a)))
  if (accounts.includes(old)) filter.value = old
  el('known').replaceChildren(...accounts.map(a => new Option(a,a)))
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
  if (!/^[0-9a-f]{32}$/.test(key)) throw Error('请输入完整的 32 位管理码。')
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
el('refresh').onclick = task(el('refresh'), async () => { await refresh(); notify('已刷新设备登记') })
el('cancel').onclick = () => el('editor').close()
el('change').onsubmit = task(el('confirm'), async () => {
  await request('remove', el('account').value.trim(), el('card').value.trim())
  el('editor').close()
  await refresh()
  notify('已撤销登记')
})
function updateIssue() {
  const reset = issued.has(el('username').value.trim())
  el('issue').textContent = reset ? '重置登录密钥' : '创建账号'
  el('accountHint').textContent = reset ? '更换公钥后所有设备都需使用新登录信息重新登录。' : '仅登记账号公钥。'
}
function clearLine() {
  el('publicKey').value = ''
  updateIssue()
}
el('username').oninput = clearLine
el('connection').onsubmit = task(el('issue'), async () => {
  const publicKey = el('publicKey').value.trim()
  const name = el('username').value.trim()
  const reset = issued.has(name)
  if (reset && !window.confirm(`确认重置 ${name} 的登录密钥？旧密钥将立即失效。`)) return
  await request(reset ? 'rotate' : 'create', name, publicKey)
  clearLine()
  notify('已登记账号公钥，请使用本地保存的登录信息登录。')
  issued.add(name)
  updateIssue()
  await refresh()
})
