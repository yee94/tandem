import { DurableObject } from 'cloudflare:workers'
import { authority } from './protocol.js'
import { directory } from './directory.js'

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
const reject = status => new Response(null, { status, headers })

export class Directory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    const sql = ctx.storage.sql
    sql.exec('CREATE TABLE IF NOT EXISTS identity (id INTEGER PRIMARY KEY, seed BLOB)')
    const [identity] = sql.exec('SELECT seed FROM identity WHERE id=1')
    const seed = identity ? new Uint8Array(identity.seed) : crypto.getRandomValues(new Uint8Array(32))
    if (!identity) sql.exec('INSERT INTO identity VALUES (1,?)', seed.buffer)
    this.server = authority(seed)
    this.registry = directory(sql)
  }

  async fetch(request) {
    if (request.method === 'GET') return Response.json({ pin: this.server.pin }, { headers })
    const data = new Uint8Array(await request.arrayBuffer())
    try {
      if (new URL(request.url).pathname === '/apply') {
        const name = this.registry.register(new TextDecoder().decode(data))
        return Response.json({ name, pin: this.server.pin }, { headers })
      }
      const now = Date.now()
      const intent = this.server.open(data, now)
      const answer = this.ctx.storage.transactionSync(() => this.registry.handle(intent, now))
      return new Response(answer, { headers })
    } catch {
      return reject(403)
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/node' && request.method === 'GET') {
      return env.DIRECTORY.getByName('tandem-v1').fetch(request)
    }
    const apply = url.pathname === '/apply'
    if (!apply && url.pathname !== '/account') return reject(404)
    if (request.method !== 'POST') return reject(405)
    if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1') return reject(403)
    const edgeClientIp = request.headers.get('CF-Connecting-IP') || 'local'
    // Only the site's reverse proxy can supply a client IP or use the public site's origin.
    const behindProxy = env.TRUSTED_PROXY_IPS?.split(',').includes(edgeClientIp)
    const expectedOrigin = behindProxy ? env.PUBLIC_ORIGIN : url.origin
    if (apply && request.headers.get('Origin') !== expectedOrigin) return reject(403)
    const size = Number(request.headers.get('Content-Length'))
    if (size > (apply ? 768 : 2097152)) return reject(413)
    if (!size || request.headers.has('Content-Encoding')) return reject(403)
    const limiter = apply ? env.SIGNUPS : env.REQUESTS
    const key = (behindProxy && request.headers.get('X-Tandem-Client-IP')) || edgeClientIp
    if (!(await limiter.limit({ key })).success) return reject(429)
    return env.DIRECTORY.getByName('tandem-v1').fetch(request)
  }
}
