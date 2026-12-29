'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const EXPECTED_LOCALES = ['en', 'zh', 'ja', 'ko', 'fr']
const HAN_RE = /\p{Script=Han}/u

function loadBrowserI18n(filePath) {
  const source = fs.readFileSync(filePath, 'utf8')
  const mod = { exports: {} }
  const fn = new Function('module', 'exports', source)
  fn(mod, mod.exports)
  return mod.exports
}

const CATALOGS = [
  {
    name: 'web/public (admin)',
    i18n: require('./public/i18n.js'),
    htmlPath: path.join(__dirname, 'public/index.html'),
    jsPath: path.join(__dirname, 'public/app.js')
  },
  {
    name: 'web/trial/public (trial)',
    i18n: loadBrowserI18n(path.join(__dirname, 'trial/public/i18n.js')),
    htmlPath: path.join(__dirname, 'trial/public/index.html'),
    jsPath: path.join(__dirname, 'trial/public/apply.js')
  }
]

function extractPlaceholders(str) {
  const matches = str.match(/\{[a-zA-Z0-9_]+\}/g) || []
  return [...new Set(matches)].sort()
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)) }
  }
}

for (const suite of CATALOGS) {
  test(`${suite.name}: 100% key parity, non-empty values, placeholder parity, no Han leak`, () => {
    const { LOCALES, MESSAGES } = suite.i18n
    assert.deepEqual(LOCALES, EXPECTED_LOCALES)
    assert.deepEqual(Object.keys(MESSAGES).sort(), [...EXPECTED_LOCALES].sort())

    const enKeys = Object.keys(MESSAGES.en).sort()
    assert.ok(enKeys.length > 0, 'en catalog must not be empty')

    for (const loc of EXPECTED_LOCALES) {
      const table = MESSAGES[loc]
      assert.deepEqual(Object.keys(table).sort(), enKeys, `${loc} keys must match en`)

      for (const key of enKeys) {
        const val = table[key]
        assert.equal(typeof val, 'string', `${loc}.${key} must be a string`)
        assert.ok(val.trim().length > 0, `${loc}.${key} must not be empty`)
        assert.deepEqual(
          extractPlaceholders(val),
          extractPlaceholders(MESSAGES.en[key]),
          `${loc}.${key} placeholders must match en`
        )
        if (loc === 'en' || loc === 'ko' || loc === 'fr') {
          assert.equal(HAN_RE.test(val), false, `${loc}.${key} must not contain Han characters: ${val}`)
        }
      }
    }
  })

  test(`${suite.name}: locale resolution, aliases (jp/kr), fallback, persistence, options`, () => {
    const { parseLocale, parsePreferredLocales, parseMode, createI18n, MESSAGES, STORAGE_KEY } = suite.i18n

    assert.equal(parseLocale('en-US'), 'en')
    assert.equal(parseLocale('zh-CN'), 'zh')
    assert.equal(parseLocale('zh_Hans_CN.UTF-8'), 'zh')
    assert.equal(parseLocale('ja-JP'), 'ja')
    assert.equal(parseLocale('jp'), 'ja')
    assert.equal(parseLocale('JP'), 'ja')
    assert.equal(parseLocale('ko-KR'), 'ko')
    assert.equal(parseLocale('kr'), 'ko')
    assert.equal(parseLocale('KR'), 'ko')
    assert.equal(parseLocale('fr-FR'), 'fr')
    assert.equal(parseLocale('fr_CA@euro'), 'fr')
    assert.equal(parseLocale('de-DE'), null)
    assert.equal(parseLocale('C'), null)
    assert.equal(parseLocale('POSIX'), null)
    assert.equal(parseLocale(''), null)

    assert.equal(parsePreferredLocales(['de-DE', 'fr-FR', 'en-US']), 'fr')
    assert.equal(parsePreferredLocales(['es-ES', 'jp']), 'ja')
    assert.equal(parsePreferredLocales(['it', 'kr']), 'ko')
    assert.equal(parsePreferredLocales(['de-DE', 'es-ES']), 'en')
    assert.equal(parsePreferredLocales('de;q=0.9, ja-JP;q=0.8, en;q=0.7'), 'ja')
    assert.equal(parsePreferredLocales(''), 'en')

    assert.equal(parseMode(''), 'system')
    assert.equal(parseMode('system'), 'system')
    assert.equal(parseMode('auto'), 'system')
    assert.equal(parseMode('jp'), 'ja')
    assert.equal(parseMode('kr'), 'ko')
    assert.equal(parseMode('unknown'), 'system')

    const storage = createMemoryStorage()
    const ctrl = createI18n(MESSAGES, {
      storage,
      navigator: { languages: ['de-DE', 'kr', 'en-US'], language: 'de-DE' },
      document: null
    })
    assert.equal(ctrl.getMode(), 'system')
    assert.equal(ctrl.getLocale(), 'ko')
    assert.equal(ctrl.getHtmlLang(), 'ko')

    const events = []
    const off = ctrl.onChange((loc, mode) => events.push({ loc, mode }))
    ctrl.setMode('jp')
    assert.equal(ctrl.getMode(), 'ja')
    assert.equal(ctrl.getLocale(), 'ja')
    assert.equal(storage.getItem(STORAGE_KEY), 'ja')
    assert.deepEqual(events, [{ loc: 'ja', mode: 'ja' }])
    off()

    const opts = ctrl.options()
    assert.equal(opts.length, 6)
    assert.equal(opts[0].value, 'system')
    assert.ok(opts[0].label.includes('한국어'))
    assert.deepEqual(
      opts.slice(1).map(o => [o.value, o.label]),
      [
        ['en', 'English'],
        ['zh', '简体中文'],
        ['ja', '日本語'],
        ['ko', '한국어'],
        ['fr', 'Français']
      ]
    )

    // Fallback when navigator has only unsupported locales
    const fallbackCtrl = createI18n(MESSAGES, {
      storage: createMemoryStorage(),
      navigator: { languages: ['es-ES', 'de-DE'], language: 'es-ES' },
      document: null
    })
    assert.equal(fallbackCtrl.getLocale(), 'en')
    assert.equal(fallbackCtrl.t('missing.key.example'), 'missing.key.example')
  })

  test(`${suite.name}: every data-i18n* attribute in HTML exists in catalog, CSP clean, no Han in HTML/JS`, () => {
    const html = fs.readFileSync(suite.htmlPath, 'utf8')
    const js = fs.readFileSync(suite.jsPath, 'utf8')
    const { MESSAGES } = suite.i18n

    const attrRe = /data-i18n(?:-(?:placeholder|aria-label|title))?="([^"]+)"/g
    const referenced = new Set()
    for (const match of html.matchAll(attrRe)) {
      referenced.add(match[1])
    }
    const jsKeyRe = /\b(?:t|notifyKey|setStatus)\(\s*'([a-z][a-zA-Z0-9_]*\.[a-zA-Z0-9_.]+)'/g
    for (const match of js.matchAll(jsKeyRe)) {
      referenced.add(match[1])
    }
    assert.ok(referenced.size > 0, 'HTML/JS must reference i18n keys')
    for (const key of referenced) {
      for (const loc of EXPECTED_LOCALES) {
        assert.ok(
          Object.prototype.hasOwnProperty.call(MESSAGES[loc], key),
          `Missing key "${key}" in ${suite.name} locale "${loc}"`
        )
      }
    }

    // Strict CSP checks: no inline <script> body and no inline on* event handlers in HTML
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, 'No inline <script> tags allowed')
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'No inline event handlers allowed in HTML')

    // No hardcoded Han strings left in HTML or JS outside i18n.js
    assert.equal(HAN_RE.test(html), false, `${suite.htmlPath} must not contain hardcoded Han characters`)
    assert.equal(HAN_RE.test(js), false, `${suite.jsPath} must not contain hardcoded Han characters`)
  })
}

