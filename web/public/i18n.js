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
      'page.title': 'Tandem · Relay Admin',
      'lang.label': 'Language',
      'lang.system': 'System',
      'theme.toggle': 'Toggle theme',
      'gate.title': 'Manage Relay',
      'gate.subtitle': 'Enter the admin code from this startup. The console locks automatically 30 minutes after launch.',
      'gate.codeLabel': 'Temporary admin code',
      'gate.codePlaceholder': 'Paste 32-character admin code',
      'gate.unlock': 'Unlock Console',
      'gate.helpSummary': 'How do I get the admin code?',
      'gate.helpText': 'Run this in your server Compose directory:',
      'nav.accounts': 'Accounts',
      'nav.devices': 'Devices',
      'nav.lock': 'Lock Console',
      'devices.title': 'Devices',
      'devices.refresh': 'Refresh',
      'devices.new': 'Register Manually',
      'devices.searchAria': 'Search devices',
      'devices.searchPlaceholder': 'Search devices, accounts, or public keys',
      'devices.filterAria': 'Filter by account',
      'devices.filterAll': 'All accounts',
      'devices.count': '{devices} devices · {accounts} accounts',
      'devices.emptyTitle': 'No devices yet',
      'devices.emptyBody': 'Once a user pastes their account login info on a new device, it will join automatically.',
      'devices.noMatch': 'No matching devices. Try a different search or account.',
      'devices.colName': 'Device',
      'devices.colAccount': 'Account',
      'devices.colFingerprint': 'Public Key',
      'devices.colActions': 'Actions',
      'devices.copyCard': 'Copy Card',
      'devices.revoke': 'Revoke',
      'accounts.title': 'Accounts',
      'accounts.createHeading': 'Create Account',
      'accounts.createDesc': 'Each user only needs to be provisioned once. Paste the same login line on their devices to discover each other automatically.',
      'accounts.nameLabel': 'Account name',
      'accounts.namePlaceholder': 'e.g. studio',
      'accounts.pinLabel': 'Server public key',
      'accounts.urlLabel': 'Client HTTPS URL',
      'accounts.urlPlaceholder': 'https://auth.example.com/account',
      'accounts.hintCreate': 'Double-check the HTTPS URL. The login key is shown only once.',
      'accounts.hintReset': 'After resetting, the old login info can no longer add new devices. Existing devices still work; revoke lost ones individually.',
      'accounts.submitCreate': 'Create Account',
      'accounts.submitReset': 'Reset Login Key',
      'accounts.shareWarn': 'Save this to a password manager right away and send it only through an encrypted channel. It cannot be viewed again after leaving this page.',
      'accounts.copyLine': 'Copy Login Info',
      'accounts.dismiss': 'Clear',
      'accounts.existingHeading': 'Existing Accounts · {count}',
      'accounts.manageKey': 'Manage Key',
      'accounts.enableLogin': 'Enable Login',
      'accounts.deviceCount': '{count} devices',
      'accounts.confirmReset': 'Reset the login key for {name}? The previous key will stop working immediately.',
      'dialog.cardLabel': 'Device card',
      'dialog.cardPlaceholder': 'td1.<public-key>.<device-name>',
      'dialog.cancel': 'Cancel',
      'dialog.addTitle': 'Register Device',
      'dialog.addHint': 'Verify the hostname and public key with the device owner. Enter a new account name to register it for the first time.',
      'dialog.addConfirm': 'Register Device',
      'dialog.revokeTitle': 'Revoke {name}?',
      'dialog.revokeHint': 'This device will no longer be able to sign in and will lose access.',
      'dialog.revokeConfirm': 'Revoke Device',
      'err.unreachable': 'Cannot reach the admin console. Check your SSH tunnel or restart tandem-web.',
      'err.locked': 'Console is locked.',
      'err.failed': 'Operation failed. Please check the server status.',
      'err.invalidCode': 'Please enter the full 32-character admin code.',
      'notice.copied': 'Copied',
      'prompt.copy': 'Copy manually',
      'notice.refreshed': 'Device registry refreshed',
      'notice.revoked': 'Registration revoked',
      'notice.registered': 'Device registered'
    },
    zh: {
      'page.title': 'Tandem · Relay 管理',
      'lang.label': '语言',
      'lang.system': '跟随系统',
      'theme.toggle': '切换主题',
      'gate.title': '管理 Relay',
      'gate.subtitle': '输入本次启动的管理码。后台会在启动 30 分钟后自动关闭。',
      'gate.codeLabel': '临时管理码',
      'gate.codePlaceholder': '粘贴 32 位管理码',
      'gate.unlock': '进入管理后台',
      'gate.helpSummary': '如何获取管理码？',
      'gate.helpText': '在服务器的 Compose 目录执行',
      'nav.accounts': '账号管理',
      'nav.devices': '设备管理',
      'nav.lock': '锁定后台',
      'devices.title': '设备管理',
      'devices.refresh': '刷新',
      'devices.new': '手动登记',
      'devices.searchAria': '搜索设备',
      'devices.searchPlaceholder': '搜索设备、账号或公钥',
      'devices.filterAria': '筛选账号',
      'devices.filterAll': '全部账号',
      'devices.count': '{devices} 台设备 · {accounts} 个账号',
      'devices.emptyTitle': '暂无设备',
      'devices.emptyBody': '用户在新设备上粘贴账号登录信息后，设备会自动加入。',
      'devices.noMatch': '没有匹配的设备，请更换搜索词或账号。',
      'devices.colName': '设备名称',
      'devices.colAccount': '所属账号',
      'devices.colFingerprint': '公钥指纹',
      'devices.colActions': '操作',
      'devices.copyCard': '复制设备标识',
      'devices.revoke': '撤销',
      'accounts.title': '账号管理',
      'accounts.createHeading': '开通账号',
      'accounts.createDesc': '每位用户只需开通一次。在自己的设备上使用同一行登录信息，登录后自动发现同账号设备。',
      'accounts.nameLabel': '账号名',
      'accounts.namePlaceholder': '例如 studio',
      'accounts.pinLabel': '服务器公钥',
      'accounts.urlLabel': '客户端使用的 HTTPS 地址',
      'accounts.urlPlaceholder': 'https://auth.example.com/account',
      'accounts.hintCreate': '请核对 HTTPS 地址，登录密钥仅显示一次。',
      'accounts.hintReset': '重置后旧登录信息不能再加入新设备。已登记设备仍可使用，丢失的设备需单独撤销。',
      'accounts.submitCreate': '创建账号',
      'accounts.submitReset': '重置登录密钥',
      'accounts.shareWarn': '请立即保存到密码管理器，只通过加密渠道发给账号持有人。离开此页后无法再次查看。',
      'accounts.copyLine': '复制登录信息',
      'accounts.dismiss': '清除',
      'accounts.existingHeading': '已有账号 · {count}',
      'accounts.manageKey': '管理密钥',
      'accounts.enableLogin': '开通登录',
      'accounts.deviceCount': '{count} 台设备',
      'accounts.confirmReset': '确认重置 {name} 的登录密钥？旧密钥将立即失效。',
      'dialog.cardLabel': '设备标识',
      'dialog.cardPlaceholder': 'td1.公钥.设备名',
      'dialog.cancel': '取消',
      'dialog.addTitle': '登记设备',
      'dialog.addHint': '请与设备持有人核对主机名和公钥。填写新账号名即可首次登记。',
      'dialog.addConfirm': '登记设备',
      'dialog.revokeTitle': '撤销 {name} 的登记？',
      'dialog.revokeHint': '这台设备将无法登录，设备访问权限也会失效。',
      'dialog.revokeConfirm': '确认撤销',
      'err.unreachable': '无法连接管理后台。请检查 SSH 隧道或重新启动 tandem-web。',
      'err.locked': '后台已锁定。',
      'err.failed': '操作失败，请检查后台状态。',
      'err.invalidCode': '请输入完整的 32 位管理码。',
      'notice.copied': '已复制',
      'prompt.copy': '请手动复制',
      'notice.refreshed': '已刷新设备登记',
      'notice.revoked': '已撤销登记',
      'notice.registered': '设备已登记'
    },
    ja: {
      'page.title': 'Tandem · Relay 管理',
      'lang.label': '言語',
      'lang.system': 'システム',
      'theme.toggle': 'テーマを切替',
      'gate.title': 'Relay を管理',
      'gate.subtitle': '今回の起動時に発行された管理コードを入力してください。管理画面は起動から 30 分後に自動的に終了します。',
      'gate.codeLabel': '一時管理コード',
      'gate.codePlaceholder': '32 文字の管理コードを貼り付け',
      'gate.unlock': '管理画面に入る',
      'gate.helpSummary': '管理コードの取得方法は？',
      'gate.helpText': 'サーバーの Compose ディレクトリで次を実行してください',
      'nav.accounts': 'アカウント',
      'nav.devices': 'デバイス',
      'nav.lock': 'ロック',
      'devices.title': 'デバイス管理',
      'devices.refresh': '更新',
      'devices.new': '手動登録',
      'devices.searchAria': 'デバイスを検索',
      'devices.searchPlaceholder': 'デバイス、アカウント、または公開鍵を検索',
      'devices.filterAria': 'アカウントで絞り込み',
      'devices.filterAll': 'すべてのアカウント',
      'devices.count': '{devices} 台のデバイス · {accounts} 件のアカウント',
      'devices.emptyTitle': 'デバイスはまだありません',
      'devices.emptyBody': 'ユーザーが新しいデバイスにアカウントのログイン情報を貼り付けると、自動的に追加されます。',
      'devices.noMatch': '一致するデバイスがありません。検索語またはアカウントを変更してください。',
      'devices.colName': 'デバイス名',
      'devices.colAccount': 'アカウント',
      'devices.colFingerprint': '公開鍵',
      'devices.colActions': '操作',
      'devices.copyCard': 'ID をコピー',
      'devices.revoke': '取消',
      'accounts.title': 'アカウント管理',
      'accounts.createHeading': 'アカウントを作成',
      'accounts.createDesc': 'ユーザーごとの作成は 1 回だけです。各デバイスで同じログイン情報を入力すると、同じアカウントのデバイスを自動検出します。',
      'accounts.nameLabel': 'アカウント名',
      'accounts.namePlaceholder': '例: studio',
      'accounts.pinLabel': 'サーバー公開鍵',
      'accounts.urlLabel': 'クライアント用 HTTPS URL',
      'accounts.urlPlaceholder': 'https://auth.example.com/account',
      'accounts.hintCreate': 'HTTPS URL を確認してください。ログインキーは一度しか表示されません。',
      'accounts.hintReset': 'リセット後、古いログイン情報では新しいデバイスを追加できません。登録済みデバイスは引き続き利用できます。紛失したデバイスは個別に取消してください。',
      'accounts.submitCreate': 'アカウント作成',
      'accounts.submitReset': 'キーをリセット',
      'accounts.shareWarn': 'すぐにパスワードマネージャーへ保存し、暗号化された経路でのみ共有してください。このページを離れると再表示できません。',
      'accounts.copyLine': 'ログイン情報をコピー',
      'accounts.dismiss': 'クリア',
      'accounts.existingHeading': '登録済みアカウント · {count}',
      'accounts.manageKey': 'キー管理',
      'accounts.enableLogin': 'ログイン有効化',
      'accounts.deviceCount': '{count} 台のデバイス',
      'accounts.confirmReset': '{name} のログインキーをリセットしますか？古いキーは直ちに無効になります。',
      'dialog.cardLabel': 'デバイス識別子',
      'dialog.cardPlaceholder': 'td1.公開鍵.デバイス名',
      'dialog.cancel': 'キャンセル',
      'dialog.addTitle': 'デバイスを登録',
      'dialog.addHint': '所有者とホスト名・公開鍵を確認してください。新しいアカウント名を入力すると初回登録できます。',
      'dialog.addConfirm': '登録する',
      'dialog.revokeTitle': '{name} の登録を取消しますか？',
      'dialog.revokeHint': 'このデバイスはログインできなくなり、アクセス権も失われます。',
      'dialog.revokeConfirm': '登録を取消',
      'err.unreachable': '管理コンソールに接続できません。SSH トンネルを確認するか tandem-web を再起動してください。',
      'err.locked': 'コンソールはロックされています。',
      'err.failed': '操作に失敗しました。サーバーの状態を確認してください。',
      'err.invalidCode': '32 文字の管理コードをすべて入力してください。',
      'notice.copied': 'コピーしました',
      'prompt.copy': '手動でコピーしてください',
      'notice.refreshed': 'デバイス一覧を更新しました',
      'notice.revoked': '登録を取消しました',
      'notice.registered': 'デバイスを登録しました'
    },
    ko: {
      'page.title': 'Tandem · Relay 관리',
      'lang.label': '언어',
      'lang.system': '시스템',
      'theme.toggle': '테마 전환',
      'gate.title': 'Relay 관리',
      'gate.subtitle': '이번 실행에서 발급된 관리 코드를 입력하세요. 관리 콘솔은 실행 후 30분이 지나면 자동으로 종료됩니다.',
      'gate.codeLabel': '임시 관리 코드',
      'gate.codePlaceholder': '32자리 관리 코드 붙여넣기',
      'gate.unlock': '관리 콘솔 열기',
      'gate.helpSummary': '관리 코드는 어떻게 확인하나요?',
      'gate.helpText': '서버의 Compose 디렉터리에서 다음을 실행하세요',
      'nav.accounts': '계정 관리',
      'nav.devices': '기기 관리',
      'nav.lock': '콘솔 잠금',
      'devices.title': '기기 관리',
      'devices.refresh': '새로고침',
      'devices.new': '수동 등록',
      'devices.searchAria': '기기 검색',
      'devices.searchPlaceholder': '기기, 계정 또는 공개 키 검색',
      'devices.filterAria': '계정 필터',
      'devices.filterAll': '전체 계정',
      'devices.count': '기기 {devices}대 · 계정 {accounts}개',
      'devices.emptyTitle': '등록된 기기가 없습니다',
      'devices.emptyBody': '사용자가 새 기기에 계정 로그인 정보를 붙여넣으면 기기가 자동으로 추가됩니다.',
      'devices.noMatch': '일치하는 기기가 없습니다. 검색어나 계정을 변경해 보세요.',
      'devices.colName': '기기 이름',
      'devices.colAccount': '계정',
      'devices.colFingerprint': '공개 키',
      'devices.colActions': '작업',
      'devices.copyCard': '기기 ID 복사',
      'devices.revoke': '해지',
      'accounts.title': '계정 관리',
      'accounts.createHeading': '계정 개설',
      'accounts.createDesc': '사용자마다 한 번만 개설하면 됩니다. 각 기기에 동일한 로그인 정보를 입력하면 같은 계정의 기기를 자동으로 찾습니다.',
      'accounts.nameLabel': '계정 이름',
      'accounts.namePlaceholder': '예: studio',
      'accounts.pinLabel': '서버 공개 키',
      'accounts.urlLabel': '클라이언트용 HTTPS 주소',
      'accounts.urlPlaceholder': 'https://auth.example.com/account',
      'accounts.hintCreate': 'HTTPS 주소를 확인하세요. 로그인 키는 한 번만 표시됩니다.',
      'accounts.hintReset': '재설정 후에는 기존 로그인 정보로 새 기기를 추가할 수 없습니다. 등록된 기기는 계속 사용할 수 있으며, 분실된 기기는 개별 해지하세요.',
      'accounts.submitCreate': '계정 생성',
      'accounts.submitReset': '로그인 키 재설정',
      'accounts.shareWarn': '지금 바로 비밀번호 관리자에 저장하고 암호화된 경로로만 전달하세요. 이 페이지를 떠나면 다시 볼 수 없습니다.',
      'accounts.copyLine': '로그인 정보 복사',
      'accounts.dismiss': '지우기',
      'accounts.existingHeading': '기존 계정 · {count}',
      'accounts.manageKey': '키 관리',
      'accounts.enableLogin': '로그인 개설',
      'accounts.deviceCount': '기기 {count}대',
      'accounts.confirmReset': '{name} 계정의 로그인 키를 재설정할까요? 기존 키는 즉시 무효화됩니다.',
      'dialog.cardLabel': '기기 식별자',
      'dialog.cardPlaceholder': 'td1.공개키.기기명',
      'dialog.cancel': '취소',
      'dialog.addTitle': '기기 등록',
      'dialog.addHint': '기기 소유자와 호스트명 및 공개 키를 확인하세요. 새 계정 이름을 입력하면 처음으로 등록할 수 있습니다.',
      'dialog.addConfirm': '기기 등록',
      'dialog.revokeTitle': '{name} 등록을 해지할까요?',
      'dialog.revokeHint': '이 기기는 더 이상 로그인할 수 없으며 접근 권한도 만료됩니다.',
      'dialog.revokeConfirm': '해지 확인',
      'err.unreachable': '관리 콘솔에 연결할 수 없습니다. SSH 터널을 확인하거나 tandem-web을 다시 시작하세요.',
      'err.locked': '콘솔이 잠겼습니다.',
      'err.failed': '작업에 실패했습니다. 서버 상태를 확인하세요.',
      'err.invalidCode': '32자리 관리 코드를 모두 입력하세요.',
      'notice.copied': '복사되었습니다',
      'prompt.copy': '직접 복사해 주세요',
      'notice.refreshed': '기기 목록을 새로고침했습니다',
      'notice.revoked': '등록이 해지되었습니다',
      'notice.registered': '기기가 등록되었습니다'
    },
    fr: {
      'page.title': 'Tandem · Administration Relay',
      'lang.label': 'Langue',
      'lang.system': 'Système',
      'theme.toggle': 'Changer de thème',
      'gate.title': 'Gérer le Relay',
      'gate.subtitle': 'Saisissez le code d’administration de ce démarrage. La console se ferme automatiquement 30 minutes après le lancement.',
      'gate.codeLabel': 'Code d’administration temporaire',
      'gate.codePlaceholder': 'Coller le code à 32 caractères',
      'gate.unlock': 'Ouvrir la console',
      'gate.helpSummary': 'Comment obtenir le code d’administration ?',
      'gate.helpText': 'Exécutez cette commande dans le dossier Compose du serveur :',
      'nav.accounts': 'Comptes',
      'nav.devices': 'Appareils',
      'nav.lock': 'Verrouiller',
      'devices.title': 'Appareils',
      'devices.refresh': 'Actualiser',
      'devices.new': 'Enregistrer',
      'devices.searchAria': 'Rechercher des appareils',
      'devices.searchPlaceholder': 'Rechercher un appareil, un compte ou une clé',
      'devices.filterAria': 'Filtrer par compte',
      'devices.filterAll': 'Tous les comptes',
      'devices.count': '{devices} appareils · {accounts} comptes',
      'devices.emptyTitle': 'Aucun appareil',
      'devices.emptyBody': 'Dès qu’un utilisateur colle ses informations de connexion sur un nouvel appareil, celui-ci rejoint automatiquement.',
      'devices.noMatch': 'Aucun appareil correspondant. Essayez un autre filtre ou mot-clé.',
      'devices.colName': 'Appareil',
      'devices.colAccount': 'Compte',
      'devices.colFingerprint': 'Clé publique',
      'devices.colActions': 'Actions',
      'devices.copyCard': 'Copier l’ID',
      'devices.revoke': 'Révoquer',
      'accounts.title': 'Comptes',
      'accounts.createHeading': 'Créer un compte',
      'accounts.createDesc': 'Chaque utilisateur n’a besoin d’être provisionné qu’une seule fois. Collez la même ligne de connexion sur ses appareils pour qu’ils se découvrent automatiquement.',
      'accounts.nameLabel': 'Nom du compte',
      'accounts.namePlaceholder': 'ex. studio',
      'accounts.pinLabel': 'Clé publique du serveur',
      'accounts.urlLabel': 'URL HTTPS client',
      'accounts.urlPlaceholder': 'https://auth.example.com/account',
      'accounts.hintCreate': 'Vérifiez l’URL HTTPS. La clé de connexion n’est affichée qu’une seule fois.',
      'accounts.hintReset': 'Après réinitialisation, l’ancienne ligne ne peut plus ajouter d’appareils. Les appareils existants restent actifs ; révoquez les appareils perdus séparément.',
      'accounts.submitCreate': 'Créer le compte',
      'accounts.submitReset': 'Réinitialiser la clé',
      'accounts.shareWarn': 'Enregistrez-la immédiatement dans un gestionnaire de mots de passe et transmettez-la uniquement par un canal chiffré. Elle ne pourra plus être affichée ensuite.',
      'accounts.copyLine': 'Copier la connexion',
      'accounts.dismiss': 'Effacer',
      'accounts.existingHeading': 'Comptes existants · {count}',
      'accounts.manageKey': 'Gérer la clé',
      'accounts.enableLogin': 'Activer la connexion',
      'accounts.deviceCount': '{count} appareils',
      'accounts.confirmReset': 'Réinitialiser la clé de connexion de {name} ? L’ancienne clé deviendra immédiatement invalide.',
      'dialog.cardLabel': 'Identifiant de l’appareil',
      'dialog.cardPlaceholder': 'td1.clé-publique.nom',
      'dialog.cancel': 'Annuler',
      'dialog.addTitle': 'Enregistrer l’appareil',
      'dialog.addHint': 'Vérifiez le nom d’hôte et la clé publique avec le propriétaire. Saisissez un nouveau nom de compte pour une première inscription.',
      'dialog.addConfirm': 'Enregistrer',
      'dialog.revokeTitle': 'Révoquer {name} ?',
      'dialog.revokeHint': 'Cet appareil ne pourra plus se connecter et perdra son accès.',
      'dialog.revokeConfirm': 'Confirmer la révocation',
      'err.unreachable': 'Impossible de joindre la console d’administration. Vérifiez votre tunnel SSH ou redémarrez tandem-web.',
      'err.locked': 'La console est verrouillée.',
      'err.failed': 'L’opération a échoué. Vérifiez l’état du serveur.',
      'err.invalidCode': 'Veuillez saisir le code d’administration complet de 32 caractères.',
      'notice.copied': 'Copié',
      'prompt.copy': 'Copiez manuellement',
      'notice.refreshed': 'Registre des appareils actualisé',
      'notice.revoked': 'Enregistrement révoqué',
      'notice.registered': 'Appareil enregistré'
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
