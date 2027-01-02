#ifndef TANDEM_RD_LOCALE_H
#define TANDEM_RD_LOCALE_H

#import <Foundation/Foundation.h>
#import <stdlib.h>

typedef enum {
    TD_LOCALE_EN = 0,
    TD_LOCALE_ZH = 1,
    TD_LOCALE_JA = 2,
    TD_LOCALE_KO = 3,
    TD_LOCALE_FR = 4,
} TandemLocale;

typedef struct {
    // Privacy curtain (capture.m)
    const char *curtain_title;
    const char *curtain_exit;
    const char *curtain_shortcut;
    const char *curtain_hint_local;
    const char *curtain_hint_prompt;
    const char *curtain_hint_esc_armed;

    // Remote desktop viewer & host UI (screen.m)
    const char *toolbar_collapse;
    const char *toolbar_expand;
    const char *toolbar_fullscreen;
    const char *quality_auto;
    const char *quality_hd;
    const char *quality_saver;
    const char *zoom_fit;
    const char *zoom_native;
    const char *toolbar_paste;
    const char *toolbar_disconnect;
    const char *expand_bar;
    const char *collapse_bar;
    const char *connection_status;
    const char *quality_auto_tip;
    const char *quality_hd_tip;
    const char *quality_saver_tip;
    const char *zoom_fit_tip;
    const char *zoom_native_tip;
    const char *waiting_video;
    const char *refresh_screen;
    const char *type_text;
    const char *toggle_fullscreen;
    const char *minimize;
    const char *disconnect;
    const char *text_input_placeholder;
    const char *clipboard_sync_tip;
    const char *wake_refresh_tip;
    const char *click_refresh_screen;
    const char *waiting_fmt;
    const char *perm_screen_title;
    const char *perm_accessibility_title;
    const char *perm_info;
    const char *stop_sharing_fmt;
    const char *disconnect_title;
    const char *disconnect_info;
    const char *disconnect_lock;
    const char *disconnect_only;
    const char *disconnect_cancel;
} TandemRdStrings;

