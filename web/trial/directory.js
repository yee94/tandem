import { deviceKey, requireValid, verify } from './protocol.js'

// The login operation carries only the device card. Keep a unique device index
// across accounts, including revoked keys, just like the self-hosted Relay.
export function directory(sql) {
  const run = (query, ...params) => [...sql.exec(query, ...params)]
  run('CREATE TABLE IF NOT EXISTS accounts (name TEXT PRIMARY KEY, public TEXT UNIQUE)')
  run(`CREATE TABLE IF NOT EXISTS devices (key TEXT PRIMARY KEY, name TEXT, card TEXT UNIQUE,
    host TEXT COLLATE NOCASE, stamp TEXT, UNIQUE(name, host))`)
  run('CREATE TABLE IF NOT EXISTS links (a TEXT, b TEXT, sender TEXT, ready INTEGER, created INTEGER, PRIMARY KEY(a,b))')
  run('CREATE INDEX IF NOT EXISTS incoming ON links(b)')
  run('CREATE TABLE IF NOT EXISTS domains (name TEXT PRIMARY KEY, revision INTEGER, box TEXT)')

  function register(body) {
    const [key, proof] = body.split(':')
    requireValid(/^[a-f0-9]{64}:[a-f0-9]{128}$/.test(body))
    verify(key, `Tandem/trial/v1|${key}`, proof)
    const name = 'td-' + crypto.randomUUID().replaceAll('-', '').slice(0, 20)
    run('INSERT INTO accounts VALUES (?,?) ON CONFLICT(public) DO NOTHING', name, key)
    return run('SELECT name FROM accounts WHERE public=?', key)[0].name
  }

  function handle({ op, account, mine, target, stamp, prove, reply }) {
    const key = deviceKey(mine)
    const [device] = run('SELECT * FROM devices WHERE key=?', key)
    if (op === 'login') {
      requireValid(device?.card === mine && target === '-')
      return reply(device.name, 'ok')
    }
    const member = device?.card === mine && device.name === account
    const respond = state => reply(account, state)
    function advance() {
      requireValid(stamp > device.stamp)
      run('UPDATE devices SET stamp=? WHERE key=?', stamp, key)
    }
    if (op === 'leave') {
      requireValid(target === '-' && (device?.name == null || device.name === account))
      if (device?.card) {
        advance()
        run('DELETE FROM links WHERE a=? OR b=?', device.card, device.card)
        // Keep the timestamp to reject stale joins. Revoked keys retain their account.
        run('UPDATE devices SET name=NULL, host=NULL, card=NULL WHERE key=?', key)
      }
      return respond('left')
    }
    if (op === 'join' || op === 'revoke') {
      const [owner] = run('SELECT public FROM accounts WHERE name=?', account)
      requireValid(owner)
      const peer = prove(owner.public)
      if (op === 'join') {
        requireValid(peer === '-' && (!device || member || (device.name === null && stamp > device.stamp)))
        if (member) advance()
        else {
          requireValid(run('SELECT count(*) AS n FROM devices WHERE name=? AND card IS NOT NULL', account)[0].n < 256)
          if (device) run('UPDATE devices SET name=?, card=?, host=?, stamp=? WHERE key=?', account, mine, mine.slice(69), stamp, key)
          else run('INSERT INTO devices VALUES (?,?,?,?,?)', key, account, mine, mine.slice(69), stamp)
        }
      } else {
        requireValid(member && peer !== mine && run('SELECT 1 FROM devices WHERE name=? AND card=?', account, peer).length)
        advance()
        run('UPDATE devices SET host=NULL, card=NULL WHERE card=?', peer)
        run('DELETE FROM links WHERE a=? OR b=?', peer, peer)
      }
      return respond('ok')
    }
    requireValid(member)
    if (op === 'domains' || op === 'putdomains') {
      const [row] = run('SELECT revision, box FROM domains WHERE name=?', account)
      const revision = row?.revision ?? 0
      if (op === 'domains') {
        requireValid(/^(0|[1-9]\d{0,14})$/.test(target))
        return respond(target === String(revision) ? 'same' : row ? `${revision}:${row.box}` : 'empty')
      }
      const parts = target.split(':')
      requireValid(parts.length === 2 && parts[1].length >= 82 && parts[1].length <= 2096000 &&
        parts[1].length % 2 === 0 && /^[0-9a-f]+$/.test(parts[1]))
      if (parts[0] !== String(revision + 1)) return respond('conflict')
      run('INSERT OR REPLACE INTO domains VALUES (?,?,?)', account, revision + 1, parts[1])
      return respond('saved')
    }
    if (op === 'discover') {
      requireValid(target === '-')
      const peers = run('SELECT card FROM devices WHERE name=? AND card<>?', account, mine)
      return respond(peers.map(({ card }) => `ready ${card}`).join('\n'))
    }
    requireValid(target !== mine && run('SELECT 1 FROM devices WHERE name=? AND card=?', account, target).length)
    if (op === 'check') return respond('ok')
    requireValid(op === 'desktop' || op === 'relay')
    return respond('ready')
  }
  return { register, handle }
}
