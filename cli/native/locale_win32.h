#ifndef TANDEM_WIN32_LOCALE_H
#define TANDEM_WIN32_LOCALE_H

#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef enum {
    TD_WLOC_EN = 0,
    TD_WLOC_ZH = 1,
    TD_WLOC_JA = 2,
    TD_WLOC_KO = 3,
    TD_WLOC_FR = 4,
} TdWinLocale;

typedef struct {
    // Host consent prompt & sharing bar
    const char *consent_title;
    const char *consent_body_fmt;
    const char *sharing_banner_fmt;
    const char *stop_sharing;
    const char *sharing_shortcut;

    // Viewer UI & toolbar
    const char *waiting_fmt;
    const char *quality_auto;
    const char *quality_hd;
    const char *quality_saver;
    const char *zoom_fit;
    const char *zoom_native;
    const char *refresh_btn;
    const char *type_text_btn;
    const char *clipboard_btn;
    const char *fullscreen_btn;
    const char *disconnect_btn;
    const char *text_dialog_title;
    const char *text_dialog_send;
    const char *text_dialog_cancel;
    const char *disconnect_title;
    const char *disconnect_info;
    const char *disconnect_lock;
    const char *disconnect_only;
    const char *disconnect_cancel;
} TdWinStrings;

static const TdWinStrings kTdWinStrings[5] = {
    [TD_WLOC_EN] = {
        .consent_title = "Allow remote desktop sharing?",
        .consent_body_fmt = "%s is requesting to view and control this Windows PC.\n\n"
                            "Your real screen will be visible to the remote device. "
                            "You can disconnect at any time from the sharing bar or by pressing Ctrl+Alt+Esc.\n\n"
                            "Allow this device to connect?",
        .sharing_banner_fmt = "Sharing screen with %s",
        .stop_sharing = "Stop Sharing",
        .sharing_shortcut = "Ctrl+Alt+Esc",
        .waiting_fmt = "Waiting for %s...",
        .quality_auto = "Auto",
        .quality_hd = "HD",
        .quality_saver = "SD",
        .zoom_fit = "Fit",
        .zoom_native = "1:1",
        .refresh_btn = "Refresh",
        .type_text_btn = "Text",
        .clipboard_btn = "Clip",
        .fullscreen_btn = "Full",
        .disconnect_btn = "Disconnect",
        .text_dialog_title = "Send text to remote desktop",
        .text_dialog_send = "Send",
        .text_dialog_cancel = "Cancel",
        .disconnect_title = "Disconnect Remote Desktop",
        .disconnect_info = "Lock the remote screen when disconnecting?",
        .disconnect_lock = "Lock & Disconnect",
        .disconnect_only = "Disconnect Only",
        .disconnect_cancel = "Cancel",
    },
    [TD_WLOC_ZH] = {
        .consent_title = "允许共享此电脑屏幕？",
        .consent_body_fmt = "%s 正在请求查看并控制这台 Windows 电脑。\n\n"
                            "对方将看到你的真实屏幕内容。共享期间可随时点击悬浮条或按 Ctrl+Alt+Esc 断开。\n\n"
                            "是否允许该设备连接？",
        .sharing_banner_fmt = "正在与 %s 共享屏幕",
        .stop_sharing = "停止共享",
        .sharing_shortcut = "Ctrl+Alt+Esc",
        .waiting_fmt = "正在等待 %s 的画面...",
        .quality_auto = "自动",
        .quality_hd = "高清",
        .quality_saver = "省流",
        .zoom_fit = "适应",
        .zoom_native = "原画",
        .refresh_btn = "刷新",
        .type_text_btn = "输入",
        .clipboard_btn = "剪贴板",
        .fullscreen_btn = "全屏",
        .disconnect_btn = "断开",
        .text_dialog_title = "发送文字到远端桌面",
        .text_dialog_send = "发送",
        .text_dialog_cancel = "取消",
        .disconnect_title = "断开远程桌面",
        .disconnect_info = "退出时是否锁定远端屏幕？",
        .disconnect_lock = "锁屏并断开",
        .disconnect_only = "仅断开",
        .disconnect_cancel = "取消",
    },
    [TD_WLOC_JA] = {
        .consent_title = "画面共有を許可しますか？",
        .consent_body_fmt = "%s がこの Windows PC の表示と操作をリクエストしています。\n\n"
                            "実際の画面がリモートデバイスに表示されます。共有中は共有バーまたは Ctrl+Alt+Esc でいつでも切断できます。\n\n"
                            "このデバイスの接続を許可しますか？",
        .sharing_banner_fmt = "%s と画面を共有中",
        .stop_sharing = "共有を停止",
        .sharing_shortcut = "Ctrl+Alt+Esc",
        .waiting_fmt = "%s の画面を待機中...",
        .quality_auto = "自動",
        .quality_hd = "高画質",
        .quality_saver = "省データ",
        .zoom_fit = "フィット",
        .zoom_native = "等倍",
        .refresh_btn = "更新",
        .type_text_btn = "入力",
        .clipboard_btn = "クリップ",
        .fullscreen_btn = "全画面",
        .disconnect_btn = "切断",
        .text_dialog_title = "リモートデスクトップへテキスト送信",
        .text_dialog_send = "送信",
        .text_dialog_cancel = "キャンセル",
        .disconnect_title = "リモートデスクトップを切断",
        .disconnect_info = "終了時にリモート画面をロックしますか？",
        .disconnect_lock = "ロックして切断",
        .disconnect_only = "ロックせず切断",
        .disconnect_cancel = "キャンセル",
    },
    [TD_WLOC_KO] = {
        .consent_title = "원격 화면 공유를 허용하시겠습니까?",
        .consent_body_fmt = "%s에서 이 Windows PC의 화면을 보고 제어하려고 합니다.\n\n"
                            "실제 화면이 원격 기기에 표시됩니다. 공유 중 언제든지 공유 막대나 Ctrl+Alt+Esc로 연결을 끊을 수 있습니다.\n\n"
                            "이 기기의 연결을 허용하시겠습니까?",
        .sharing_banner_fmt = "%s와(과) 화면 공유 중",
        .stop_sharing = "공유 중지",
        .sharing_shortcut = "Ctrl+Alt+Esc",
        .waiting_fmt = "%s의 화면을 기다리는 중...",
        .quality_auto = "자동",
        .quality_hd = "고화질",
        .quality_saver = "절약",
        .zoom_fit = "맞춤",
        .zoom_native = "원본",
        .refresh_btn = "새로고침",
        .type_text_btn = "입력",
        .clipboard_btn = "클립보드",
        .fullscreen_btn = "전체화면",
        .disconnect_btn = "연결 끊기",
        .text_dialog_title = "원격 데스크톱으로 텍스트 보내기",
        .text_dialog_send = "보내기",
        .text_dialog_cancel = "취소",
        .disconnect_title = "원격 데스크톱 연결 끊기",
        .disconnect_info = "종료할 때 원격 화면을 잠글까요?",
        .disconnect_lock = "잠그고 끊기",
        .disconnect_only = "잠그지 않고 끊기",
        .disconnect_cancel = "취소",
    },
    [TD_WLOC_FR] = {
        .consent_title = "Autoriser le partage d'écran ?",
        .consent_body_fmt = "%s demande à voir et contrôler ce PC Windows.\n\n"
                            "Votre écran réel sera visible par l'appareil distant. "
                            "Vous pouvez déconnecter à tout moment via la barre de partage ou Ctrl+Alt+Échap.\n\n"
                            "Autoriser cet appareil à se connecter ?",
        .sharing_banner_fmt = "Partage d'écran avec %s",
        .stop_sharing = "Arrêter",
        .sharing_shortcut = "Ctrl+Alt+Échap",
        .waiting_fmt = "En attente de %s...",
        .quality_auto = "Auto",
        .quality_hd = "HD",
        .quality_saver = "Éco",
        .zoom_fit = "Ajuster",
        .zoom_native = "Natif",
        .refresh_btn = "Actualiser",
        .type_text_btn = "Texte",
        .clipboard_btn = "Presse-p.",
        .fullscreen_btn = "Plein écran",
        .disconnect_btn = "Déconnecter",
        .text_dialog_title = "Envoyer du texte au bureau distant",
        .text_dialog_send = "Envoyer",
        .text_dialog_cancel = "Annuler",
        .disconnect_title = "Déconnecter le bureau à distance",
        .disconnect_info = "Verrouiller l'écran distant à la déconnexion ?",
        .disconnect_lock = "Verrouiller et déconnecter",
        .disconnect_only = "Déconnecter sans verrouiller",
        .disconnect_cancel = "Annuler",
    },
};

