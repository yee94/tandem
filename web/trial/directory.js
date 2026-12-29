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

  function register(body) {
    const [key, proof] = body.split(':')
    requireValid(/^[a-f0-9]{64}:[a-f0-9]{128}$/.test(body))
    verify(key, `Tandem/trial/v1|${key}`, proof)
    const name = 'td-' + crypto.randomUUID().replaceAll('-', '').slice(0, 20)
    run('INSERT INTO accounts VALUES (?,?) ON CONFLICT(public) DO NOTHING', name, key)
    return run('SELECT name FROM accounts WHERE public=?', key)[0].name
  }

  function handle({ op, account, mine, target, stamp, prove, reply }, now) {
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
    if (op === 'join' || op === 'revoke') {
      const [owner] = run('SELECT public FROM accounts WHERE name=?', account)
      requireValid(owner)
      const peer = prove(owner.public)
      if (op === 'join') {
        requireValid(peer === '-' && (!device || member))
        if (member) advance()
        else {
          requireValid(run('SELECT count(*) AS n FROM devices WHERE name=? AND card IS NOT NULL', account)[0].n < 256)
          run('INSERT INTO devices VALUES (?,?,?,?,?)', key, account, mine, mine.slice(69), stamp)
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
    const links = run(`SELECT * FROM links WHERE (a=? OR b=?) AND (ready OR created>=?) ORDER BY created`, mine, mine, now - 600000)
    const other = link => link.a === mine ? link.b : link.a
    const states = new Map(links.map(link => [other(link), link.ready ? 'ready' : link.sender === mine ? 'sent' : 'received']))
    if (op === 'discover' || op === 'inbox') {
      requireValid(target === '-')
      if (op === 'inbox') return respond(links.find(link => !link.ready && link.sender !== mine)?.sender ?? 'none')
      const peers = run('SELECT card FROM devices WHERE name=? AND card<>?', account, mine)
      return respond(peers.map(({ card }) => `${states.get(card) ?? 'new'} ${card}`).join('\n'))
    }
    requireValid(target !== mine && run('SELECT 1 FROM devices WHERE name=? AND card=?', account, target).length)
    if (op === 'check') return respond('ok')
    const state = states.get(target)
    if (op === 'desktop' || op === 'relay') {
      requireValid(state === 'ready')
      return respond('ready')
    }
    requireValid(op === 'pair' || op === 'forget')
    advance()
    const [a, b] = [mine, target].sort()
    if (op === 'forget') {
      run('DELETE FROM links WHERE a=? AND b=?', a, b)
      return respond('off')
    }
    const ready = state === 'received' || state === 'ready'
    run('INSERT OR REPLACE INTO links VALUES (?,?,?,?,?)', a, b, mine, Number(ready), now)
    return respond(ready ? 'ready' : 'offer')
  }
  return { register, handle }
}