test('web/public: template interpolation supports placeholders across all locales', () => {
  const admin = require('./public/i18n.js')
  for (const loc of EXPECTED_LOCALES) {
    const ctrl = admin.createI18n(admin.MESSAGES, {
      storage: createMemoryStorage({ [admin.STORAGE_KEY]: loc }),
      navigator: { languages: ['en'] },
      document: null
    })
    const countText = ctrl.t('devices.count', { devices: 3, accounts: 2 })
    assert.ok(countText.includes('3') && countText.includes('2'))
    assert.equal(countText.includes('{devices}'), false)
    assert.equal(countText.includes('{accounts}'), false)
  }
})

test('web/trial/public: template interpolation supports account name across all locales', () => {
  const trial = loadBrowserI18n(path.join(__dirname, 'trial/public/i18n.js'))
  for (const loc of EXPECTED_LOCALES) {
    const ctrl = trial.createI18n(trial.MESSAGES, {
      storage: createMemoryStorage({ [trial.STORAGE_KEY]: loc }),
      navigator: { languages: ['en'] },
      document: null
    })
    const text = ctrl.t('issued.account', { name: 'td-0123456789abcdef0123' })
    assert.ok(text.includes('td-0123456789abcdef0123'))
    assert.equal(text.includes('{name}'), false)
  }
})