static const TandemRdStrings kTandemRdStrings[5] = {
    [TD_LOCALE_EN] = {
        .curtain_title = "Remote control is active",
        .curtain_exit = "Disconnect",
        .curtain_shortcut = "Press Esc twice or ⌃⌥Esc",
        .curtain_hint_local = "This screen is visible only on this Mac",
        .curtain_hint_prompt = "Click Disconnect to regain control",
        .curtain_hint_esc_armed = "Press Esc again to disconnect",
        .toolbar_collapse = "Hide",
        .toolbar_expand = "Show",
        .toolbar_fullscreen = "Full Screen",
        .quality_auto = "Auto",
        .quality_hd = "HD",
        .quality_saver = "Saver",
        .zoom_fit = "Fit",
        .zoom_native = "Native",
        .toolbar_paste = "Paste Text",
        .toolbar_disconnect = "Disconnect",
        .expand_bar = "Expand controls",
        .collapse_bar = "Collapse controls",
        .connection_status = "Connection status",
        .quality_auto_tip = "Auto bitrate",
        .quality_hd_tip = "HD · 60 fps",
        .quality_saver_tip = "Data saver · 30 fps",
        .zoom_fit_tip = "Fit to window",
        .zoom_native_tip = "Native size",
        .waiting_video = "Waiting for video",
        .refresh_screen = "Refresh screen",
        .type_text = "Type text",
        .toggle_fullscreen = "Toggle full screen",
        .minimize = "Minimize",
        .disconnect = "Disconnect",
        .text_input_placeholder = "Type text, press Return to send, Esc to cancel",
        .clipboard_sync_tip = "Sync to remote · Hold ⌥ to fetch remote clipboard",
        .wake_refresh_tip = "Wake remote display and refresh",
        .click_refresh_screen = "Click to refresh screen",
        .waiting_fmt = "Waiting for %@…",
        .perm_screen_title = "Allow Tandem to record your screen",
        .perm_accessibility_title = "Allow Tandem to use Accessibility",
        .perm_info = "After granting permission, reopen Tandem and share again.",
        .stop_sharing_fmt = "Stop Sharing · %@",
        .disconnect_title = "Disconnect Remote Desktop",
        .disconnect_info = "Lock the remote screen when disconnecting?",
        .disconnect_lock = "Lock & Disconnect",
        .disconnect_only = "Disconnect Only",
        .disconnect_cancel = "Cancel",
    },
    [TD_LOCALE_ZH] = {
        .curtain_title = "远程控制中",
        .curtain_exit = "退出远程控制",
        .curtain_shortcut = "连按两次 Esc 或按 ⌃⌥Esc",
        .curtain_hint_local = "此画面仅本机可见",
        .curtain_hint_prompt = "点击下方按钮即可收回控制权",
        .curtain_hint_esc_armed = "再按一次 Esc 即可退出",
        .toolbar_collapse = "收起",
        .toolbar_expand = "展开",
        .toolbar_fullscreen = "全屏",
        .quality_auto = "自动",
        .quality_hd = "高清",
        .quality_saver = "省流",
        .zoom_fit = "适应",
        .zoom_native = "原画",
        .toolbar_paste = "粘贴文本",
        .toolbar_disconnect = "断开",
        .expand_bar = "展开控制栏",
        .collapse_bar = "收起控制栏",
        .connection_status = "连接状态",
        .quality_auto_tip = "自动调节码率",
        .quality_hd_tip = "高清 · 60 fps",
        .quality_saver_tip = "省流 · 30 fps",
        .zoom_fit_tip = "适应窗口",
        .zoom_native_tip = "原画",
        .waiting_video = "等待画面",
        .refresh_screen = "刷新画面",
        .type_text = "输入文字",
        .toggle_fullscreen = "切换全屏",
        .minimize = "最小化",
        .disconnect = "断开连接",
        .text_input_placeholder = "输入文字，回车发送，Esc 取消",
        .clipboard_sync_tip = "同步到远端 · 按住 ⌥ 获取远端剪贴板",
        .wake_refresh_tip = "唤醒远端显示器并刷新",
        .click_refresh_screen = "点击刷新画面",
        .waiting_fmt = "正在等待 %@ 的画面…",
        .perm_screen_title = "请允许 Tandem 录制屏幕",
        .perm_accessibility_title = "请允许 Tandem 使用辅助功能",
        .perm_info = "授权后请重新打开 Tandem，再次共享。",
        .stop_sharing_fmt = "停止共享 · %@",
        .disconnect_title = "断开远程桌面",
        .disconnect_info = "退出时是否锁定远端屏幕？",
        .disconnect_lock = "锁屏并断开",
        .disconnect_only = "仅断开",
        .disconnect_cancel = "取消",
    },
    [TD_LOCALE_JA] = {
        .curtain_title = "リモート操作中",
        .curtain_exit = "リモート操作を終了",
        .curtain_shortcut = "Esc を 2 回押すか ⌃⌥Esc",
        .curtain_hint_local = "この画面はこの Mac にのみ表示されます",
        .curtain_hint_prompt = "下のボタンをクリックして操作権を取り戻します",
        .curtain_hint_esc_armed = "もう一度 Esc を押すと終了します",
        .toolbar_collapse = "隠す",
        .toolbar_expand = "展開",
        .toolbar_fullscreen = "フルスクリーン",
        .quality_auto = "自動",
        .quality_hd = "高画質",
        .quality_saver = "省データ",
        .zoom_fit = "フィット",
        .zoom_native = "等倍",
        .toolbar_paste = "テキスト貼付",
        .toolbar_disconnect = "切断",
        .expand_bar = "コントロールバーを展開",
        .collapse_bar = "コントロールバーを折りたたむ",
        .connection_status = "接続状態",
        .quality_auto_tip = "ビットレート自動調整",
        .quality_hd_tip = "高画質 · 60 fps",
        .quality_saver_tip = "省データ · 30 fps",
        .zoom_fit_tip = "ウィンドウに合わせる",
        .zoom_native_tip = "等倍表示",
        .waiting_video = "画面を待機中",
        .refresh_screen = "画面を更新",
        .type_text = "テキストを入力",
        .toggle_fullscreen = "フルスクリーンを切り替え",
        .minimize = "最小化",
        .disconnect = "接続を切断",
        .text_input_placeholder = "テキストを入力し Return で送信、Esc でキャンセル",
        .clipboard_sync_tip = "リモートへ同期 · ⌥ を押しながらでリモートのクリップボードを取得",
        .wake_refresh_tip = "リモートディスプレイを復帰して更新",
        .click_refresh_screen = "クリックして画面を更新",
        .waiting_fmt = "%@ の画面を待機中…",
        .perm_screen_title = "Tandem に画面収録を許可してください",
        .perm_accessibility_title = "Tandem にアクセシビリティを許可してください",
        .perm_info = "許可した後、Tandem を開き直してもう一度共有してください。",
        .stop_sharing_fmt = "共有を停止 · %@",
        .disconnect_title = "リモートデスクトップを切断",
        .disconnect_info = "終了時にリモート画面をロックしますか？",
        .disconnect_lock = "ロックして切断",
        .disconnect_only = "ロックせず切断",
        .disconnect_cancel = "キャンセル",
    },
    [TD_LOCALE_KO] = {
        .curtain_title = "원격 제어 중",
        .curtain_exit = "원격 제어 종료",
        .curtain_shortcut = "Esc 두 번 또는 ⌃⌥Esc",
        .curtain_hint_local = "이 화면은 이 Mac에만 표시됩니다",
        .curtain_hint_prompt = "아래 버튼을 눌러 제어권을 되찾으세요",
        .curtain_hint_esc_armed = "Esc를 한 번 더 누르면 종료됩니다",
        .toolbar_collapse = "접기",
        .toolbar_expand = "펼치기",
        .toolbar_fullscreen = "전체 화면",
        .quality_auto = "자동",
        .quality_hd = "고화질",
        .quality_saver = "절약",
        .zoom_fit = "맞춤",
        .zoom_native = "원본",
        .toolbar_paste = "텍스트 붙여넣기",
        .toolbar_disconnect = "연결 끊기",
        .expand_bar = "제어 막대 펼치기",
        .collapse_bar = "제어 막대 접기",
        .connection_status = "연결 상태",
        .quality_auto_tip = "비트레이트 자동 조절",
        .quality_hd_tip = "고화질 · 60 fps",
        .quality_saver_tip = "데이터 절약 · 30 fps",
        .zoom_fit_tip = "창에 맞추기",
        .zoom_native_tip = "원본 크기",
        .waiting_video = "화면 대기 중",
        .refresh_screen = "화면 새로고침",
        .type_text = "텍스트 입력",
        .toggle_fullscreen = "전체 화면 전환",
        .minimize = "최소화",
        .disconnect = "연결 끊기",
        .text_input_placeholder = "텍스트 입력 후 Return으로 전송, Esc로 취소",
        .clipboard_sync_tip = "원격으로 동기화 · ⌥를 누른 채 원격 클립보드 가져오기",
        .wake_refresh_tip = "원격 디스플레이 깨우기 및 새로고침",
        .click_refresh_screen = "클릭하여 화면 새로고침",
        .waiting_fmt = "%@의 화면을 기다리는 중…",
        .perm_screen_title = "Tandem의 화면 기록을 허용해 주세요",
        .perm_accessibility_title = "Tandem의 손쉬운 사용을 허용해 주세요",
        .perm_info = "권한을 허용한 뒤 Tandem을 다시 열고 공유를 시작해 주세요.",
        .stop_sharing_fmt = "공유 중지 · %@",
        .disconnect_title = "원격 데스크톱 연결 끊기",
        .disconnect_info = "종료할 때 원격 화면을 잠글까요?",
        .disconnect_lock = "잠그고 끊기",
        .disconnect_only = "잠그지 않고 끊기",
        .disconnect_cancel = "취소",
    },
    [TD_LOCALE_FR] = {
        .curtain_title = "Contrôle à distance actif",
        .curtain_exit = "Déconnecter",
        .curtain_shortcut = "Appuyez 2× sur Échap ou ⌃⌥Échap",
        .curtain_hint_local = "Cet écran n’est visible que sur ce Mac",
        .curtain_hint_prompt = "Cliquez sur Déconnecter pour reprendre le contrôle",
        .curtain_hint_esc_armed = "Appuyez encore sur Échap pour déconnecter",
        .toolbar_collapse = "Masquer",
        .toolbar_expand = "Afficher",
        .toolbar_fullscreen = "Plein écran",
        .quality_auto = "Auto",
        .quality_hd = "HD",
        .quality_saver = "Éco",
        .zoom_fit = "Ajuster",
        .zoom_native = "Natif",
        .toolbar_paste = "Coller texte",
        .toolbar_disconnect = "Déconnecter",
        .expand_bar = "Déplier la barre de contrôle",
        .collapse_bar = "Replier la barre de contrôle",
        .connection_status = "État de la connexion",
        .quality_auto_tip = "Débit automatique",
        .quality_hd_tip = "HD · 60 ips",
        .quality_saver_tip = "Économie · 30 ips",
        .zoom_fit_tip = "Ajuster à la fenêtre",
        .zoom_native_tip = "Taille réelle",
        .waiting_video = "En attente de l’image",
        .refresh_screen = "Actualiser l’écran",
        .type_text = "Saisir du texte",
        .toggle_fullscreen = "Basculer en plein écran",
        .minimize = "Réduire",
        .disconnect = "Déconnecter",
        .text_input_placeholder = "Saisissez du texte, Entrée pour envoyer, Échap pour annuler",
        .clipboard_sync_tip = "Synchroniser vers le distant · Maintenez ⌥ pour récupérer le presse-papiers distant",
        .wake_refresh_tip = "Réveiller l’écran distant et actualiser",
        .click_refresh_screen = "Cliquer pour actualiser l’écran",
        .waiting_fmt = "En attente de %@…",
        .perm_screen_title = "Autorisez Tandem à enregistrer l’écran",
        .perm_accessibility_title = "Autorisez Tandem à utiliser l’Accessibilité",
        .perm_info = "Après avoir accordé l’autorisation, rouvrez Tandem et partagez à nouveau.",
        .stop_sharing_fmt = "Arrêter le partage · %@",
        .disconnect_title = "Déconnecter le bureau à distance",
        .disconnect_info = "Verrouiller l’écran distant à la déconnexion ?",
        .disconnect_lock = "Verrouiller et déconnecter",
        .disconnect_only = "Déconnecter sans verrouiller",
        .disconnect_cancel = "Annuler",
    },
};

