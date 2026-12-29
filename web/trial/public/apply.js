const byId = id => document.getElementById(id)
const i18n = window.TandemI18n
const t = (key, vars) => i18n.t(key, vars)
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
const statusText = byId('status')
const line = byId('line')
let pair
let issuedName = ''
let statusKey = ''

function setStatus(key) {
  statusKey = key
  statusText.textContent = key ? t(key) : ''
}

function renderDynamic() {
  if (issuedName) byId('name').textContent = t('issued.account', { name: issuedName })
  byId('show').textContent = t(line.type === 'password' ? 'issued.show' : 'issued.hide')
  statusText.textContent = statusKey ? t(statusKey) : ''
}

byId('apply').onclick = async () => {
  byId('apply').disabled = true
  setStatus('status.applying')
  try {
    pair ??= await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
    const key = hex(await crypto.subtle.exportKey('raw', pair.publicKey))
    const message = new TextEncoder().encode(`Tandem/trial/v1|${key}`)
    const signature = hex(await crypto.subtle.sign('Ed25519', pair.privateKey, message))
    const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey)
    const seed = hex(Uint8Array.from(atob(d.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0)))
    if (seed.length !== 64) throw new Error()
    const response = await fetch('/apply', { method: 'POST', body: `${key}:${signature}`, redirect: 'error', signal: AbortSignal.timeout(12000) })
    if (response.status === 429) {
      setStatus('status.rateLimited')
      return
    }
    if (!response.ok) throw new Error()
    const { name, pin } = await response.json()
    if (!/^td-[0-9a-f]{20}$/.test(name) || !/^[0-9a-f]{64}$/.test(pin)) throw new Error()
    line.value = `${location.origin}/account ${pin} ${name} ${seed}`
    pair = undefined
    issuedName = name
    byId('name').textContent = t('issued.account', { name })
    byId('welcome').hidden = true
    byId('issued').hidden = false
    setStatus('')
    byId('copy').focus()
  } catch (error) {
    setStatus(error.name === 'NotSupportedError' ? 'status.noEd25519' : 'status.failed')
  } finally {
    byId('apply').disabled = false
  }
}
byId('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(line.value)
    setStatus('status.copied')
  } catch {
    setStatus('status.copyFallback')
  }
}
byId('show').onclick = () => {
  line.type = line.type === 'password' ? 'text' : 'password'
  byId('show').textContent = t(line.type === 'password' ? 'issued.show' : 'issued.hide')
  if (line.type === 'text') line.select()
}
window.addEventListener('pagehide', () => {
  line.value = ''
  line.type = 'password'
  issuedName = ''
  byId('name').textContent = ''
  byId('show').textContent = t('issued.show')
  pair = undefined
  byId('issued').hidden = true
  byId('welcome').hidden = false
  setStatus('')
})

byId('lang').addEventListener('change', event => {
  i18n.setMode(event.target.value)
})
i18n.onChange(renderDynamic)
i18n.apply()
renderDynamic()
