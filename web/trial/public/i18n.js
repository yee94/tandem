'use strict'
;(function (globalScope) {
  const STORAGE_KEY = 'tandem.language'
  const LOCALES = ['en', 'zh', 'ja', 'ko', 'fr']
  const HTML_LANG = { en: 'en', zh: 'zh-CN', ja: 'ja', ko: 'ko', fr: 'fr' }
  const NATIVE_NAMES = {
    en: 'English',
    zh: '简体中文',
    ja: '日本語',
    ko: '한국어',
    fr: 'Français'
  }

  const MESSAGES = {
    en: {
      'page.title': 'Tandem · Public Trial Node',
      'lang.label': 'Language',
      'lang.system': 'System',
      'header.badge': 'Public Trial Node',
      'welcome.title': 'One account to connect your devices',
      'welcome.desc': 'Paste the same login line on each computer. The first device joins directly; subsequent devices require approval on a signed-in computer.',
      'welcome.apply': 'Get Trial Account',
      'welcome.note': 'Keys are generated in this browser and cannot be recovered after leaving this page. Already have an account? Use your existing login info.',
      'issued.title': 'Save your login info',
      'issued.account': 'Account {name}',
      'issued.lineAria': 'Full login info',
      'issued.copy': 'Copy Login Info',
      'issued.show': 'Show',
      'issued.hide': 'Hide',
      'issued.note': 'Save the entire line in a password manager. Anyone holding it can request to join — only approve devices whose fingerprint matches. It cannot be recovered after refresh.',
      'steps.one': 'Open Tandem on each computer, paste the login info, and sign in.',
      'steps.two': 'On a signed-in computer, open Devices, verify the request fingerprint, and click Allow.',
      'steps.three': 'The trial node provides account and discovery services only. Accessing TCP services requires a self-hosted node with TDP2 support.',
      'faq.addSummary': 'Already have an account — how do I add a device?',
      'faq.addBody': 'Copy your original login info from your password manager. Applying again creates a separate account that cannot see devices on the old one. Give each computer a distinct hostname.',
      'faq.privacySummary': 'What does the public node store?',
      'faq.privacyBody': 'The node stores your account public key, device public keys, and hostnames. Device requests and replies are encrypted. Remote desktop and web traffic do not pass through this node. Trial usage is rate-limited.',
      'footer.selfHost': 'Self-Host',
      'status.applying': 'Applying…',
      'status.rateLimited': 'Too many requests. Please try again in a minute.',
      'status.noEd25519': 'Please use a newer browser that supports Ed25519.',
      'status.failed': 'Could not complete the request. Check your network and try again.',
      'status.copied': 'Copied. Save it before closing this page.',
      'status.copyFallback': 'Click Show, select the full line, and copy it.'
    },
    zh: {
      'page.title': 'Tandem · 公共试用节点',
      'lang.label': '语言',
      'lang.system': '跟随系统',
      'header.badge': '公共试用节点',
      'welcome.title': '一个账号，连接你的设备',
      'welcome.desc': '每台电脑粘贴同一行登录信息。首台直接加入，后续设备需在已登录电脑上允许。',
      'welcome.apply': '申请试用账号',
      'welcome.note': '密钥在此浏览器生成，离开页面后无法找回。已有账号？请直接使用原来的登录信息。',
      'issued.title': '保存你的登录信息',
      'issued.account': '账号 {name}',
      'issued.lineAria': '完整登录信息',
      'issued.copy': '复制登录信息',
      'issued.show': '显示',
      'issued.hide': '隐藏',
      'issued.note': '请把完整的一行存入密码管理器。持有人可申请加入，请只批准指纹匹配的设备。刷新后无法找回。',
      'steps.one': '在每台电脑打开 Tandem，粘贴登录信息并登录。',
      'steps.two': '在已登录电脑的「设备」页核对申请指纹，点击「允许」。',
      'steps.three': '试用节点仅提供账号与发现服务。访问 TCP 服务需要支持 TDP2 的自部署节点。',
      'faq.addSummary': '已有账号，怎么添加设备？',
      'faq.addBody': '从密码管理器复制原来的登录信息。重新申请会创建独立账号，无法发现旧账号的设备。请为各台电脑设置不同的主机名。',
      'faq.privacySummary': '公共节点会保存什么？',
      'faq.privacyBody': '节点保存账号公钥、设备公钥和主机名。设备请求和回复均加密。远程桌面和 Web 流量不经过此节点。试用服务有访问频率限制。',
      'footer.selfHost': '自己部署',
      'status.applying': '正在申请…',
      'status.rateLimited': '申请过于频繁，请一分钟后重试。',
      'status.noEd25519': '请使用支持 Ed25519 的新版浏览器。',
      'status.failed': '申请未完成，请检查网络后重试。',
      'status.copied': '已复制，请保存后再关闭页面。',
      'status.copyFallback': '请点「显示」，选中完整内容并复制。'
    },
    ja: {
      'page.title': 'Tandem · パブリック試用ノード',
      'lang.label': '言語',
      'lang.system': 'システム',
      'header.badge': 'パブリック試用ノード',
      'welcome.title': '1 つのアカウントでデバイスを接続',
      'welcome.desc': '各パソコンに同じログイン情報を貼り付けます。最初のデバイスはそのまま参加し、以降のデバイスはログイン済みのパソコンで許可が必要です。',
      'welcome.apply': '試用アカウントを取得',
      'welcome.note': '鍵はこのブラウザ内で生成され、ページを離れると復元できません。すでにアカウントをお持ちの場合は、以前のログイン情報をそのまま使用してください。',
      'issued.title': 'ログイン情報を保存してください',
      'issued.account': 'アカウント {name}',
      'issued.lineAria': '完全なログイン情報',
      'issued.copy': 'ログイン情報をコピー',
      'issued.show': '表示',
      'issued.hide': '隠す',
      'issued.note': 'この 1 行すべてをパスワードマネージャーに保存してください。これを持つ人は参加を申請できるため、フィンガープリントが一致するデバイスのみ承認してください。更新後は復元できません。',
      'steps.one': '各パソコンで Tandem を開き、ログイン情報を貼り付けてサインインします。',
      'steps.two': 'ログイン済みのパソコンで「デバイス」を開き、申請のフィンガープリントを確認して「許可」をクリックします。',
      'steps.three': '試用ノードはアカウントと検出サービスのみを提供します。TCP サービスへのアクセスには TDP2 対応のセルフホストノードが必要です。',
      'faq.addSummary': 'すでにアカウントがある場合、デバイスを追加するには？',
      'faq.addBody': 'パスワードマネージャーから元のログイン情報をコピーしてください。再申請すると別アカウントが作成され、以前のデバイスは表示されません。各パソコンには異なるホスト名を設定してください。',
      'faq.privacySummary': 'パブリックノードは何を保存しますか？',
      'faq.privacyBody': 'アカウント公開鍵、デバイス公開鍵、ホスト名のみを保存します。デバイス間のリクエストと応答は暗号化されます。リモートデスクトップや Web トラフィックはこのノードを経由しません。試用サービスにはレート制限があります。',
      'footer.selfHost': 'セルフホスト',
      'status.applying': '申請中…',
      'status.rateLimited': 'リクエストが多すぎます。1 分後にもう一度お試しください。',
      'status.noEd25519': 'Ed25519 に対応した最新のブラウザをご利用ください。',
      'status.failed': '申請を完了できませんでした。ネットワークを確認して再試行してください。',
      'status.copied': 'コピーしました。ページを閉じる前に保存してください。',
      'status.copyFallback': '「表示」をクリックし、全文を選択してコピーしてください。'
    },
    ko: {
      'page.title': 'Tandem · 공개 체험 노드',
      'lang.label': '언어',
      'lang.system': '시스템',
      'header.badge': '공개 체험 노드',
      'welcome.title': '하나의 계정으로 모든 기기를 연결하세요',
      'welcome.desc': '각 컴퓨터에 같은 로그인 정보를 붙여넣으세요. 첫 번째 기기는 바로 참여하며, 이후 기기는 이미 로그인된 컴퓨터에서 허용해야 합니다.',
      'welcome.apply': '체험 계정 신청',
      'welcome.note': '키는 이 브라우저에서 생성되며 페이지를 떠나면 복구할 수 없습니다. 이미 계정이 있다면 기존 로그인 정보를 그대로 사용하세요.',
      'issued.title': '로그인 정보를 저장하세요',
      'issued.account': '계정 {name}',
      'issued.lineAria': '전체 로그인 정보',
      'issued.copy': '로그인 정보 복사',
      'issued.show': '표시',
      'issued.hide': '숨기기',
      'issued.note': '전체 한 줄을 비밀번호 관리자에 저장하세요. 이 정보를 가진 사람은 참여를 요청할 수 있으므로 지문이 일치하는 기기만 승인하세요. 새로고침 후에는 복구할 수 없습니다.',
      'steps.one': '각 컴퓨터에서 Tandem을 열고 로그인 정보를 붙여넣어 로그인하세요.',
      'steps.two': '이미 로그인된 컴퓨터의 「기기」 페이지에서 요청 지문을 확인하고 「허용」을 클릭하세요.',
      'steps.three': '체험 노드는 계정 및 기기 탐색 서비스만 제공합니다. TCP 서비스에 접속하려면 TDP2를 지원하는 자체 호스팅 노드가 필요합니다.',
      'faq.addSummary': '이미 계정이 있는데 기기를 어떻게 추가하나요?',
      'faq.addBody': '비밀번호 관리자에서 기존 로그인 정보를 복사하세요. 다시 신청하면 별도의 계정이 생성되어 기존 계정의 기기를 찾을 수 없습니다. 각 컴퓨터에는 서로 다른 호스트 이름을 설정하세요.',
      'faq.privacySummary': '공개 노드는 무엇을 저장하나요?',
      'faq.privacyBody': '노드는 계정 공개 키, 기기 공개 키, 호스트 이름만 저장합니다. 기기 요청과 응답은 모두 암호화됩니다. 원격 데스크톱 및 웹 트래픽은 이 노드를 거치지 않습니다. 체험 서비스에는 요청 빈도 제한이 있습니다.',
      'footer.selfHost': '자체 호스팅',
      'status.applying': '신청 중…',
      'status.rateLimited': '요청이 너무 많습니다. 1분 후에 다시 시도해 주세요.',
      'status.noEd25519': 'Ed25519를 지원하는 최신 브라우저를 사용해 주세요.',
      'status.failed': '신청을 완료하지 못했습니다. 네트워크를 확인한 뒤 다시 시도해 주세요.',
      'status.copied': '복사되었습니다. 페이지를 닫기 전에 저장하세요.',
      'status.copyFallback': '「표시」를 누른 뒤 전체 내용을 선택해 복사하세요.'
    },
    fr: {
      'page.title': 'Tandem · Nœud d’essai public',
      'lang.label': 'Langue',
      'lang.system': 'Système',
      'header.badge': 'Nœud d’essai public',
      'welcome.title': 'Un seul compte pour connecter vos appareils',
      'welcome.desc': 'Collez la même ligne de connexion sur chaque ordinateur. Le premier appareil rejoint directement ; les suivants doivent être approuvés depuis un ordinateur déjà connecté.',
      'welcome.apply': 'Obtenir un compte d’essai',
      'welcome.note': 'Les clés sont générées dans ce navigateur et ne peuvent pas être récupérées après avoir quitté cette page. Vous avez déjà un compte ? Utilisez votre ligne de connexion existante.',
      'issued.title': 'Enregistrez vos informations de connexion',
      'issued.account': 'Compte {name}',
      'issued.lineAria': 'Ligne de connexion complète',
      'issued.copy': 'Copier la connexion',
      'issued.show': 'Afficher',
      'issued.hide': 'Masquer',
      'issued.note': 'Enregistrez la ligne entière dans un gestionnaire de mots de passe. Toute personne la possédant peut demander à rejoindre : n’approuvez que les appareils dont l’empreinte correspond. Elle est irrécupérable après actualisation.',
      'steps.one': 'Ouvrez Tandem sur chaque ordinateur, collez la ligne de connexion et connectez-vous.',
      'steps.two': 'Sur un ordinateur déjà connecté, ouvrez Appareils, vérifiez l’empreinte de la demande et cliquez sur Autoriser.',
      'steps.three': 'Le nœud d’essai fournit uniquement le compte et la découverte. L’accès aux services TCP nécessite un nœud auto-hébergé prenant en charge TDP2.',
      'faq.addSummary': 'J’ai déjà un compte, comment ajouter un appareil ?',
      'faq.addBody': 'Copiez votre ligne de connexion d’origine depuis votre gestionnaire de mots de passe. Une nouvelle demande crée un compte distinct qui ne verra pas les anciens appareils. Donnez un nom d’hôte unique à chaque ordinateur.',
      'faq.privacySummary': 'Que conserve le nœud public ?',
      'faq.privacyBody': 'Le nœud stocke la clé publique du compte, les clés publiques des appareils et les noms d’hôte. Les requêtes et réponses sont chiffrées. Le bureau à distance et le trafic Web ne transitent pas par ce nœud. Le service d’essai est soumis à une limite de débit.',
      'footer.selfHost': 'Auto-héberger',
      'status.applying': 'Demande en cours…',
      'status.rateLimited': 'Trop de demandes. Veuillez réessayer dans une minute.',
      'status.noEd25519': 'Veuillez utiliser un navigateur récent prenant en charge Ed25519.',
      'status.failed': 'Impossible de finaliser la demande. Vérifiez votre réseau et réessayez.',
      'status.copied': 'Copié. Enregistrez-la avant de fermer cette page.',
      'status.copyFallback': 'Cliquez sur Afficher, sélectionnez toute la ligne et copiez-la.'
    }
  }

  function parseLocale(raw) {
    if (typeof raw !== 'string') return null
    const cleaned = raw.trim().replace(/^["'(]+|["')]+$/g, '').split(';')[0].split('.')[0].split('@')[0]
    if (!cleaned) return null
    const primary = cleaned.split(/[-_]/)[0].toLowerCase()
    if (primary === 'en') return 'en'
    if (primary === 'zh') return 'zh'
    if (primary === 'ja' || primary === 'jp') return 'ja'
    if (primary === 'ko' || primary === 'kr') return 'ko'
    if (primary === 'fr') return 'fr'
    return null
  }

  function parsePreferredLocales(input) {
    const tokens = Array.isArray(input)
      ? input
      : typeof input === 'string'
        ? input.split(/[,;\n:]/)
        : []
    for (const token of tokens) {
      const match = parseLocale(token)
      if (match) return match
    }
    return 'en'
  }

  function parseMode(raw) {
    if (typeof raw !== 'string') return 'system'
    const normalized = raw.trim().toLowerCase()
    if (!normalized || normalized === 'system' || normalized === 'auto') return 'system'
    return parseLocale(normalized) || 'system'
  }

  function createI18n(messages, env) {
    const cfg = env || {}
    const storage = 'storage' in cfg ? cfg.storage : (typeof window !== 'undefined' ? window.localStorage : null)
    const nav = 'navigator' in cfg ? cfg.navigator : (typeof navigator !== 'undefined' ? navigator : null)
    const doc = 'document' in cfg ? cfg.document : (typeof document !== 'undefined' ? document : null)
    const listeners = new Set()

    function readStoredMode() {
      try {
        return parseMode(storage && storage.getItem ? storage.getItem(STORAGE_KEY) : null)
      } catch {
        return 'system'
      }
    }

    function writeStoredMode(next) {
      try {
        if (storage && storage.setItem) storage.setItem(STORAGE_KEY, next)
      } catch {}
    }

    let mode = readStoredMode()

    function getSystemLocale() {
      if (!nav) return 'en'
      if (Array.isArray(nav.languages) && nav.languages.length) {
        return parsePreferredLocales(nav.languages)
      }
      return parsePreferredLocales(nav.language || '')
    }

    function getMode() {
      return mode
    }

    function getLocale() {
      return mode === 'system' ? getSystemLocale() : mode
    }

    function getHtmlLang() {
      return HTML_LANG[getLocale()] || 'en'
    }

    function t(key, vars) {
      const loc = getLocale()
      const table = messages[loc] || messages.en
      const template = Object.prototype.hasOwnProperty.call(table, key)
        ? table[key]
        : Object.prototype.hasOwnProperty.call(messages.en, key)
          ? messages.en[key]
          : key
      if (!vars) return template
      return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => (
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
      ))
    }

    function options() {
      const sysLocale = getSystemLocale()
      return [
        { value: 'system', label: `${t('lang.system')} (${NATIVE_NAMES[sysLocale]})` },
        ...LOCALES.map(code => ({ value: code, label: NATIVE_NAMES[code] }))
      ]
    }

    function syncSelects(root) {
      const scope = root || doc
      if (!scope || !scope.querySelectorAll) return
      const opts = options()
      for (const select of scope.querySelectorAll('select.lang-select')) {
        select.replaceChildren(...opts.map(item => {
          const option = (doc || scope).createElement('option')
          option.value = item.value
          option.textContent = item.label
          return option
        }))
        select.value = mode
      }
    }

    function apply(root) {
      const scope = root || doc
      if (!scope) return
      if (doc && doc.documentElement) {
        doc.documentElement.lang = getHtmlLang()
      }
      if (doc && Object.prototype.hasOwnProperty.call(messages.en, 'page.title')) {
        doc.title = t('page.title')
      }
      if (scope.querySelectorAll) {
        for (const node of scope.querySelectorAll('[data-i18n]')) {
          node.textContent = t(node.dataset.i18n)
        }
        for (const node of scope.querySelectorAll('[data-i18n-placeholder]')) {
          node.placeholder = t(node.dataset.i18nPlaceholder)
        }
        for (const node of scope.querySelectorAll('[data-i18n-aria-label]')) {
          node.setAttribute('aria-label', t(node.dataset.i18nAriaLabel))
        }
        for (const node of scope.querySelectorAll('[data-i18n-title]')) {
          node.title = t(node.dataset.i18nTitle)
        }
      }
      syncSelects(scope)
    }

    function notifyListeners() {
      const loc = getLocale()
      for (const fn of listeners) fn(loc, mode)
    }

    function setMode(next) {
      const resolved = parseMode(next)
      mode = resolved
      writeStoredMode(resolved)
      apply()
      notifyListeners()
      return getLocale()
    }

    function onChange(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    }

    return {
      STORAGE_KEY,
      LOCALES,
      HTML_LANG,
      NATIVE_NAMES,
      MESSAGES: messages,
      parseLocale,
      parsePreferredLocales,
      parseMode,
      createI18n,
      getMode,
      setMode,
      getSystemLocale,
      getLocale,
      getHtmlLang,
      t,
      options,
      syncSelects,
      apply,
      onChange
    }
  }

  const instance = createI18n(MESSAGES)

  if (typeof window !== 'undefined') {
    window.TandemI18n = instance
    window.addEventListener('languagechange', () => {
      if (instance.getMode() === 'system') {
        instance.setMode('system')
      }
    })
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = instance
  } else if (globalScope && typeof window === 'undefined') {
    globalScope.TandemI18n = instance
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