static inline NSString *td_ns(const char *s) {
    return s ? [NSString stringWithUTF8String:s] : @"";
}

static inline BOOL tandem_rd_parse_locale_token(NSString *raw, TandemLocale *out) {
    if (!raw.length) return NO;
    NSCharacterSet *trim = [NSCharacterSet characterSetWithCharactersInString:@" \t\r\n\"'()"];
    NSString *s = [raw stringByTrimmingCharactersInSet:trim];
    if (!s.length) return NO;

    NSRange cut = [s rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@";.@"]];
    if (cut.location != NSNotFound) {
        s = [s substringToIndex:cut.location];
    }
    NSRange sep = [s rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"-_"]];
    if (sep.location != NSNotFound) {
        s = [s substringToIndex:sep.location];
    }
    NSString *primary = s.lowercaseString;
    if ([primary isEqualToString:@"en"]) {
        if (out) *out = TD_LOCALE_EN;
        return YES;
    }
    if ([primary isEqualToString:@"zh"]) {
        if (out) *out = TD_LOCALE_ZH;
        return YES;
    }
    if ([primary isEqualToString:@"ja"] || [primary isEqualToString:@"jp"]) {
        if (out) *out = TD_LOCALE_JA;
        return YES;
    }
    if ([primary isEqualToString:@"ko"] || [primary isEqualToString:@"kr"]) {
        if (out) *out = TD_LOCALE_KO;
        return YES;
    }
    if ([primary isEqualToString:@"fr"]) {
        if (out) *out = TD_LOCALE_FR;
        return YES;
    }
    return NO;
}