static inline int td_win_parse_locale_token(const char *raw, TdWinLocale *out) {
    if (!raw || !raw[0]) return 0;
    while (*raw == ' ' || *raw == '\t' || *raw == '\r' || *raw == '\n' || *raw == '"' || *raw == '\'') raw++;
    char tok[16];
    size_t n = 0;
    while (raw[n] && n + 1 < sizeof(tok)) {
        char c = raw[n];
        if (c == '-' || c == '_' || c == '.' || c == '@' || c == ';' || c == ',' ||
            c == ':' || c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '"' || c == '\'') break;
        if (c >= 'A' && c <= 'Z') c = (char)(c + ('a' - 'A'));
        tok[n++] = c;
    }
    tok[n] = '\0';
    if (strcmp(tok, "en") == 0) { if (out) *out = TD_WLOC_EN; return 1; }
    if (strcmp(tok, "zh") == 0) { if (out) *out = TD_WLOC_ZH; return 1; }
    if (strcmp(tok, "ja") == 0 || strcmp(tok, "jp") == 0) { if (out) *out = TD_WLOC_JA; return 1; }
    if (strcmp(tok, "ko") == 0 || strcmp(tok, "kr") == 0) { if (out) *out = TD_WLOC_KO; return 1; }
    if (strcmp(tok, "fr") == 0) { if (out) *out = TD_WLOC_FR; return 1; }
    return 0;
}

