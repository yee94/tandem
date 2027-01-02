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
      'gate.subtitle': 'Reloading this tab keeps you signed in. The console closes automatically 30 minutes after startup; reloading does not extend it.',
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
      'devices.searchAria': 'Search devices',
      'devices.searchPlaceholder': 'Search devices, accounts, or public keys',
      'devices.filterAria': 'Filter by account',
      'devices.filterAll': 'All accounts',
      'devices.count': '{devices} devices · {accounts} accounts',
      'devices.emptyTitle': 'No devices yet',
      'devices.emptyBody': 'The first device joins directly. Approve subsequent requests on an already signed-in device.',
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
      'accounts.keygenStep1': 'Run on a trusted computer:',
      'accounts.keygenCmd': 'tandem account keygen <account> <https-url> <server-public-key>',
      'accounts.keygenStep2': 'Save the output to a private file, then extract the public key with:',
      'accounts.publicCmd': 'tandem account public < file',
      'accounts.keygenStep3': 'Never enter your login info or private key here.',
      'accounts.publicKeyLabel': 'Account public key',
      'accounts.publicKeyPlaceholder': '64-character account public key',
      'accounts.hintCreate': 'Leave the public key blank to generate login info in this browser.',
      'accounts.addressLabel': 'Account server URL',
      'accounts.loginLabel': 'Login info',
      'accounts.saveLogin': 'Save this line now. It cannot be recovered after leaving this page.',
      'accounts.copyLogin': 'Copy Login Info',
      'err.accountUrl': 'Enter the HTTPS address of the account server.',
      'accounts.hintReset': 'After changing the public key, all devices must sign in again with the new login info.',
      'accounts.submitCreate': 'Create Account',
      'accounts.submitReset': 'Reset Login Key',
      'accounts.existingHeading': 'Existing Accounts · {count}',
      'accounts.manageKey': 'Manage Key',
      'accounts.enableLogin': 'Enable Login',
      'accounts.deviceCount': '{count} devices',
      'accounts.confirmReset': 'Reset the login key for {name}? The previous key will stop working immediately.',
      'dialog.cardLabel': 'Device card',
      'dialog.cardPlaceholder': 'td1.<public-key>.<device-name>',
      'dialog.cancel': 'Cancel',
      'dialog.revokeTitle': 'Revoke {name}?',
      'dialog.revokeHint': 'Removes the device from the server only. To record a permanent revocation on other devices, remove it from a trusted client first.',
      'dialog.revokeConfirm': 'Revoke Device',
      'err.expired': 'Session expired. Please enter the admin code again.',
      'err.unreachable': 'Cannot reach the admin console. Check your SSH tunnel or restart tandem-web.',
      'err.locked': 'Console is locked.',
      'err.failed': 'Operation failed. Please check the server status.',
      'err.invalidCode': 'Please enter the full {length}-character admin code.',
      'notice.copied': 'Copied',
      'prompt.copy': 'Copy manually',
      'notice.refreshed': 'Device registry refreshed',
      'notice.revoked': 'Registration revoked',
      'notice.accountRegistered': 'Account public key registered. Sign in with your locally saved login info.'
    },
    zh: {
      'page.title': 'Tandem · Relay 管理',
      'lang.label': '语言',
      'lang.system': '跟随系统',
      'theme.toggle': '切换主题',
      'gate.title': '管理 Relay',
      'gate.subtitle': '刷新当前标签页会保持登录。后台启动 30 分钟后自动关闭，刷新不会延长时间。',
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
      'devices.searchAria': '搜索设备',
      'devices.searchPlaceholder': '搜索设备、账号或公钥',
      'devices.filterAria': '筛选账号',
      'devices.filterAll': '全部账号',
      'devices.count': '{devices} 台设备 · {accounts} 个账号',
      'devices.emptyTitle': '暂无设备',
      'devices.emptyBody': '首台设备直接加入。后续申请请在已登录设备上审批。',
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
      'accounts.keygenStep1': '在可信电脑上运行以下命令，将输出保存到私密文件：',
      'accounts.keygenCmd': 'tandem account keygen 账号名 HTTPS地址 服务器公钥',
      'accounts.keygenStep2': '再提取账号公钥：',
      'accounts.publicCmd': 'tandem account public < 文件名',
      'accounts.keygenStep3': '请勿在此输入登录信息或私钥。',
      'accounts.publicKeyLabel': '账号公钥',
      'accounts.publicKeyPlaceholder': '64 位账号公钥',
      'accounts.hintCreate': '留空账号公钥，浏览器会生成完整登录信息。',
      'accounts.addressLabel': '账号服务地址',
      'accounts.loginLabel': '登录信息',
      'accounts.saveLogin': '请立即保存完整登录信息。离开页面后无法找回。',
      'accounts.copyLogin': '复制登录信息',
      'err.accountUrl': '请输入账号服务的 HTTPS 地址。',
      'accounts.hintReset': '更换公钥后所有设备都需使用新登录信息重新登录。',
      'accounts.submitCreate': '创建账号',
      'accounts.submitReset': '重置登录密钥',
      'accounts.existingHeading': '已有账号 · {count}',
      'accounts.manageKey': '管理密钥',
      'accounts.enableLogin': '开通登录',
      'accounts.deviceCount': '{count} 台设备',
      'accounts.confirmReset': '确认重置 {name} 的登录密钥？旧密钥将立即失效。',
      'dialog.cardLabel': '设备标识',
      'dialog.cardPlaceholder': 'td1.公钥.设备名',
      'dialog.cancel': '取消',
      'dialog.revokeTitle': '撤销 {name} 的登记？',
      'dialog.revokeHint': '仅从服务器移除。如需在其他设备上记录永久撤销，请先从可信客户端移除。',
      'dialog.revokeConfirm': '确认撤销',
      'err.expired': '登录已过期，请重新输入管理码。',
      'err.unreachable': '无法连接管理后台。请检查 SSH 隧道或重新启动 tandem-web。',
      'err.locked': '后台已锁定。',
      'err.failed': '操作失败，请检查后台状态。',
      'err.invalidCode': '请输入完整的 {length} 位管理码。',
      'notice.copied': '已复制',
      'prompt.copy': '请手动复制',
      'notice.refreshed': '已刷新设备登记',
      'notice.revoked': '已撤销登记',
      'notice.accountRegistered': '已登记账号公钥，请使用本地保存的登录信息登录。'
    },
    ja: {
      'page.title': 'Tandem · Relay 管理',
      'lang.label': '言語',
      'lang.system': 'システム',
      'theme.toggle': 'テーマを切替',
      'gate.title': 'Relay を管理',
      'gate.subtitle': 'このタブを再読み込みしてもログインは維持されます。管理画面は起動から 30 分後に自動終了し、再読み込みしても延長されません。',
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
      'devices.searchAria': 'デバイスを検索',
      'devices.searchPlaceholder': 'デバイス、アカウント、または公開鍵を検索',
      'devices.filterAria': 'アカウントで絞り込み',
      'devices.filterAll': 'すべてのアカウント',
      'devices.count': '{devices} 台のデバイス · {accounts} 件のアカウント',
      'devices.emptyTitle': 'デバイスはまだありません',
      'devices.emptyBody': '最初のデバイスはそのまま参加します。以降の申請はログイン済みのデバイスで承認してください。',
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
      'accounts.keygenStep1': '信頼できるパソコンで次を実行し、出力を安全なファイルに保存してください：',
      'accounts.keygenCmd': 'tandem account keygen アカウント名 HTTPS_URL サーバー公開鍵',
      'accounts.keygenStep2': '次に公開鍵を抽出します：',
      'accounts.publicCmd': 'tandem account public < ファイル名',
      'accounts.keygenStep3': 'ログイン情報や秘密鍵をここに入力しないでください。',
      'accounts.publicKeyLabel': 'アカウント公開鍵',
      'accounts.publicKeyPlaceholder': '64 文字のアカウント公開鍵',
      'accounts.hintCreate': '公開鍵を空欄にすると、このブラウザーでログイン情報を生成します。',
      'accounts.addressLabel': 'アカウントサーバーの URL',
      'accounts.loginLabel': 'ログイン情報',
      'accounts.saveLogin': 'この行を今すぐ保存してください。ページを離れると復元できません。',
      'accounts.copyLogin': 'ログイン情報をコピー',
      'err.accountUrl': 'アカウントサーバーの HTTPS アドレスを入力してください。',
      'accounts.hintReset': '公開鍵を変更すると、すべてのデバイスで新しいログイン情報を使って再ログインする必要があります。',
      'accounts.submitCreate': 'アカウント作成',
      'accounts.submitReset': 'キーをリセット',
      'accounts.existingHeading': '登録済みアカウント · {count}',
      'accounts.manageKey': 'キー管理',
      'accounts.enableLogin': 'ログイン有効化',
      'accounts.deviceCount': '{count} 台のデバイス',
      'accounts.confirmReset': '{name} のログインキーをリセットしますか？古いキーは直ちに無効になります。',
      'dialog.cardLabel': 'デバイス識別子',
      'dialog.cardPlaceholder': 'td1.公開鍵.デバイス名',
      'dialog.cancel': 'キャンセル',
      'dialog.revokeTitle': '{name} の登録を取消しますか？',
      'dialog.revokeHint': 'サーバーからのみ削除されます。他のデバイスに永久的な取消を記録するには、先に信頼済みクライアントから削除してください。',
      'dialog.revokeConfirm': '登録を取消',
      'err.expired': 'セッションの有効期限が切れました。管理コードを再入力してください。',
      'err.unreachable': '管理コンソールに接続できません。SSH トンネルを確認するか tandem-web を再起動してください。',
      'err.locked': 'コンソールはロックされています。',
      'err.failed': '操作に失敗しました。サーバーの状態を確認してください。',
      'err.invalidCode': '{length} 文字の管理コードをすべて入力してください。',
      'notice.copied': 'コピーしました',
      'prompt.copy': '手動でコピーしてください',
      'notice.refreshed': 'デバイス一覧を更新しました',
      'notice.revoked': '登録を取消しました',
      'notice.accountRegistered': 'アカウントの公開鍵を登録しました。ローカルに保存したログイン情報でログインしてください。'
    },
    ko: {
      'page.title': 'Tandem · Relay 관리',
      'lang.label': '언어',
      'lang.system': '시스템',
      'theme.toggle': '테마 전환',
      'gate.title': 'Relay 관리',
      'gate.subtitle': '이 탭을 새로고침해도 로그인은 유지됩니다. 관리 콘솔은 실행 후 30분이 지나면 자동 종료되며 새로고침해도 연장되지 않습니다.',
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
      'devices.searchAria': '기기 검색',
      'devices.searchPlaceholder': '기기, 계정 또는 공개 키 검색',
      'devices.filterAria': '계정 필터',
      'devices.filterAll': '전체 계정',
      'devices.count': '기기 {devices}대 · 계정 {accounts}개',
      'devices.emptyTitle': '등록된 기기가 없습니다',
      'devices.emptyBody': '첫 번째 기기는 바로 참여합니다. 이후 요청은 이미 로그인된 기기에서 승인하세요.',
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
      'accounts.keygenStep1': '신뢰할 수 있는 컴퓨터에서 다음을 실행하고 출력을 안전한 파일에 저장하세요:',
      'accounts.keygenCmd': 'tandem account keygen 계정명 HTTPS주소 서버공개키',
      'accounts.keygenStep2': '그런 다음 공개 키를 추출하세요:',
      'accounts.publicCmd': 'tandem account public < 파일명',
      'accounts.keygenStep3': '여기에 로그인 정보나 개인 키를 입력하지 마세요.',
      'accounts.publicKeyLabel': '계정 공개 키',
      'accounts.publicKeyPlaceholder': '64자리 계정 공개 키',
      'accounts.hintCreate': '공개 키를 비워 두면 이 브라우저에서 로그인 정보를 생성합니다.',
      'accounts.addressLabel': '계정 서버 URL',
      'accounts.loginLabel': '로그인 정보',
      'accounts.saveLogin': '이 줄을 지금 저장하세요. 페이지를 나가면 복구할 수 없습니다.',
      'accounts.copyLogin': '로그인 정보 복사',
      'err.accountUrl': '계정 서버의 HTTPS 주소를 입력하세요.',
      'accounts.hintReset': '공개 키를 변경하면 모든 기기에서 새 로그인 정보로 다시 로그인해야 합니다.',
      'accounts.submitCreate': '계정 생성',
      'accounts.submitReset': '로그인 키 재설정',
      'accounts.existingHeading': '기존 계정 · {count}',
      'accounts.manageKey': '키 관리',
      'accounts.enableLogin': '로그인 개설',
      'accounts.deviceCount': '기기 {count}대',
      'accounts.confirmReset': '{name} 계정의 로그인 키를 재설정할까요? 기존 키는 즉시 무효화됩니다.',
      'dialog.cardLabel': '기기 식별자',
      'dialog.cardPlaceholder': 'td1.공개키.기기명',
      'dialog.cancel': '취소',
      'dialog.revokeTitle': '{name} 등록을 해지할까요?',
      'dialog.revokeHint': '서버에서만 제거됩니다. 다른 기기에 영구 해지를 기록하려면 먼저 신뢰할 수 있는 클라이언트에서 제거하세요.',
      'dialog.revokeConfirm': '해지 확인',
      'err.expired': '로그인이 만료되었습니다. 관리 코드를 다시 입력하세요.',
      'err.unreachable': '관리 콘솔에 연결할 수 없습니다. SSH 터널을 확인하거나 tandem-web을 다시 시작하세요.',
      'err.locked': '콘솔이 잠겼습니다.',
      'err.failed': '작업에 실패했습니다. 서버 상태를 확인하세요.',
      'err.invalidCode': '{length}자리 관리 코드를 모두 입력하세요.',
      'notice.copied': '복사되었습니다',
      'prompt.copy': '직접 복사해 주세요',
      'notice.refreshed': '기기 목록을 새로고침했습니다',
      'notice.revoked': '등록이 해지되었습니다',
      'notice.accountRegistered': '계정 공개 키가 등록되었습니다. 로컬에 저장한 로그인 정보로 로그인하세요.'
    },
    fr: {
      'page.title': 'Tandem · Administration Relay',
      'lang.label': 'Langue',
      'lang.system': 'Système',
      'theme.toggle': 'Changer de thème',
      'gate.title': 'Gérer le Relay',
      'gate.subtitle': 'Actualiser cet onglet maintient la session. La console se ferme automatiquement 30 minutes après le démarrage ; actualiser ne prolonge pas ce délai.',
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
      'devices.searchAria': 'Rechercher des appareils',
      'devices.searchPlaceholder': 'Rechercher un appareil, un compte ou une clé',
      'devices.filterAria': 'Filtrer par compte',
      'devices.filterAll': 'Tous les comptes',
      'devices.count': '{devices} appareils · {accounts} comptes',
      'devices.emptyTitle': 'Aucun appareil',
      'devices.emptyBody': 'Le premier appareil rejoint directement. Approuvez les demandes suivantes depuis un appareil déjà connecté.',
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
      'accounts.keygenStep1': 'Exécutez cette commande sur un ordinateur de confiance et enregistrez la sortie dans un fichier privé :',
      'accounts.keygenCmd': 'tandem account keygen <compte> <url-https> <clé-publique-serveur>',
      'accounts.keygenStep2': 'Extrayez ensuite la clé publique avec :',
      'accounts.publicCmd': 'tandem account public < fichier',
      'accounts.keygenStep3': 'Ne saisissez jamais vos informations de connexion ni votre clé privée ici.',
      'accounts.publicKeyLabel': 'Clé publique du compte',
      'accounts.publicKeyPlaceholder': 'Clé publique du compte à 64 caractères',
      'accounts.hintCreate': 'Laissez la clé publique vide pour générer les informations de connexion dans ce navigateur.',
      'accounts.addressLabel': 'URL du serveur de comptes',
      'accounts.loginLabel': 'Informations de connexion',
      'accounts.saveLogin': 'Enregistrez cette ligne maintenant. Elle ne sera plus disponible après avoir quitté la page.',
      'accounts.copyLogin': 'Copier les informations de connexion',
      'err.accountUrl': 'Saisissez l’adresse HTTPS du serveur de comptes.',
      'accounts.hintReset': 'Après le changement de clé publique, tous les appareils devront se reconnecter avec les nouvelles informations de connexion.',
      'accounts.submitCreate': 'Créer le compte',
      'accounts.submitReset': 'Réinitialiser la clé',
      'accounts.existingHeading': 'Comptes existants · {count}',
      'accounts.manageKey': 'Gérer la clé',
      'accounts.enableLogin': 'Activer la connexion',
      'accounts.deviceCount': '{count} appareils',
      'accounts.confirmReset': 'Réinitialiser la clé de connexion de {name} ? L’ancienne clé deviendra immédiatement invalide.',
      'dialog.cardLabel': 'Identifiant de l’appareil',
      'dialog.cardPlaceholder': 'td1.clé-publique.nom',
      'dialog.cancel': 'Annuler',
      'dialog.revokeTitle': 'Révoquer {name} ?',
      'dialog.revokeHint': 'Supprime uniquement l’appareil du serveur. Pour enregistrer une révocation permanente sur les autres appareils, retirez-le d’abord depuis un client de confiance.',
      'dialog.revokeConfirm': 'Confirmer la révocation',
      'err.expired': 'La session a expiré. Veuillez saisir de nouveau le code d’administration.',
      'err.unreachable': 'Impossible de joindre la console d’administration. Vérifiez votre tunnel SSH ou redémarrez tandem-web.',
      'err.locked': 'La console est verrouillée.',
      'err.failed': 'L’opération a échoué. Vérifiez l’état du serveur.',
      'err.invalidCode': 'Veuillez saisir le code d’administration complet de {length} caractères.',
      'notice.copied': 'Copié',
      'prompt.copy': 'Copiez manuellement',
      'notice.refreshed': 'Registre des appareils actualisé',
      'notice.revoked': 'Enregistrement révoqué',
      'notice.accountRegistered': 'Clé publique du compte enregistrée. Connectez-vous avec les informations enregistrées localement.'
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