static inline BOOL tandem_rd_parse_locale_list(NSString *raw, TandemLocale *out) {
    if (!raw.length) return NO;
    NSCharacterSet *seps = [NSCharacterSet characterSetWithCharactersInString:@",;\n:"];
    for (NSString *part in [raw componentsSeparatedByCharactersInSet:seps]) {
        if (tandem_rd_parse_locale_token(part, out)) {
            return YES;
        }
    }
    return NO;
}

static inline TandemLocale tandem_rd_resolve_locale(void) {
    TandemLocale loc = TD_LOCALE_EN;

    const char *env = getenv("TANDEM_LANG");
    if (env && env[0] != '\0') {
        NSString *envStr = [NSString stringWithUTF8String:env];
        if (tandem_rd_parse_locale_list(envStr, &loc)) {
            return loc;
        }
    }

    const char *homeEnv = getenv("HOME");
    NSString *homeDir = (homeEnv && homeEnv[0] != '\0')
        ? [NSString stringWithUTF8String:homeEnv]
        : NSHomeDirectory();
    NSString *prefPath = [homeDir stringByAppendingPathComponent:@".tandem/language"];
    NSString *saved = [NSString stringWithContentsOfFile:prefPath encoding:NSUTF8StringEncoding error:nil];
    if (saved.length) {
        NSString *trimmed = [saved stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        NSString *lower = trimmed.lowercaseString;
        if (lower.length && ![lower isEqualToString:@"system"] && ![lower isEqualToString:@"auto"]) {
            if (tandem_rd_parse_locale_token(trimmed, &loc)) {
                return loc;
            }
        }
    }

    for (NSString *lang in [NSLocale preferredLanguages]) {
        if (tandem_rd_parse_locale_token(lang, &loc)) {
            return loc;
        }
    }
    return TD_LOCALE_EN;
}

static inline const TandemRdStrings *tandem_rd_strings(TandemLocale locale) {
    if ((unsigned int)locale < 5) {
        return &kTandemRdStrings[locale];
    }
    return &kTandemRdStrings[TD_LOCALE_EN];
}

#endif // TANDEM_RD_LOCALE_H