static inline int td_win_parse_locale_list(const char *raw, TdWinLocale *out) {
    if (!raw) return 0;
    const char *p = raw;
    while (*p) {
        if (td_win_parse_locale_token(p, out)) return 1;
        while (*p && *p != ',' && *p != ';' && *p != ':' && *p != '\n') p++;
        if (*p) p++;
    }
    return 0;
}

static inline TdWinLocale td_win_resolve_locale(void) {
    TdWinLocale loc = TD_WLOC_EN;
    char env[128];
    DWORD n = GetEnvironmentVariableA("TANDEM_LANG", env, (DWORD)sizeof(env));
    if (n > 0 && n < sizeof(env) && td_win_parse_locale_list(env, &loc)) {
        return loc;
    }

    WCHAR lad[MAX_PATH];
    DWORD ln = GetEnvironmentVariableW(L"LOCALAPPDATA", lad, MAX_PATH);
    if (ln > 0 && ln < MAX_PATH - 32) {
        WCHAR path[MAX_PATH];
        _snwprintf(path, MAX_PATH, L"%ls\\.tandem\\language", lad);
        path[MAX_PATH - 1] = L'\0';
        FILE *f = _wfopen(path, L"rb");
        if (f) {
            char buf[64];
            size_t rd = fread(buf, 1, sizeof(buf) - 1, f);
            fclose(f);
            buf[rd] = '\0';
            if (rd > 0 && _strnicmp(buf, "system", 6) != 0 && _strnicmp(buf, "auto", 4) != 0) {
                if (td_win_parse_locale_token(buf, &loc)) return loc;
            }
        }
    }

    WCHAR sys[LOCALE_NAME_MAX_LENGTH];
    if (GetUserDefaultLocaleName(sys, LOCALE_NAME_MAX_LENGTH) > 0) {
        char utf8[LOCALE_NAME_MAX_LENGTH];
        if (WideCharToMultiByte(CP_UTF8, 0, sys, -1, utf8, (int)sizeof(utf8), NULL, NULL) > 0) {
            if (td_win_parse_locale_token(utf8, &loc)) return loc;
        }
    }
    return TD_WLOC_EN;
}

static inline const TdWinStrings *td_win_strings(TdWinLocale loc) {
    if ((unsigned int)loc < 5u) return &kTdWinStrings[loc];
    return &kTdWinStrings[TD_WLOC_EN];
}

static inline int td_utf8_to_wide(const char *utf8, WCHAR *out, int out_chars) {
    if (!out || out_chars <= 0) return 0;
    if (!utf8 || !utf8[0]) { out[0] = L'\0'; return 0; }
    int n = MultiByteToWideChar(CP_UTF8, 0, utf8, -1, out, out_chars);
    if (n <= 0) { out[0] = L'\0'; return 0; }
    return n - 1;
}

#endif // TANDEM_WIN32_LOCALE_H
