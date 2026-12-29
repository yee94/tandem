const byId = id => document.getElementById(id)
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
const statusText = byId('status')
const line = byId('line')
let pair

byId('apply').onclick = async () => {
  byId('apply').disabled = true
  statusText.textContent = '正在申请…'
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
      statusText.textContent = '申请过于频繁，请一分钟后重试。'
      return
    }
    if (!response.ok) throw new Error()
    const { name, pin } = await response.json()
    if (!/^td-[0-9a-f]{20}$/.test(name) || !/^[0-9a-f]{64}$/.test(pin)) throw new Error()
    line.value = `${location.origin}/account ${pin} ${name} ${seed}`
    pair = undefined
    byId('name').textContent = `账号 ${name}`
    byId('welcome').hidden = true
    byId('issued').hidden = false
    statusText.textContent = ''
    byId('copy').focus()
  } catch (error) {
    statusText.textContent = error.name === 'NotSupportedError' ? '请使用支持 Ed25519 的新版浏览器。' : '申请未完成，请检查网络后重试。'
  } finally {
    byId('apply').disabled = false
  }
}
byId('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(line.value)
    statusText.textContent = '已复制，请保存后再关闭页面。'
  } catch {
    statusText.textContent = '请点「显示」，选中完整内容并复制。'
  }
}
byId('show').onclick = () => {
  line.type = line.type === 'password' ? 'text' : 'password'
  byId('show').textContent = line.type === 'password' ? '显示' : '隐藏'
  if (line.type === 'text') line.select()
}
window.addEventListener('pagehide', () => {
  line.value = ''
  line.type = 'password'
  byId('show').textContent = '显示'
  pair = undefined
  byId('issued').hidden = true
  byId('welcome').hidden = false
  statusText.textContent = ''
})
