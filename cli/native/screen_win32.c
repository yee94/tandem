// Tandem Windows Realtime Desktop FFI (Host + Viewer + Input + Clipboard).
// Exports: td_screen_open, td_screen_pump, td_screen_take, td_screen_take_input, td_screen_apply, td_screen_resize, td_screen_close.

#if defined(_WIN32)

#include "win32_screen_internal.h"
#include "locale_win32.h"
#include "screen_caret.h"
#include <imm.h>
#include <windowsx.h>
#include <dwmapi.h>
#include <wincodec.h>
#include <objbase.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifndef DWMWA_USE_IMMERSIVE_DARK_MODE
#define DWMWA_USE_IMMERSIVE_DARK_MODE 20
#endif
#ifndef WDA_EXCLUDEFROMCAPTURE
#define WDA_EXCLUDEFROMCAPTURE 0x00000011u
#endif
#ifndef WM_MOUSEHWHEEL
#define WM_MOUSEHWHEEL 0x020E
#endif

static const GUID TD_CLSID_WICImagingFactory = {
    0xcacaf262, 0x9370, 0x4615, {0xa1, 0x3b, 0x9f, 0x55, 0x39, 0xda, 0x4c, 0x0a}
};
static const GUID TD_IID_IWICImagingFactory = {
    0xec5ec8a9, 0xc395, 0x4314, {0x9c, 0x77, 0x54, 0xd7, 0xa9, 0x35, 0xff, 0x70}
};
static const GUID TD_GUID_WICPixelFormat32bppBGRA = {
    0x6fddc324, 0x4e03, 0x4bfe, {0xb1, 0x85, 0x3d, 0x77, 0x76, 0x8d, 0xc9, 0x0f}
};

#define TD_SCREEN_MAX_PACKET   1048577u
#define TD_MAX_QUEUE_ITEMS     256u
#define TD_MAX_VIDEO_ITEMS     3u
#define TD_TOOLBAR_H           36
#define TD_HOTKEY_STOP_SHARE   1

// Toolbar control IDs
#define IDC_TD_QUALITY         1001
#define IDC_TD_ZOOM            1002
#define IDC_TD_REFRESH         1003
#define IDC_TD_CLIPBOARD       1005
#define IDC_TD_FULLSCREEN      1006
#define IDC_TD_DISCONNECT      1007
#define IDC_TD_STOP_SHARE      1010
#define IDC_TD_DISC_LOCK       1020
#define IDC_TD_DISC_ONLY       1021
#define IDC_TD_DISC_CANCEL     1022

// ---- Byte helpers ----

static inline uint16_t td_rd_u16le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}
static inline uint16_t td_rd_u16be(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}
static inline uint32_t td_rd_u32le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static inline uint32_t td_rd_u32be(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}
static inline void td_wr_u32le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static double td_now_sec(void) {
    static LARGE_INTEGER freq = {0};
    if (freq.QuadPart == 0) QueryPerformanceFrequency(&freq);
    LARGE_INTEGER now;
    QueryPerformanceCounter(&now);
    return (double)now.QuadPart / (double)(freq.QuadPart ? freq.QuadPart : 1LL);
}

// ---- Packet queue ----

typedef struct {
    uint8_t *data;
    size_t   len;
} TdPacket;

typedef struct {
    TdPacket items[TD_MAX_QUEUE_ITEMS];
    size_t   head;
    size_t   count;
} TdQueue;

static void td_queue_clear(TdQueue *q) {
    for (size_t i = 0; i < q->count; i++) {
        size_t idx = (q->head + i) % TD_MAX_QUEUE_ITEMS;
        free(q->items[idx].data);
        q->items[idx].data = NULL;
        q->items[idx].len = 0;
    }
    q->head = 0;
    q->count = 0;
}

static int td_queue_push(TdQueue *q, const uint8_t *data, size_t len) {
    if (q->count >= TD_MAX_QUEUE_ITEMS || len == 0) return 0;
    uint8_t *copy = (uint8_t *)malloc(len);
    if (!copy) return 0;
    memcpy(copy, data, len);
    size_t tail = (q->head + q->count) % TD_MAX_QUEUE_ITEMS;
    q->items[tail].data = copy;
    q->items[tail].len = len;
    q->count++;
    return 1;
}

static size_t td_queue_pop(TdQueue *q, uint8_t *out, size_t cap) {
    if (q->count == 0) return 0;
    TdPacket *p = &q->items[q->head];
    if (p->len > cap) return 0;
    size_t n = p->len;
    memcpy(out, p->data, n);
    free(p->data);
    p->data = NULL;
    p->len = 0;
    q->head = (q->head + 1u) % TD_MAX_QUEUE_ITEMS;
    q->count--;
    return n;
}

// ---- Global session state ----

static uint32_t g_role = 0;
static volatile LONG g_ended = 0;
static char g_host_utf8[256];
static WCHAR g_host_wide[256];
static const TdWinStrings *g_strings = NULL;

static CRITICAL_SECTION g_cs;
static int g_cs_init = 0;
static TdQueue g_ctrl_q;
static TdQueue g_video_q;
static int g_waiting_key = 0;
static int g_video_pending = 0;
static double g_pending_since = 0.0;

// Host state
static HANDLE g_host_mutex = NULL;
static HWND   g_host_bar = NULL;
static HFONT  g_ui_font = NULL;
static HANDLE g_capture_thread = NULL;
static HANDLE g_capture_wake = NULL;
static volatile LONG g_capture_stop = 0;
static volatile LONG g_host_lock_on_disconnect = 0;
static volatile LONG g_force_key = 0;
static volatile LONG g_config_dirty = 0;
static uint32_t g_req_pw = 1920;
static uint32_t g_req_ph = 1080;
static uint8_t  g_req_quality = 0;
static int      g_host_zoomed = 0;
static int      g_host_cursor_mode = 0; // 0 = show host cursor, 1 = local cursor
static double   g_rate_scale = 1.0;
static uint32_t g_video_seq = 0;
static int      g_left_held = 0;
static int      g_middle_held = 0;
static int      g_right_held = 0;
static uint8_t  g_held_vks[256];

// Viewer state
static HWND   g_viewer_hwnd = NULL;
static HWND   g_canvas_hwnd = NULL;
static HWND   g_disconnect_dlg = NULL;
static double g_closing_until = 0.0;
static HWND   g_btn_quality = NULL;
static HWND   g_btn_zoom = NULL;
static HWND   g_btn_refresh = NULL;
static HWND   g_btn_clip = NULL;
static HWND   g_btn_full = NULL;
static HWND   g_btn_disc = NULL;
static TdWinVideoPipeline *g_video = NULL;
static uint32_t g_pic_w = 0;
static uint32_t g_pic_h = 0;
static uint8_t  g_viewer_quality = 0;
static int      g_viewer_zoomed = 0;
static int      g_extended = 0;
static int      g_fullscreen = 0;
static RECT     g_saved_rect = {0};
static DWORD    g_saved_style = 0;
static double   g_resize_due = 0.0;
static double   g_sample_start = 0.0;
static double   g_last_frame = 0.0;
static size_t   g_sample_bytes = 0;
static size_t   g_sample_frames = 0;
static const char *g_codec_name = "H.264";
static unsigned g_mouse_pressed = 0;
static uint8_t  g_viewer_keys[128];
static uint32_t g_caret, g_click;
static int g_composing;
static WCHAR g_high_surrogate;
static POINT    g_last_pt[3];

// JPEG/tile canvas backing for viewer
static uint8_t *g_jpeg_canvas = NULL;
static uint32_t g_jpeg_w = 0;
static uint32_t g_jpeg_h = 0;
static size_t   g_jpeg_cap = 0;

// Clipboard state (shared logic with screen_clipboard.m)
static uint32_t g_clip_serial = 0;
static uint32_t g_copy_id = 0;
static DWORD    g_requested_rev = 0;
static DWORD    g_remote_rev = 0;
static int      g_has_remote_rev = 0;
static DWORD    g_copy_rev = 0;
static double   g_requested_until = 0.0;
static double   g_copy_until = 0.0;
static uint8_t *g_clip_in = NULL;
static size_t   g_clip_in_len = 0;
static size_t   g_clip_in_cap = 0;
static uint8_t  g_clip_hdr[11];

static int g_classes_registered = 0;
static int g_main_com_inited = 0;

// ---- Control queue enqueue with move/scroll coalescing ----

static void td_enqueue_ctrl(const uint8_t *bytes, size_t count) {
    if (!g_cs_init || !bytes || count == 0) return;
    EnterCriticalSection(&g_cs);
    if (g_ctrl_q.count > 0) {
        size_t last_idx = (g_ctrl_q.head + g_ctrl_q.count - 1u) % TD_MAX_QUEUE_ITEMS;
        TdPacket *last = &g_ctrl_q.items[last_idx];
        if (bytes[0] == 13 && count == 12 && last->len == 12 && last->data[0] == 13 &&
            bytes[1] == last->data[1] && memcmp(bytes + 4, last->data + 4, 8) == 0) {
            int dx = (int)(int8_t)bytes[2] + (int)(int8_t)last->data[2];
            int dy = (int)(int8_t)bytes[3] + (int)(int8_t)last->data[3];
            if (abs(dx) <= 127 && abs(dy) <= 127 &&
                (int)(int8_t)bytes[2] * (int)(int8_t)last->data[2] >= 0 &&
                (int)(int8_t)bytes[3] * (int)(int8_t)last->data[3] >= 0) {
                last->data[2] = (uint8_t)(int8_t)dx;
                last->data[3] = (uint8_t)(int8_t)dy;
                LeaveCriticalSection(&g_cs);
                return;
            }
        }
        if (bytes[0] == 11 && count == 12 && bytes[1] == 0 &&
            last->len == 12 && last->data[0] == 11 && last->data[1] == 0) {
            memcpy(last->data, bytes, 12);
            LeaveCriticalSection(&g_cs);
            return;
        }
    }
    if (!td_queue_push(&g_ctrl_q, bytes, count)) {
        InterlockedExchange(&g_ended, 1);
    }
    LeaveCriticalSection(&g_cs);
}

// ---- Keycode translation: macOS CGKeyCode (0..127) <-> Windows VK ----

static uint16_t td_mac_to_vk(uint8_t kc) {
    static const uint16_t map[128] = {
        [0]  = 'A', [1]  = 'S', [2]  = 'D', [3]  = 'F', [4]  = 'H', [5]  = 'G',
        [6]  = 'Z', [7]  = 'X', [8]  = 'C', [9]  = 'V', [11] = 'B', [12] = 'Q',
        [13] = 'W', [14] = 'E', [15] = 'R', [16] = 'Y', [17] = 'T',
        [18] = '1', [19] = '2', [20] = '3', [21] = '4', [22] = '6', [23] = '5',
        [24] = VK_OEM_PLUS, [25] = '9', [26] = '7', [27] = VK_OEM_MINUS,
        [28] = '8', [29] = '0', [30] = VK_OEM_6, [31] = 'O', [32] = 'U',
        [33] = VK_OEM_4, [34] = 'I', [35] = 'P', [36] = VK_RETURN, [37] = 'L',
        [38] = 'J', [39] = VK_OEM_7, [40] = 'K', [41] = VK_OEM_1,
        [42] = VK_OEM_5, [43] = VK_OEM_COMMA, [44] = VK_OEM_2, [45] = 'N',
        [46] = 'M', [47] = VK_OEM_PERIOD, [48] = VK_TAB, [49] = VK_SPACE,
        [50] = VK_OEM_3, [51] = VK_BACK, [53] = VK_ESCAPE,
        [54] = VK_RWIN, [55] = VK_LWIN, [56] = VK_LSHIFT, [57] = VK_CAPITAL,
        [58] = VK_LMENU, [59] = VK_LCONTROL, [60] = VK_RSHIFT, [61] = VK_RMENU,
        [62] = VK_RCONTROL,
        [65] = VK_DECIMAL, [67] = VK_MULTIPLY, [69] = VK_ADD, [71] = VK_NUMLOCK,
        [75] = VK_DIVIDE, [76] = VK_RETURN, [78] = VK_SUBTRACT,
        [82] = VK_NUMPAD0, [83] = VK_NUMPAD1, [84] = VK_NUMPAD2, [85] = VK_NUMPAD3,
        [86] = VK_NUMPAD4, [87] = VK_NUMPAD5, [88] = VK_NUMPAD6, [89] = VK_NUMPAD7,
        [91] = VK_NUMPAD8, [92] = VK_NUMPAD9,
        [96] = VK_F5, [97] = VK_F6, [98] = VK_F7, [99] = VK_F3,
        [100] = VK_F8, [101] = VK_F9, [103] = VK_F11, [105] = VK_SNAPSHOT,
        [109] = VK_F10, [111] = VK_F12,
        [114] = VK_INSERT, [115] = VK_HOME, [116] = VK_PRIOR, [117] = VK_DELETE,
        [118] = VK_F4, [119] = VK_END, [120] = VK_F2, [121] = VK_NEXT,
        [122] = VK_F1, [123] = VK_LEFT, [124] = VK_RIGHT, [125] = VK_DOWN,
        [126] = VK_UP,
    };
    return kc < 128 ? map[kc] : 0;
}

static uint8_t td_vk_to_mac(WPARAM wParam, LPARAM lParam) {
    UINT vk = (UINT)wParam;
    UINT sc = (UINT)((lParam >> 16) & 0xFFu);
    int ext = ((lParam & (1LL << 24)) != 0);
    if (vk == VK_SHIFT) {
        UINT ex = MapVirtualKeyW(sc, MAPVK_VSC_TO_VK_EX);
        if (ex == VK_RSHIFT) vk = VK_RSHIFT; else vk = VK_LSHIFT;
    } else if (vk == VK_CONTROL) {
        vk = ext ? VK_RCONTROL : VK_LCONTROL;
    } else if (vk == VK_MENU) {
        vk = ext ? VK_RMENU : VK_LMENU;
    }

    static const uint8_t letters[26] = {
        0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46,
        45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6
    };
    static const uint8_t digits[10] = { 29, 18, 19, 20, 21, 23, 22, 26, 28, 25 };
    static const uint8_t fkeys[12] = { 122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111 };

    if (vk >= 'A' && vk <= 'Z') return letters[vk - 'A'];
    if (vk >= '0' && vk <= '9') return digits[vk - '0'];
    if (vk >= VK_F1 && vk <= VK_F12) return fkeys[vk - VK_F1];
    switch (vk) {
        case VK_BACK:       return 51;
        case VK_TAB:        return 48;
        case VK_RETURN:     return ext ? 76 : 36;
        case VK_LSHIFT:     return 56;
        case VK_RSHIFT:     return 60;
        case VK_LCONTROL:   return 59;
        case VK_RCONTROL:   return 62;
        case VK_LMENU:      return 58;
        case VK_RMENU:      return 61;
        case VK_CAPITAL:    return 57;
        case VK_ESCAPE:     return 53;
        case VK_SPACE:      return 49;
        case VK_PRIOR:      return 116;
        case VK_NEXT:       return 121;
        case VK_END:        return 119;
        case VK_HOME:       return 115;
        case VK_LEFT:       return 123;
        case VK_UP:         return 126;
        case VK_RIGHT:      return 124;
        case VK_DOWN:       return 125;
        case VK_SNAPSHOT:   return 105;
        case VK_INSERT:     return 114;
        case VK_DELETE:     return 117;
        case VK_LWIN:       return 55;
        case VK_RWIN:       return 54;
        case VK_NUMPAD0:    return 82;
        case VK_NUMPAD1:    return 83;
        case VK_NUMPAD2:    return 84;
        case VK_NUMPAD3:    return 85;
        case VK_NUMPAD4:    return 86;
        case VK_NUMPAD5:    return 87;
        case VK_NUMPAD6:    return 88;
        case VK_NUMPAD7:    return 89;
        case VK_NUMPAD8:    return 91;
        case VK_NUMPAD9:    return 92;
        case VK_MULTIPLY:   return 67;
        case VK_ADD:        return 69;
        case VK_SUBTRACT:   return 78;
        case VK_DECIMAL:    return 65;
        case VK_DIVIDE:     return 75;
        case VK_NUMLOCK:    return 71;
        case VK_OEM_1:      return 41;
        case VK_OEM_PLUS:   return 24;
        case VK_OEM_COMMA:  return 43;
        case VK_OEM_MINUS:  return 27;
        case VK_OEM_PERIOD: return 47;
        case VK_OEM_2:      return 44;
        case VK_OEM_3:      return 50;
        case VK_OEM_4:      return 33;
        case VK_OEM_5:      return 42;
        case VK_OEM_6:      return 30;
        case VK_OEM_7:      return 39;
        default:            return 0xFFu;
    }
}

static uint8_t td_current_mods(void) {
    uint8_t m = 0;
    if (GetKeyState(VK_SHIFT) & 0x8000)   m |= 1u;
    if (GetKeyState(VK_CONTROL) & 0x8000) m |= 2u;
    if (GetKeyState(VK_MENU) & 0x8000)    m |= 4u;
    if ((GetKeyState(VK_LWIN) & 0x8000) || (GetKeyState(VK_RWIN) & 0x8000)) m |= 8u;
    if (GetKeyState(VK_CAPITAL) & 0x0001) m |= 16u;
    return m;
}

// ---- Host input injection ----

static int td_is_extended_vk(uint16_t vk) {
    return vk == VK_RCONTROL || vk == VK_RMENU || vk == VK_LWIN || vk == VK_RWIN ||
           vk == VK_INSERT || vk == VK_DELETE || vk == VK_HOME || vk == VK_END ||
           vk == VK_PRIOR || vk == VK_NEXT ||
           vk == VK_LEFT || vk == VK_RIGHT || vk == VK_UP || vk == VK_DOWN ||
           vk == VK_DIVIDE || vk == VK_NUMLOCK || vk == VK_SNAPSHOT || vk == VK_APPS;
}

static void td_inject_vk(uint16_t vk, int down) {
    if (vk == 0 || vk >= 256) return;
    INPUT inp;
    memset(&inp, 0, sizeof(inp));
    inp.type = INPUT_KEYBOARD;
    UINT sc = MapVirtualKeyW((UINT)vk, MAPVK_VK_TO_VSC);
    DWORD flags = down ? 0u : KEYEVENTF_KEYUP;
    if (td_is_extended_vk(vk)) flags |= KEYEVENTF_EXTENDEDKEY;
    if (sc != 0 && vk != VK_LWIN && vk != VK_RWIN) {
        inp.ki.wVk = 0;
        inp.ki.wScan = (WORD)(sc & 0xFFu);
        flags |= KEYEVENTF_SCANCODE;
    } else {
        inp.ki.wVk = (WORD)vk;
        inp.ki.wScan = (WORD)(sc & 0xFFu);
    }
    inp.ki.dwFlags = flags;
    SendInput(1, &inp, sizeof(INPUT));
    g_held_vks[vk] = down ? 1u : 0u;
}

static void td_inject_ctrl_combo(uint16_t vk) {
    td_inject_vk(VK_LCONTROL, 1);
    td_inject_vk(vk, 1);
    td_inject_vk(vk, 0);
    td_inject_vk(VK_LCONTROL, 0);
}

static void td_inject_move_norm(uint32_t nx_u32, uint32_t ny_u32) {
    RECT mr;
    td_win_dxgi_active_rect(&mr);
    int mw = mr.right - mr.left;
    int mh = mr.bottom - mr.top;
    if (mw <= 0 || mh <= 0) return;

    int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
    int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
    int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
    int vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
    if (vw <= 1) vw = GetSystemMetrics(SM_CXSCREEN);
    if (vh <= 1) vh = GetSystemMetrics(SM_CYSCREEN);

    double x = (double)nx_u32 / 65535.0;
    double y = (double)ny_u32 / 65535.0;
    if (x < 0.0) x = 0.0; else if (x > 1.0) x = 1.0;
    if (y < 0.0) y = 0.0; else if (y > 1.0) y = 1.0;

    double abs_px_x = (double)mr.left + x * (double)(mw > 1 ? mw - 1 : 1);
    double abs_px_y = (double)mr.top  + y * (double)(mh > 1 ? mh - 1 : 1);
    double vnx = (abs_px_x - (double)vx) * 65535.0 / (double)(vw > 1 ? vw - 1 : 1);
    double vny = (abs_px_y - (double)vy) * 65535.0 / (double)(vh > 1 ? vh - 1 : 1);
    if (vnx < 0.0) vnx = 0.0; else if (vnx > 65535.0) vnx = 65535.0;
    if (vny < 0.0) vny = 0.0; else if (vny > 65535.0) vny = 65535.0;

    INPUT inp;
    memset(&inp, 0, sizeof(inp));
    inp.type = INPUT_MOUSE;
    inp.mi.dx = (LONG)(vnx + 0.5);
    inp.mi.dy = (LONG)(vny + 0.5);
    inp.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    SendInput(1, &inp, sizeof(INPUT));
}

// Tandem pointer buttons: 0 = Left, 1 = Middle, 2 = Right.
static void td_inject_pointer(uint8_t action, uint8_t button, uint32_t nx, uint32_t ny) {
    td_inject_move_norm(nx, ny);
    if (action == 0) return;

    int down = (action == 1);
    INPUT inp;
    memset(&inp, 0, sizeof(inp));
    inp.type = INPUT_MOUSE;

    if (button == 0) {
        if (down == g_left_held) return;
        g_left_held = down;
        inp.mi.dwFlags = down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP;
    } else if (button == 1) {
        if (down == g_middle_held) return;
        g_middle_held = down;
        inp.mi.dwFlags = down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP;
    } else if (button == 2) {
        if (down == g_right_held) return;
        g_right_held = down;
        inp.mi.dwFlags = down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP;
    } else {
        return;
    }
    SendInput(1, &inp, sizeof(INPUT));
}

static void td_inject_scroll(int8_t dx, int8_t dy, uint32_t nx, uint32_t ny) {
    td_inject_move_norm(nx, ny);
    if (dy != 0) {
        INPUT inp;
        memset(&inp, 0, sizeof(inp));
        inp.type = INPUT_MOUSE;
        inp.mi.dwFlags = MOUSEEVENTF_WHEEL;
        inp.mi.mouseData = (DWORD)(-(int32_t)dy * 10);
        SendInput(1, &inp, sizeof(INPUT));
    }
    if (dx != 0) {
        INPUT inp;
        memset(&inp, 0, sizeof(inp));
        inp.type = INPUT_MOUSE;
        inp.mi.dwFlags = MOUSEEVENTF_HWHEEL;
        inp.mi.mouseData = (DWORD)((int32_t)dx * 10);
        SendInput(1, &inp, sizeof(INPUT));
    }
}

static void td_inject_utf8_text(const uint8_t *utf8, size_t len) {
    if (!utf8 || len == 0 || len > 4096) return;
    WCHAR wbuf[2048];
    int wn = MultiByteToWideChar(CP_UTF8, 0, (const char *)utf8, (int)len, wbuf, (int)(sizeof(wbuf) / sizeof(wbuf[0])));
    if (wn <= 0) return;
    for (int i = 0; i < wn; i++) {
        INPUT inps[2];
        memset(inps, 0, sizeof(inps));
        inps[0].type = INPUT_KEYBOARD;
        inps[0].ki.wScan = (WORD)wbuf[i];
        inps[0].ki.dwFlags = KEYEVENTF_UNICODE;
        inps[1].type = INPUT_KEYBOARD;
        inps[1].ki.wScan = (WORD)wbuf[i];
        inps[1].ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
        SendInput(2, inps, sizeof(INPUT));
    }
}

static void td_release_all_host_input(void) {
    if (g_left_held)   { INPUT i = {0}; i.type = INPUT_MOUSE; i.mi.dwFlags = MOUSEEVENTF_LEFTUP;   SendInput(1, &i, sizeof(i)); g_left_held = 0; }
    if (g_middle_held) { INPUT i = {0}; i.type = INPUT_MOUSE; i.mi.dwFlags = MOUSEEVENTF_MIDDLEUP; SendInput(1, &i, sizeof(i)); g_middle_held = 0; }
    if (g_right_held)  { INPUT i = {0}; i.type = INPUT_MOUSE; i.mi.dwFlags = MOUSEEVENTF_RIGHTUP;  SendInput(1, &i, sizeof(i)); g_right_held = 0; }
    for (int vk = 1; vk < 256; vk++) {
        if (g_held_vks[vk]) {
            td_inject_vk((uint16_t)vk, 0);
        }
    }
}

// ---- WIC image decoding/encoding (JPEG frames & PNG clipboard) ----

static int td_wic_decode_to_bgra(
    const uint8_t *data, size_t len,
    uint8_t **out_bgra, uint32_t *out_w, uint32_t *out_h
) {
    if (!data || len < 8 || !out_bgra || !out_w || !out_h) return 0;
    *out_bgra = NULL; *out_w = 0; *out_h = 0;

    HGLOBAL hmem = GlobalAlloc(GMEM_MOVEABLE, len);
    if (!hmem) return 0;
    void *ptr = GlobalLock(hmem);
    if (!ptr) { GlobalFree(hmem); return 0; }
    memcpy(ptr, data, len);
    GlobalUnlock(hmem);

    IStream *stream = NULL;
    if (FAILED(CreateStreamOnHGlobal(hmem, TRUE, &stream)) || !stream) {
        GlobalFree(hmem);
        return 0;
    }

    IWICImagingFactory *fac = NULL;
    IWICBitmapDecoder *dec = NULL;
    IWICBitmapFrameDecode *frame = NULL;
    IWICFormatConverter *conv = NULL;
    int ok = 0;

    if (SUCCEEDED(CoCreateInstance(&TD_CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER,
                                   &TD_IID_IWICImagingFactory, (void **)&fac)) && fac) {
        if (SUCCEEDED(IWICImagingFactory_CreateDecoderFromStream(
                fac, stream, NULL, WICDecodeMetadataCacheOnDemand, &dec)) && dec) {
            if (SUCCEEDED(IWICBitmapDecoder_GetFrame(dec, 0, &frame)) && frame) {
                UINT w = 0, h = 0;
                if (SUCCEEDED(IWICBitmapFrameDecode_GetSize(frame, &w, &h)) &&
                    w > 0 && h > 0 && w <= 16384u && h <= 16384u && (uint64_t)w * h <= 32000000ULL) {
                    if (SUCCEEDED(IWICImagingFactory_CreateFormatConverter(fac, &conv)) && conv) {
                        if (SUCCEEDED(IWICFormatConverter_Initialize(
                                conv, (IWICBitmapSource *)frame, &TD_GUID_WICPixelFormat32bppBGRA,
                                WICBitmapDitherTypeNone, NULL, 0.0, WICBitmapPaletteTypeCustom))) {
                            size_t stride = (size_t)w * 4u;
                            size_t total = stride * (size_t)h;
                            uint8_t *buf = (uint8_t *)malloc(total);
                            if (buf) {
                                if (SUCCEEDED(IWICFormatConverter_CopyPixels(conv, NULL, (UINT)stride, (UINT)total, buf))) {
                                    *out_bgra = buf;
                                    *out_w = (uint32_t)w;
                                    *out_h = (uint32_t)h;
                                    ok = 1;
                                } else {
                                    free(buf);
                                }
                            }
                        }
                        IWICFormatConverter_Release(conv);
                    }
                }
                IWICBitmapFrameDecode_Release(frame);
            }
            IWICBitmapDecoder_Release(dec);
        }
        IWICImagingFactory_Release(fac);
    }
    IStream_Release(stream);
    return ok;
}

static int td_valid_png(const uint8_t *p, size_t n) {
    static const uint8_t hdr[16] = { 0x89,'P','N','G','\r','\n',0x1a,'\n',0,0,0,13,'I','H','D','R' };
    if (!p || n < 33 || memcmp(p, hdr, 16) != 0) return 0;
    uint32_t w = td_rd_u32be(p + 16);
    uint32_t h = td_rd_u32be(p + 20);
    return w > 0 && h > 0 && w <= 16384u && h <= 16384u && (uint64_t)w * h <= 32000000ULL;
}

// ---- Clipboard sync (protocol type=20, 21, 22) ----

static UINT td_clip_png_fmt(void) {
    static UINT fmt = 0;
    if (!fmt) fmt = RegisterClipboardFormatW(L"PNG");
    return fmt;
}

static int td_clip_is_private(void) {
    static UINT f1 = 0, f2 = 0;
    if (!f1) {
        f1 = RegisterClipboardFormatW(L"Clipboard Viewer Ignore");
        f2 = RegisterClipboardFormatW(L"ExcludeClipboardContentFromMonitorProcessing");
    }
    return (f1 && IsClipboardFormatAvailable(f1)) || (f2 && IsClipboardFormatAvailable(f2));
}

static int td_send_board(uint32_t identifier, uint8_t paste) {
    if (td_clip_is_private()) return 0;
    if (!OpenClipboard(NULL)) return 0;

    uint8_t *payload = NULL;
    size_t plen = 0;
    uint8_t is_png = 0;

    UINT png_fmt = td_clip_png_fmt();
    if (png_fmt && IsClipboardFormatAvailable(png_fmt)) {
        HANDLE h = GetClipboardData(png_fmt);
        if (h) {
            SIZE_T sz = GlobalSize(h);
            const uint8_t *src = (const uint8_t *)GlobalLock(h);
            if (src && sz >= 33 && sz <= 8388608u && td_valid_png(src, (size_t)sz)) {
                payload = (uint8_t *)malloc((size_t)sz);
                if (payload) {
                    memcpy(payload, src, (size_t)sz);
                    plen = (size_t)sz;
                    is_png = 1;
                }
            }
            if (src) GlobalUnlock(h);
        }
    }

    if (!payload && IsClipboardFormatAvailable(CF_UNICODETEXT)) {
        HANDLE h = GetClipboardData(CF_UNICODETEXT);
        if (h) {
            const WCHAR *ws = (const WCHAR *)GlobalLock(h);
            if (ws) {
                int need = WideCharToMultiByte(CP_UTF8, 0, ws, -1, NULL, 0, NULL, NULL);
                if (need > 1 && (size_t)(need - 1) <= 65536u) {
                    payload = (uint8_t *)malloc((size_t)need);
                    if (payload) {
                        int got = WideCharToMultiByte(CP_UTF8, 0, ws, -1, (char *)payload, need, NULL, NULL);
                        if (got > 1) plen = (size_t)(got - 1);
                        else { free(payload); payload = NULL; }
                    }
                }
                GlobalUnlock(h);
            }
        }
    }
    CloseClipboard();

    if (!payload || plen == 0) {
        free(payload);
        return 0;
    }

    const size_t chunk = 48u * 1024u;
    size_t chunks = (plen + chunk - 1u) / chunk;
    EnterCriticalSection(&g_cs);
    int room = (g_ctrl_q.count + chunks <= 224u);
    LeaveCriticalSection(&g_cs);
    if (!room) {
        free(payload);
        return 0;
    }

    uint8_t *msg = (uint8_t *)malloc(15u + chunk);
    if (!msg) {
        free(payload);
        return 0;
    }
    msg[0] = 21;
    msg[1] = is_png;
    msg[2] = paste;
    td_wr_u32le(msg + 3, identifier);
    td_wr_u32le(msg + 7, (uint32_t)plen);

    for (size_t pos = 0; pos < plen; pos += chunk) {
        size_t take = (plen - pos > chunk) ? chunk : (plen - pos);
        td_wr_u32le(msg + 11, (uint32_t)pos);
        memcpy(msg + 15, payload + pos, take);
        td_enqueue_ctrl(msg, 15u + take);
    }

    free(msg);
    free(payload);
    return 1;
}

static void td_request_board(uint8_t key, uint8_t mods) {
    g_requested_rev = GetClipboardSequenceNumber();
    g_requested_until = td_now_sec() + 10.0;
    g_has_remote_rev = 0;
    g_clip_in_len = 0;
    uint8_t msg[7] = {0};
    if (key) {
        msg[0] = 20; msg[1] = key; msg[2] = mods;
        td_wr_u32le(msg + 3, ++g_clip_serial);
        td_enqueue_ctrl(msg, 7);
    } else {
        msg[0] = 22;
        td_wr_u32le(msg + 1, ++g_clip_serial);
        td_enqueue_ctrl(msg, 5);
    }
}

static void td_poll_copy(void) {
    if (g_copy_until <= 0.0) return;
    if (td_now_sec() >= g_copy_until) { g_copy_until = 0.0; return; }
    if (GetClipboardSequenceNumber() != g_copy_rev && td_send_board(g_copy_id, 0)) {
        g_copy_until = 0.0;
    }
}

static void td_set_clipboard_png(const uint8_t *png, size_t len) {
    if (!td_valid_png(png, len)) return;
    uint8_t *bgra = NULL;
    uint32_t w = 0, h = 0;
    int have_dib = td_wic_decode_to_bgra(png, len, &bgra, &w, &h);

    if (!OpenClipboard(NULL)) {
        free(bgra);
        return;
    }
    EmptyClipboard();

    UINT png_fmt = td_clip_png_fmt();
    if (png_fmt) {
        HGLOBAL hp = GlobalAlloc(GMEM_MOVEABLE, len);
        if (hp) {
            void *dst = GlobalLock(hp);
            if (dst) {
                memcpy(dst, png, len);
                GlobalUnlock(hp);
                if (!SetClipboardData(png_fmt, hp)) GlobalFree(hp);
            } else {
                GlobalFree(hp);
            }
        }
    }

    if (have_dib && bgra && w > 0 && h > 0) {
        size_t img_sz = (size_t)w * (size_t)h * 4u;
        HGLOBAL hd = GlobalAlloc(GMEM_MOVEABLE, sizeof(BITMAPINFOHEADER) + img_sz);
        if (hd) {
            uint8_t *dst = (uint8_t *)GlobalLock(hd);
            if (dst) {
                BITMAPINFOHEADER *bih = (BITMAPINFOHEADER *)dst;
                memset(bih, 0, sizeof(*bih));
                bih->biSize = sizeof(BITMAPINFOHEADER);
                bih->biWidth = (LONG)w;
                bih->biHeight = (LONG)h; // bottom-up DIB for maximum Windows app compatibility
                bih->biPlanes = 1;
                bih->biBitCount = 32;
                bih->biCompression = BI_RGB;
                bih->biSizeImage = (DWORD)img_sz;
                uint8_t *pixels = dst + sizeof(BITMAPINFOHEADER);
                size_t row_bytes = (size_t)w * 4u;
                for (uint32_t y = 0; y < h; y++) {
                    memcpy(pixels + (size_t)(h - 1u - y) * row_bytes, bgra + (size_t)y * row_bytes, row_bytes);
                }
                GlobalUnlock(hd);
                if (!SetClipboardData(CF_DIB, hd)) GlobalFree(hd);
            } else {
                GlobalFree(hd);
            }
        }
    }
    CloseClipboard();
    free(bgra);
}

static void td_set_clipboard_utf8(const uint8_t *utf8, size_t len) {
    int wlen = MultiByteToWideChar(CP_UTF8, 0, (const char *)utf8, (int)len, NULL, 0);
    if (wlen <= 0) return;
    HGLOBAL hmem = GlobalAlloc(GMEM_MOVEABLE, (size_t)(wlen + 1) * sizeof(WCHAR));
    if (!hmem) return;
    WCHAR *wbuf = (WCHAR *)GlobalLock(hmem);
    if (!wbuf) { GlobalFree(hmem); return; }
    MultiByteToWideChar(CP_UTF8, 0, (const char *)utf8, (int)len, wbuf, wlen);
    wbuf[wlen] = L'\0';
    GlobalUnlock(hmem);
    if (!OpenClipboard(NULL)) { GlobalFree(hmem); return; }
    EmptyClipboard();
    if (!SetClipboardData(CF_UNICODETEXT, hmem)) GlobalFree(hmem);
    CloseClipboard();
}

static void td_receive_board(const uint8_t *b, size_t n) {
    if (n <= 15) return;
    if (g_role == 4) {
        if (td_rd_u32le(b + 3) != g_clip_serial ||
            td_now_sec() > g_requested_until ||
            GetClipboardSequenceNumber() != g_requested_rev) {
            g_clip_in_len = 0;
            return;
        }
    }
    uint32_t total = td_rd_u32le(b + 7);
    uint32_t offset = td_rd_u32le(b + 11);
    size_t chunk_len = n - 15u;
    if (total == 0 || total > 8388608u || (!b[1] && total > 65536u) || offset + chunk_len > total) {
        g_clip_in_len = 0;
        return;
    }
    if (offset == 0) {
        if (g_clip_in_cap < total) {
            uint8_t *nb = (uint8_t *)realloc(g_clip_in, total);
            if (!nb) { g_clip_in_len = 0; return; }
            g_clip_in = nb;
            g_clip_in_cap = total;
        }
        g_clip_in_len = 0;
        memcpy(g_clip_hdr, b, 11);
    }
    if (!g_clip_in || g_clip_in_len != offset || memcmp(g_clip_hdr, b, 11) != 0) {
        g_clip_in_len = 0;
        return;
    }
    memcpy(g_clip_in + g_clip_in_len, b + 15, chunk_len);
    g_clip_in_len += chunk_len;
    if (g_clip_in_len != total) return;

    if (g_role != 4) g_copy_until = 0.0;
    if (b[1]) {
        td_set_clipboard_png(g_clip_in, g_clip_in_len);
    } else {
        td_set_clipboard_utf8(g_clip_in, g_clip_in_len);
    }
    g_clip_in_len = 0;

    if (g_role == 4) {
        g_requested_until = 0.0;
        g_remote_rev = GetClipboardSequenceNumber();
        g_has_remote_rev = 1;
    } else if (b[2]) {
        td_inject_ctrl_combo('V');
    }
}

// ---- Host capture & H.264 encode worker ----

static void td_compute_encode_dims(
    uint32_t src_w, uint32_t src_h,
    uint32_t max_w, uint32_t max_h,
    int zoomed,
    uint32_t *out_w, uint32_t *out_h
) {
    if (src_w < 64) src_w = 1280;
    if (src_h < 64) src_h = 720;
    uint32_t cap_w = zoomed ? 4096u : (max_w > 0 ? max_w : 2560u);
    uint32_t cap_h = zoomed ? 4096u : (max_h > 0 ? max_h : 1440u);
    if (cap_w > 4096u) cap_w = 4096u;
    if (cap_h > 4096u) cap_h = 4096u;

    double sx = (double)cap_w / (double)src_w;
    double sy = (double)cap_h / (double)src_h;
    double scale = sx < sy ? sx : sy;
    if (scale > 1.0) scale = 1.0;

    uint32_t w = (uint32_t)llround((double)src_w * scale);
    uint32_t h = (uint32_t)llround((double)src_h * scale);
    w &= ~1u;
    h &= ~1u;
    if (w < 64u) w = 64u;
    if (h < 64u) h = 64u;
    if (w > cap_w) w = cap_w & ~1u;
    if (h > cap_h) h = cap_h & ~1u;
    *out_w = w;
    *out_h = h;
}

static uint32_t td_fps_for_quality(uint8_t quality) {
    return (quality == 2u) ? 30u : 60u;
}

static uint32_t td_bitrate_for_quality(uint8_t quality, uint32_t w, uint32_t h, double rate_scale) {
    double pixels = (double)w * (double)h;
    double ratio = pixels / (1920.0 * 1080.0);
    if (ratio < 0.5) ratio = 0.5;
    if (ratio > 2.5) ratio = 2.5;
    double base = 10000000.0;
    if (quality == 1u) base = 18000000.0;
    else if (quality == 2u) base = 2000000.0;
    else base *= rate_scale;
    double br = base * ratio;
    if (br < 500000.0) br = 500000.0;
    if (br > 25000000.0) br = 25000000.0;
    return (uint32_t)llround(br);
}

static uint32_t td_host_caret(void) {
    GUITHREADINFO info = { .cbSize = sizeof(info) };
    if (!GetGUIThreadInfo(0,&info) || !info.hwndCaret) return 0;
    POINT p = { info.rcCaret.left, info.rcCaret.bottom };
    if (!ClientToScreen(info.hwndCaret,&p)) return 0;
    RECT r;
    td_win_dxgi_active_rect(&r);
    if (!PtInRect(&r,p)) return 0;
    return ((uint32_t)MulDiv(p.x-r.left,65535,r.right-r.left)<<16) | (uint32_t)MulDiv(p.y-r.top,65535,r.bottom-r.top);
}

static void td_push_video_frame(const uint8_t *nal, size_t nlen, uint32_t w, uint32_t h, uint32_t flags) {
    if (!nal || nlen < 5u || 17u + nlen > TD_SCREEN_MAX_PACKET) {
        InterlockedExchange(&g_force_key, 1);
        return;
    }
    int is_key = (flags & 0x01u) != 0;
    int has_sps = (flags & 0x02u) != 0;
    uint32_t caret = td_host_caret();
    size_t prefix = caret && 17u+nlen+TD_CARET_SIZE<=TD_SCREEN_MAX_PACKET ? TD_CARET_SIZE : 0;

    EnterCriticalSection(&g_cs);
    if (g_video_q.count >= TD_MAX_VIDEO_ITEMS) {
        td_queue_clear(&g_video_q);
        g_waiting_key = 1;
        InterlockedExchange(&g_force_key, 1);
    }
    if (g_waiting_key && !is_key) {
        g_video_pending = 0;
        LeaveCriticalSection(&g_cs);
        return;
    }

    size_t total = 17u + prefix + nlen;
    uint8_t *pkt = (uint8_t *)malloc(total);
    if (!pkt) {
        LeaveCriticalSection(&g_cs);
        return;
    }
    uint32_t seq = ++g_video_seq;
    pkt[0] = 2;
    pkt[1] = 'T';
    pkt[2] = 'R';
    pkt[3] = 0x01;
    pkt[4] = 0x01; // H.264
    pkt[5] = (uint8_t)((is_key ? 0x01u : 0u) | (has_sps ? 0x02u : 0u));
    pkt[6] = 0x01; // Extended capabilities (clipboard + wake)
    pkt[7] = (uint8_t)((w >> 8) & 0xFFu);
    pkt[8] = (uint8_t)(w & 0xFFu);
    pkt[9] = (uint8_t)((h >> 8) & 0xFFu);
    pkt[10] = (uint8_t)(h & 0xFFu);
    pkt[11] = (uint8_t)((seq >> 24) & 0xFFu);
    pkt[12] = (uint8_t)((seq >> 16) & 0xFFu);
    pkt[13] = (uint8_t)((seq >> 8) & 0xFFu);
    pkt[14] = (uint8_t)(seq & 0xFFu);
    pkt[15] = 1; // Cursor mode supported.
    pkt[16] = 0;
    if (prefix) td_write_caret(pkt+17,caret);
    memcpy(pkt + 17 + prefix, nal, nlen);

    g_waiting_key = 0;
    if (g_video_q.count == 0) {
        g_pending_since = td_now_sec();
        g_video_pending = 1;
    }
    size_t tail = (g_video_q.head + g_video_q.count) % TD_MAX_QUEUE_ITEMS;
    g_video_q.items[tail].data = pkt;
    g_video_q.items[tail].len = total;
    g_video_q.count++;
    LeaveCriticalSection(&g_cs);
}

static DWORD WINAPI td_host_capture_thread(LPVOID param) {
    (void)param;
    td_win_dxgi_ensure_dpi_and_timer();

    const size_t enc_cap = TD_SCREEN_MAX_PACKET - 17u;
    uint8_t *enc_buf = (uint8_t *)malloc(enc_cap);
    if (!enc_buf) {
        InterlockedExchange(&g_ended, 1);
        return 0;
    }

    uint32_t cur_w = 0, cur_h = 0, cur_fps = 60;
    double last_sent = 0.0;
    double refine_at = 0.0;
    int sent_first = 0;

    while (!InterlockedCompareExchange(&g_capture_stop, 0, 0) &&
           !InterlockedCompareExchange(&g_ended, 0, 0)) {
        double frame_start = td_now_sec();

        uint32_t req_pw, req_ph;
        uint8_t quality;
        int zoomed, cursor_mode, pending;
        double rate_scale, pending_since;
        EnterCriticalSection(&g_cs);
        req_pw = g_req_pw;
        req_ph = g_req_ph;
        quality = g_req_quality;
        zoomed = g_host_zoomed;
        cursor_mode = g_host_cursor_mode;
        rate_scale = g_rate_scale;
        pending = g_video_pending;
        pending_since = g_pending_since;
        LeaveCriticalSection(&g_cs);

        uint32_t src_w = 1920, src_h = 1080;
        td_win_dxgi_screen_size(&src_w, &src_h);
        uint32_t target_w = 0, target_h = 0;
        td_compute_encode_dims(src_w, src_h, req_pw, req_ph, zoomed, &target_w, &target_h);
        uint32_t fps = td_fps_for_quality(quality);
        uint32_t bitrate = td_bitrate_for_quality(quality, target_w, target_h, rate_scale);

        if (InterlockedExchange(&g_config_dirty, 0) || target_w != cur_w || target_h != cur_h || fps != cur_fps) {
            if (td_win_h264_enc_init(target_w, target_h, fps, bitrate) == 0) {
                cur_w = target_w;
                cur_h = target_h;
                cur_fps = fps;
                InterlockedExchange(&g_force_key, 1);
            } else {
                Sleep(100);
                continue;
            }
        }

        if (pending && (frame_start - pending_since) < 0.08) {
            WaitForSingleObject(g_capture_wake, 4);
            continue;
        }

        int force_key = InterlockedExchange(&g_force_key, 0) != 0;
        int refine = refine_at > 0 && frame_start >= refine_at && !pending && quality != 2u;
        if (refine) {
            bitrate = td_bitrate_for_quality(1, target_w, target_h, 1.0);
            force_key = 1;
        }
        if (!sent_first) force_key = 1;
        else if (frame_start - last_sent >= 4.0) force_key = 1;

        uint32_t flags = 0;
        int32_t n = td_win_h264_enc_capture_and_encode(
            force_key ? 1 : 0,
            cursor_mode == 0 ? 1 : 0,
            bitrate,
            enc_buf,
            enc_cap,
            &flags
        );
        if (n > 0) {
            td_push_video_frame(enc_buf, (size_t)n, cur_w, cur_h, flags);
            last_sent = td_now_sec();
            refine_at = refine ? 0.0 : last_sent + 0.35;
            sent_first = 1;
        } else if (n < 0) {
            if (force_key) InterlockedExchange(&g_force_key, 1);
            Sleep(16);
            continue;
        }

        double interval = 1.0 / (double)(cur_fps ? cur_fps : 60u);
        double elapsed = td_now_sec() - frame_start;
        if (elapsed < interval) {
            DWORD wait_ms = (DWORD)((interval - elapsed) * 1000.0);
            if (wait_ms > 0) WaitForSingleObject(g_capture_wake, wait_ms);
        }
    }

    free(enc_buf);
    td_win_h264_enc_close();
    td_win_dxgi_shutdown();
    return 0;
}

// ---- Host consent & floating sharing bar ----

static int td_is_interactive_session(void) {
    HWINSTA ws = GetProcessWindowStation();
    if (!ws) return 0;
    USEROBJECTFLAGS uof;
    memset(&uof, 0, sizeof(uof));
    DWORD needed = 0;
    if (!GetUserObjectInformationW(ws, UOI_FLAGS, &uof, sizeof(uof), &needed)) return 0;
    return (uof.dwFlags & WSF_VISIBLE) != 0;
}

static int td_prompt_host_consent(const char *host_utf8) {
    if (!td_is_interactive_session()) return 0;
    const TdWinStrings *s = g_strings ? g_strings : td_win_strings(TD_WLOC_EN);
    char body_utf8[1024];
    snprintf(body_utf8, sizeof(body_utf8), s->consent_body_fmt, host_utf8[0] ? host_utf8 : "Remote Device");

    WCHAR title_w[256];
    WCHAR body_w[1024];
    td_utf8_to_wide(s->consent_title, title_w, 256);
    td_utf8_to_wide(body_utf8, body_w, 1024);

    // Default button is "No" (MB_DEFBUTTON2) so accidental Enter never approves sharing.
    int res = MessageBoxW(
        NULL,
        body_w,
        title_w,
        MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2 | MB_TOPMOST | MB_SETFOREGROUND
    );
    return res == IDYES ? 1 : 0;
}

static LRESULT CALLBACK td_host_bar_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
        case WM_COMMAND:
            if (LOWORD(wp) == IDC_TD_STOP_SHARE) {
                InterlockedExchange(&g_ended, 1);
                return 0;
            }
            break;
        case WM_HOTKEY:
            if (wp == TD_HOTKEY_STOP_SHARE) {
                InterlockedExchange(&g_ended, 1);
                return 0;
            }
            break;
        case WM_CLOSE:
            InterlockedExchange(&g_ended, 1);
            return 0;
        case WM_CTLCOLORSTATIC: {
            HDC hdc = (HDC)wp;
            SetTextColor(hdc, RGB(240, 242, 246));
            SetBkColor(hdc, RGB(24, 28, 36));
            static HBRUSH s_bg = NULL;
            if (!s_bg) s_bg = CreateSolidBrush(RGB(24, 28, 36));
            return (LRESULT)s_bg;
        }
        case WM_ERASEBKGND: {
            HDC hdc = (HDC)wp;
            RECT rc;
            GetClientRect(hwnd, &rc);
            HBRUSH bg = CreateSolidBrush(RGB(24, 28, 36));
            FillRect(hdc, &rc, bg);
            DeleteObject(bg);
            HPEN pen = CreatePen(PS_SOLID, 1, RGB(58, 128, 224));
            HGDIOBJ oldp = SelectObject(hdc, pen);
            HGDIOBJ oldb = SelectObject(hdc, GetStockObject(NULL_BRUSH));
            Rectangle(hdc, rc.left, rc.top, rc.right, rc.bottom);
            SelectObject(hdc, oldb);
            SelectObject(hdc, oldp);
            DeleteObject(pen);
            return 1;
        }
        default:
            break;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

static void td_create_host_bar(void) {
    const TdWinStrings *s = g_strings ? g_strings : td_win_strings(TD_WLOC_EN);
    int bar_w = 420;
    int bar_h = 38;
    int scr_w = GetSystemMetrics(SM_CXSCREEN);
    int x = (scr_w - bar_w) / 2;
    if (x < 0) x = 0;

    g_host_bar = CreateWindowExW(
        WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
        L"TandemHostBarWnd",
        L"Tandem",
        WS_POPUP | WS_VISIBLE,
        x, 8, bar_w, bar_h,
        NULL, NULL, GetModuleHandleW(NULL), NULL
    );
    if (!g_host_bar) return;

    // Exclude the local sharing indicator bar from captured frames.
    SetWindowDisplayAffinity(g_host_bar, WDA_EXCLUDEFROMCAPTURE);

    char banner_utf8[384];
    snprintf(banner_utf8, sizeof(banner_utf8), s->sharing_banner_fmt, g_host_utf8);
    WCHAR banner_w[384], stop_w[128];
    td_utf8_to_wide(banner_utf8, banner_w, 384);
    td_utf8_to_wide(s->stop_sharing, stop_w, 128);

    HWND lbl = CreateWindowExW(
        0, L"STATIC", banner_w,
        WS_CHILD | WS_VISIBLE | SS_LEFT | SS_CENTERIMAGE | SS_ENDELLIPSIS,
        14, 6, bar_w - 134, 26,
        g_host_bar, NULL, GetModuleHandleW(NULL), NULL
    );
    HWND btn = CreateWindowExW(
        0, L"BUTTON", stop_w,
        WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
        bar_w - 114, 6, 102, 26,
        g_host_bar, (HMENU)(intptr_t)IDC_TD_STOP_SHARE, GetModuleHandleW(NULL), NULL
    );
    if (g_ui_font) {
        if (lbl) SendMessageW(lbl, WM_SETFONT, (WPARAM)g_ui_font, TRUE);
        if (btn) SendMessageW(btn, WM_SETFONT, (WPARAM)g_ui_font, TRUE);
    }
    RegisterHotKey(g_host_bar, TD_HOTKEY_STOP_SHARE, MOD_CONTROL | MOD_ALT, VK_ESCAPE);
    ShowWindow(g_host_bar, SW_SHOWNOACTIVATE);
    UpdateWindow(g_host_bar);
}

// ---- Viewer helpers & UI ----

static void td_viewer_send_size(void) {
    if (!g_canvas_hwnd) return;
    RECT cr;
    GetClientRect(g_canvas_hwnd, &cr);
    uint32_t w = cr.right > 64 ? (uint32_t)cr.right : 1280u;
    uint32_t h = cr.bottom > 64 ? (uint32_t)cr.bottom : 800u;

    HDC dc = GetDC(g_viewer_hwnd);
    int dpi = dc ? GetDeviceCaps(dc, LOGPIXELSX) : 96;
    if (dc) ReleaseDC(g_viewer_hwnd, dc);
    uint8_t scale = (uint8_t)((dpi + 48) / 96);
    if (scale < 1u) scale = 1u;
    if (scale > 4u) scale = 4u;

    // Report logical dimensions matching scale so transport.viewport calculates exact pixels.
    uint32_t lw = w / scale;
    uint32_t lh = h / scale;
    if (lw < 640u) lw = w;
    if (lh < 400u) lh = h;

    uint8_t b[12] = { 10, 0, scale, g_viewer_quality };
    td_wr_u32le(b + 4, lw);
    td_wr_u32le(b + 8, lh);
    td_enqueue_ctrl(b, sizeof(b));
    g_resize_due = 0.0;
}

static void td_viewer_release_input(void) {
    g_composing = 0;
    g_high_surrogate = 0;
    if (g_mouse_pressed) {
        ReleaseCapture();
        g_mouse_pressed = 0;
    }
    memset(g_viewer_keys, 0, sizeof(g_viewer_keys));
    uint8_t msg[1] = { 15 };
    td_enqueue_ctrl(msg, 1);
}

static void td_viewer_layout(void) {
    if (!g_viewer_hwnd || !g_canvas_hwnd) return;
    RECT cr;
    GetClientRect(g_viewer_hwnd, &cr);
    int cw = cr.right;
    int ch = cr.bottom;
    int bar_h = g_fullscreen ? 0 : TD_TOOLBAR_H;

    int show_bar = g_fullscreen ? SW_HIDE : SW_SHOW;
    HWND btns[6] = { g_btn_quality, g_btn_zoom, g_btn_refresh, g_btn_clip, g_btn_full, g_btn_disc };
    int widths[6] = { 62, 62, 72, 76, 72, 86 };
    int x = 8;
    for (int i = 0; i < 6; i++) {
        if (!btns[i]) continue;
        ShowWindow(btns[i], show_bar);
        if (!g_fullscreen) {
            MoveWindow(btns[i], x, 5, widths[i], TD_TOOLBAR_H - 10, TRUE);
            x += widths[i] + 6;
        }
    }

    int canvas_h = ch > bar_h ? (ch - bar_h) : 1;
    MoveWindow(g_canvas_hwnd, 0, bar_h, cw > 1 ? cw : 1, canvas_h, TRUE);
    if (g_video) {
        td_win_video_resize(g_video, (uint32_t)(cw > 16 ? cw : 16), (uint32_t)(canvas_h > 16 ? canvas_h : 16));
    }
}

static void td_viewer_toggle_fullscreen(void) {
    if (!g_viewer_hwnd) return;
    if (!g_fullscreen) {
        g_saved_style = (DWORD)GetWindowLongPtrW(g_viewer_hwnd, GWL_STYLE);
        GetWindowRect(g_viewer_hwnd, &g_saved_rect);
        HMONITOR mon = MonitorFromWindow(g_viewer_hwnd, MONITOR_DEFAULTTONEAREST);
        MONITORINFO mi;
        mi.cbSize = sizeof(mi);
        if (GetMonitorInfoW(mon, &mi)) {
            SetWindowLongPtrW(g_viewer_hwnd, GWL_STYLE, (LONG_PTR)(g_saved_style & ~(WS_CAPTION | WS_THICKFRAME)));
            SetWindowPos(
                g_viewer_hwnd, HWND_TOP,
                mi.rcMonitor.left, mi.rcMonitor.top,
                mi.rcMonitor.right - mi.rcMonitor.left,
                mi.rcMonitor.bottom - mi.rcMonitor.top,
                SWP_NOOWNERZORDER | SWP_FRAMECHANGED
            );
            g_fullscreen = 1;
        }
    } else {
        SetWindowLongPtrW(g_viewer_hwnd, GWL_STYLE, (LONG_PTR)g_saved_style);
        SetWindowPos(
            g_viewer_hwnd, NULL,
            g_saved_rect.left, g_saved_rect.top,
            g_saved_rect.right - g_saved_rect.left,
            g_saved_rect.bottom - g_saved_rect.top,
            SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED
        );
        g_fullscreen = 0;
    }
    td_viewer_layout();
    g_resize_due = td_now_sec() + 0.12;
}

static void td_viewer_handle_pointer(HWND hwnd, uint8_t action, uint8_t button, int px, int py, int wheel_dx, int wheel_dy) {
    if (g_pic_w == 0 || g_pic_h == 0) return;
    RECT r = {0};
    if (g_video) td_win_video_get_rect(g_video, &r);
    if (r.right <= r.left || r.bottom <= r.top) {
        GetClientRect(hwnd, &r);
    }
    int rw = r.right - r.left;
    int rh = r.bottom - r.top;
    if (rw <= 0 || rh <= 0) return;

    unsigned mask = 1u << button;
    if (action == 2 && !(g_mouse_pressed & mask)) return;

    int inside = (px >= r.left && px <= r.right && py >= r.top && py <= r.bottom);
    if (!inside) {
        if (action != 2) return;
        px = g_last_pt[button].x;
        py = g_last_pt[button].y;
    }

    if (action == 1) {
        if (g_mouse_pressed & mask) return;
        SetFocus(hwnd);
        if (g_mouse_pressed == 0) SetCapture(hwnd);
        g_mouse_pressed |= mask;
        g_last_pt[button].x = px;
        g_last_pt[button].y = py;
    } else if (action == 0 && g_mouse_pressed != 0) {
        for (int bi = 0; bi < 3; bi++) {
            if (g_mouse_pressed & (1u << bi)) {
                g_last_pt[bi].x = px;
                g_last_pt[bi].y = py;
            }
        }
    } else if (action == 2) {
        g_mouse_pressed &= ~mask;
        if (g_mouse_pressed == 0) ReleaseCapture();
    }

    double nx = (double)(px - r.left) / (double)rw;
    double ny = (double)(py - r.top) / (double)rh;
    if (nx < 0.0) nx = 0.0; else if (nx > 1.0) nx = 1.0;
    if (ny < 0.0) ny = 0.0; else if (ny > 1.0) ny = 1.0;

    uint32_t ux = (uint32_t)llround(nx * 65535.0);
    uint32_t uy = (uint32_t)llround(ny * 65535.0);
    if (action==1) { g_caret=0; g_click=(ux<<16)|uy; }
    uint8_t mods = td_current_mods();
    uint8_t b[12];
    if (action == 3) {
        int sdx = wheel_dx;
        int sdy = wheel_dy;
        if (sdx < -127) sdx = -127; else if (sdx > 127) sdx = 127;
        if (sdy < -127) sdy = -127; else if (sdy > 127) sdy = 127;
        if (sdx == 0 && sdy == 0) return;
        b[0] = 13;
        b[1] = mods;
        b[2] = (uint8_t)(int8_t)sdx;
        b[3] = (uint8_t)(int8_t)sdy;
    } else {
        b[0] = 11;
        b[1] = action;
        b[2] = button;
        b[3] = mods;
    }
    td_wr_u32le(b + 4, ux);
    td_wr_u32le(b + 8, uy);
    td_enqueue_ctrl(b, sizeof(b));
}

static void td_viewer_handle_key(WPARAM wp, LPARAM lp, int down) {
    if (down && wp == VK_F11) {
        td_viewer_toggle_fullscreen();
        return;
    }
    if (g_pic_w == 0) return;
    uint8_t code = td_vk_to_mac(wp, lp);
    if (code >= 128u) return;

    uint8_t mods = td_current_mods();
    int repeat = down && ((lp & (1LL << 30)) != 0);
    if (!down && !g_viewer_keys[code]) return;

    // Extended clipboard shortcuts: Ctrl+C / Ctrl+X / Ctrl+V on Windows viewer.
    if (g_extended && down && ((mods & 2u) != 0) && ((mods & 4u) == 0) && ((mods & 8u) == 0) &&
        (code == 7u || code == 8u || code == 9u)) {
        if (repeat) return;
        if (code != 9u) {
            td_request_board(code, 8u);
            g_viewer_keys[code] = 1u;
            return;
        }
        DWORD seq = GetClipboardSequenceNumber();
        if ((!g_has_remote_rev || seq != g_remote_rev) &&
            !(g_requested_until > td_now_sec() + 8.0 && seq == g_requested_rev)) {
            g_requested_until = 0.0;
            if (!td_send_board(++g_clip_serial, 8u)) MessageBeep(MB_OK);
            return;
        }
    }

    g_viewer_keys[code] = down ? 1u : 0u;
    uint8_t b[5] = { 12, down ? 1u : 0u, code, mods, repeat ? 1u : 0u };
    td_enqueue_ctrl(b, sizeof(b));
}

static void td_position_ime(HWND hwnd) {
    RECT r={0};
    if (g_video) td_win_video_get_rect(g_video,&r);
    if (IsRectEmpty(&r)) GetClientRect(hwnd,&r);
    uint32_t p=g_caret ? g_caret : g_click;
    POINT pt = { p ? r.left+MulDiv(p>>16,r.right-r.left,65535) : (r.left+r.right)/2,
                 p ? r.top+MulDiv(p&65535,r.bottom-r.top,65535)+4 : r.bottom-48 };
    HIMC ctx=ImmGetContext(hwnd);
    if (!ctx) return;
    COMPOSITIONFORM form={ .dwStyle=CFS_POINT, .ptCurrentPos=pt };
    CANDIDATEFORM candidates={ .dwStyle=CFS_CANDIDATEPOS, .ptCurrentPos={pt.x,pt.y+20} };
    ImmSetCompositionWindow(ctx,&form);
    ImmSetCandidateWindow(ctx,&candidates);
    ImmReleaseContext(hwnd,ctx);
}

static void td_commit_char(WCHAR c) {
    if (IS_HIGH_SURROGATE(c)) { g_high_surrogate=c; return; }
    WCHAR chars[2]={g_high_surrogate,c};
    g_high_surrogate=0;
    if (!g_pic_w || c<32 || c==127) return;
    int count=IS_LOW_SURROGATE(c) ? 2 : 1;
    uint8_t packet[5]={14};
    int n=WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,chars+2-count,count,(char *)packet+1,4,NULL,NULL);
    if (n>0) td_enqueue_ctrl(packet,n+1);
}

static LRESULT CALLBACK td_canvas_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
        case WM_IME_STARTCOMPOSITION:
            g_composing=1; td_position_ime(hwnd); break;
        case WM_IME_ENDCOMPOSITION:
            g_composing=0; break;
        case WM_IME_CHAR:
            td_commit_char((WCHAR)wp); return 0;
        case WM_CHAR:
            if (wp!=L' ' && !(td_current_mods()&14)) td_commit_char((WCHAR)wp);
            return 0;
        case WM_ERASEBKGND:
            return 1;
        case WM_PAINT: {
            PAINTSTRUCT ps;
            HDC hdc = BeginPaint(hwnd, &ps);
            if (g_pic_w == 0) {
                RECT cr;
                GetClientRect(hwnd, &cr);
                HBRUSH bg = CreateSolidBrush(RGB(14, 15, 18));
                FillRect(hdc, &cr, bg);
                DeleteObject(bg);
                const TdWinStrings *s = g_strings ? g_strings : td_win_strings(TD_WLOC_EN);
                char wait_utf8[320];
                snprintf(wait_utf8, sizeof(wait_utf8), s->waiting_fmt, g_host_utf8);
                WCHAR wait_w[320];
                td_utf8_to_wide(wait_utf8, wait_w, 320);
                SetBkMode(hdc, TRANSPARENT);
                SetTextColor(hdc, RGB(230, 234, 242));
                HGDIOBJ oldf = g_ui_font ? SelectObject(hdc, g_ui_font) : NULL;
                DrawTextW(hdc, wait_w, -1, &cr, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
                if (oldf) SelectObject(hdc, oldf);
            } else if (g_video) {
                td_win_video_paint_fallback(g_video, hwnd, hdc);
            }
            EndPaint(hwnd, &ps);
            return 0;
        }
        case WM_MOUSEMOVE:
            td_viewer_handle_pointer(hwnd, 0, 0, GET_X_LPARAM(lp), GET_Y_LPARAM(lp), 0, 0);
            return 0;
        case WM_LBUTTONDOWN:
            td_viewer_handle_pointer(hwnd, 1, 0, GET_X_LPARAM(lp), GET_Y_LPARAM(lp), 0, 0);
            return 0;
        case WM_LBUTTONUP:
            td_viewer_handle_pointer(hwnd, 2, 0, GET_X_LPARAM(lp), GET_Y_LPARAM(lp), 0, 0);
            return 0;
        case WM_MBUTTONDOWN:
            td_viewer_handle_pointer(hwnd, 1, 1, GET_X_LPARAM(lp), GET_Y_LPARAM(lp), 0, 0);
            return 0;
        case WM_MBUTTONUP:
            td_viewer_handle_pointer(hwnd, 2, 1, GET_X_LPARAM(lp), GET_Y_LPARAM(lp), 0, 0);
            return 0;
        case WM_RBUTTONDOWN:
            td_viewer_handle_pointer(hwnd, 1, 2, GET_X_LPARAM(lp), GET_Y_LPARAM(lp), 0, 0);
            return 0;
        case WM_RBUTTONUP:
            td_viewer_handle_pointer(hwnd, 2, 2, GET_X_LPARAM(lp), GET_Y_LPARAM(lp), 0, 0);
            return 0;
        case WM_MOUSEWHEEL: {
            POINT pt = { GET_X_LPARAM(lp), GET_Y_LPARAM(lp) };
            ScreenToClient(hwnd, &pt);
            int delta = GET_WHEEL_DELTA_WPARAM(wp);
            int dy = -(delta / 10);
            if (dy == 0) dy = (delta > 0) ? -1 : 1;
            td_viewer_handle_pointer(hwnd, 3, 0, pt.x, pt.y, 0, dy);
            return 0;
        }
        case WM_MOUSEHWHEEL: {
            POINT pt = { GET_X_LPARAM(lp), GET_Y_LPARAM(lp) };
            ScreenToClient(hwnd, &pt);
            int delta = GET_WHEEL_DELTA_WPARAM(wp);
            int dx = delta / 10;
            if (dx == 0) dx = (delta > 0) ? 1 : -1;
            td_viewer_handle_pointer(hwnd, 3, 0, pt.x, pt.y, dx, 0);
            return 0;
        }
        case WM_KEYDOWN:
            if (wp==VK_PROCESSKEY || g_composing) return DefWindowProcW(hwnd,msg,wp,lp);
            if (!(td_current_mods()&14) && wp!=VK_SPACE && (MapVirtualKeyW((UINT)wp,MAPVK_VK_TO_CHAR)&0x7fffffff)>=32) return 0;
            // fall through
        case WM_SYSKEYDOWN:
            td_viewer_handle_key(wp, lp, 1);
            return 0;
        case WM_KEYUP:
        case WM_SYSKEYUP:
            td_viewer_handle_key(wp, lp, 0);
            return 0;
        case WM_KILLFOCUS:
            td_viewer_release_input();
            return 0;
        default:
            break;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

static void td_viewer_update_buttons(void) {
    const TdWinStrings *s = g_strings ? g_strings : td_win_strings(TD_WLOC_EN);
    WCHAR buf[64];
    const char *qlabel = (g_viewer_quality == 1u) ? s->quality_hd : ((g_viewer_quality == 2u) ? s->quality_saver : s->quality_auto);
    td_utf8_to_wide(qlabel, buf, 64);
    if (g_btn_quality) SetWindowTextW(g_btn_quality, buf);

    td_utf8_to_wide(g_viewer_zoomed ? s->zoom_native : s->zoom_fit, buf, 64);
    if (g_btn_zoom) SetWindowTextW(g_btn_zoom, buf);
}

static void td_viewer_close_disconnect_dlg(int restore_focus) {
    if (g_viewer_hwnd) EnableWindow(g_viewer_hwnd, TRUE);
    if (g_disconnect_dlg) {
        HWND dlg = g_disconnect_dlg;
        g_disconnect_dlg = NULL;
        DestroyWindow(dlg);
    }
    if (restore_focus && g_viewer_hwnd && IsWindowVisible(g_viewer_hwnd)) {
        SetForegroundWindow(g_viewer_hwnd);
        if (g_canvas_hwnd) SetFocus(g_canvas_hwnd);
    }
}

static void td_viewer_finish_disconnect(int lock_remote) {
    td_viewer_close_disconnect_dlg(0);
    if (g_closing_until > 0.0 || InterlockedCompareExchange(&g_ended, 0, 0)) return;
    if (g_pic_w == 0) {
        InterlockedExchange(&g_ended, 1);
        return;
    }
    g_closing_until = td_now_sec() + 1.5;
    if (g_viewer_hwnd) ShowWindow(g_viewer_hwnd, SW_HIDE);
    uint8_t msg[2] = { 27u, lock_remote ? 1u : 0u };
    EnterCriticalSection(&g_cs);
    td_queue_clear(&g_ctrl_q);
    td_queue_push(&g_ctrl_q, msg, sizeof(msg));
    LeaveCriticalSection(&g_cs);
}

static LRESULT CALLBACK td_disconnect_dlg_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
        case WM_COMMAND:
            switch (LOWORD(wp)) {
                case IDC_TD_DISC_LOCK:
                case IDOK:
                    td_viewer_finish_disconnect(1);
                    return 0;
                case IDC_TD_DISC_ONLY:
                    td_viewer_finish_disconnect(0);
                    return 0;
                case IDC_TD_DISC_CANCEL:
                case IDCANCEL:
                    td_viewer_close_disconnect_dlg(1);
                    return 0;
                default:
                    break;
            }
            break;
        case WM_CLOSE:
            td_viewer_close_disconnect_dlg(1);
            return 0;
        case WM_DESTROY:
            if (g_disconnect_dlg == hwnd) g_disconnect_dlg = NULL;
            return 0;
        default:
            break;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

static void td_viewer_request_disconnect(void) {
    if (g_closing_until > 0.0 || InterlockedCompareExchange(&g_ended, 0, 0)) return;
    if (g_pic_w == 0 || !g_viewer_hwnd) {
        InterlockedExchange(&g_ended, 1);
        return;
    }
    if (g_disconnect_dlg) {
        SetForegroundWindow(g_disconnect_dlg);
        return;
    }
    td_viewer_release_input();
    const TdWinStrings *s = g_strings ? g_strings : td_win_strings(TD_WLOC_EN);
    HINSTANCE inst = GetModuleHandleW(NULL);

    WCHAR title_w[128], info_w[256], lock_w[96], only_w[96], cancel_w[64];
    td_utf8_to_wide(s->disconnect_title, title_w, 128);
    td_utf8_to_wide(s->disconnect_info, info_w, 256);
    td_utf8_to_wide(s->disconnect_lock, lock_w, 96);
    td_utf8_to_wide(s->disconnect_only, only_w, 96);
    td_utf8_to_wide(s->disconnect_cancel, cancel_w, 64);

    int dlg_w = 460;
    int dlg_h = 152;
    RECT rc;
    GetWindowRect(g_viewer_hwnd, &rc);
    int x = rc.left + ((rc.right - rc.left) - dlg_w) / 2;
    int y = rc.top + ((rc.bottom - rc.top) - dlg_h) / 2;

    HWND dlg = CreateWindowExW(
        WS_EX_DLGMODALFRAME,
        L"TandemDisconnectDlgWnd",
        title_w,
        WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
        x, y, dlg_w, dlg_h,
        g_viewer_hwnd, NULL, inst, NULL
    );
    if (!dlg) {
        td_viewer_finish_disconnect(1);
        return;
    }
    g_disconnect_dlg = dlg;

    RECT cli;
    GetClientRect(dlg, &cli);
    int cw = cli.right - cli.left;
    int ch = cli.bottom - cli.top;

    HWND lbl = CreateWindowExW(
        0, L"STATIC", info_w,
        WS_CHILD | WS_VISIBLE | SS_LEFT,
        20, 22, cw - 40, 36,
        dlg, NULL, inst, NULL
    );
    if (g_ui_font && lbl) SendMessageW(lbl, WM_SETFONT, (WPARAM)g_ui_font, TRUE);

    int btn_h = 30;
    int btn_y = ch - btn_h - 16;
    int gap = 8;
    int cancel_w_px = 84;
    int only_w_px = 148;
    int lock_w_px = 156;
    int total_w = lock_w_px + only_w_px + cancel_w_px + gap * 2;
    int bx = (cw - total_w) / 2;
    if (bx < 12) bx = 12;

    HWND b_lock = CreateWindowExW(
        0, L"BUTTON", lock_w,
        WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        bx, btn_y, lock_w_px, btn_h,
        dlg, (HMENU)(INT_PTR)IDC_TD_DISC_LOCK, inst, NULL
    );
    HWND b_only = CreateWindowExW(
        0, L"BUTTON", only_w,
        WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        bx + lock_w_px + gap, btn_y, only_w_px, btn_h,
        dlg, (HMENU)(INT_PTR)IDC_TD_DISC_ONLY, inst, NULL
    );
    HWND b_cancel = CreateWindowExW(
        0, L"BUTTON", cancel_w,
        WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        bx + lock_w_px + only_w_px + gap * 2, btn_y, cancel_w_px, btn_h,
        dlg, (HMENU)(INT_PTR)IDC_TD_DISC_CANCEL, inst, NULL
    );
    if (g_ui_font) {
        if (b_lock) SendMessageW(b_lock, WM_SETFONT, (WPARAM)g_ui_font, TRUE);
        if (b_only) SendMessageW(b_only, WM_SETFONT, (WPARAM)g_ui_font, TRUE);
        if (b_cancel) SendMessageW(b_cancel, WM_SETFONT, (WPARAM)g_ui_font, TRUE);
    }

    EnableWindow(g_viewer_hwnd, FALSE);
    ShowWindow(dlg, SW_SHOW);
    SetForegroundWindow(dlg);
    if (b_lock) SetFocus(b_lock);
}

static LRESULT CALLBACK td_viewer_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
        case WM_ERASEBKGND: {
            HDC hdc = (HDC)wp;
            RECT rc;
            GetClientRect(hwnd, &rc);
            HBRUSH bg = CreateSolidBrush(RGB(22, 25, 31));
            FillRect(hdc, &rc, bg);
            DeleteObject(bg);
            return 1;
        }
        case WM_GETMINMAXINFO: {
            MINMAXINFO *mmi = (MINMAXINFO *)lp;
            mmi->ptMinTrackSize.x = 560;
            mmi->ptMinTrackSize.y = 420;
            return 0;
        }
        case WM_SIZE:
            td_viewer_layout();
            if (wp != SIZE_MINIMIZED) {
                g_resize_due = td_now_sec() + 0.24;
            }
            return 0;
        case WM_ACTIVATE:
            if (LOWORD(wp) == WA_INACTIVE) {
                if (g_closing_until == 0.0) td_viewer_release_input();
            } else if (g_canvas_hwnd) {
                SetFocus(g_canvas_hwnd);
            }
            return 0;
        case WM_CLOSE:
            td_viewer_request_disconnect();
            return 0;
        case WM_COMMAND: {
            switch (LOWORD(wp)) {
                case IDC_TD_QUALITY:
                    g_viewer_quality = (uint8_t)((g_viewer_quality + 1u) % 3u);
                    td_viewer_update_buttons();
                    td_viewer_send_size();
                    break;
                case IDC_TD_ZOOM: {
                    g_viewer_zoomed = !g_viewer_zoomed;
                    td_viewer_update_buttons();
                    uint8_t b[2] = { 18, (uint8_t)g_viewer_zoomed };
                    td_enqueue_ctrl(b, 2);
                    break;
                }
                case IDC_TD_REFRESH: {
                    uint8_t b[1] = { g_extended ? 19u : 17u };
                    td_enqueue_ctrl(b, 1);
                    break;
                }
                case IDC_TD_CLIPBOARD:
                    if (g_extended) {
                        g_requested_until = 0.0;
                        g_has_remote_rev = 0;
                        if ((GetKeyState(VK_MENU) & 0x8000) || !td_send_board(++g_clip_serial, 0)) {
                            td_request_board(0, 0);
                        }
                    } else if (!td_clip_is_private() && OpenClipboard(NULL)) {
                        HANDLE h = GetClipboardData(CF_UNICODETEXT);
                        if (h) {
                            const WCHAR *ws = (const WCHAR *)GlobalLock(h);
                            if (ws) {
                                int u8 = WideCharToMultiByte(CP_UTF8, 0, ws, -1, NULL, 0, NULL, NULL);
                                if (u8 > 1 && u8 - 1 <= 65536) {
                                    uint8_t *m = (uint8_t *)malloc((size_t)u8 + 1u);
                                    if (m) {
                                        m[0] = 14;
                                        int got = WideCharToMultiByte(CP_UTF8, 0, ws, -1, (char *)(m + 1), u8, NULL, NULL);
                                        if (got > 1) td_enqueue_ctrl(m, (size_t)got);
                                        free(m);
                                    }
                                }
                                GlobalUnlock(h);
                            }
                        }
                        CloseClipboard();
                    }
                    break;
                case IDC_TD_FULLSCREEN:
                    td_viewer_toggle_fullscreen();
                    break;
                case IDC_TD_DISCONNECT:
                    td_viewer_request_disconnect();
                    break;
                default:
                    break;
            }
            if (!g_disconnect_dlg && g_closing_until == 0.0 && g_canvas_hwnd) SetFocus(g_canvas_hwnd);
            return 0;
        }
        case WM_KEYDOWN:
        case WM_SYSKEYDOWN:
            td_viewer_handle_key(wp, lp, 1);
            return 0;
        case WM_KEYUP:
        case WM_SYSKEYUP:
            td_viewer_handle_key(wp, lp, 0);
            return 0;
        default:
            break;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

static void td_register_classes(void) {
    if (g_classes_registered) return;
    HINSTANCE inst = GetModuleHandleW(NULL);

    WNDCLASSEXW wc;
    memset(&wc, 0, sizeof(wc));
    wc.cbSize = sizeof(wc);
    wc.hInstance = inst;
    wc.hCursor = LoadCursorW(NULL, MAKEINTRESOURCEW(32512));
    wc.hIcon = LoadIconW(inst, MAKEINTRESOURCEW(1));
    wc.hIconSm = (HICON)LoadImageW(inst, MAKEINTRESOURCEW(1), IMAGE_ICON,
        GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_SHARED);

    wc.lpfnWndProc = td_viewer_proc;
    wc.lpszClassName = L"TandemViewerWnd";
    RegisterClassExW(&wc);

    wc.lpfnWndProc = td_canvas_proc;
    wc.lpszClassName = L"TandemCanvasWnd";
    RegisterClassExW(&wc);

    wc.lpfnWndProc = td_host_bar_proc;
    wc.lpszClassName = L"TandemHostBarWnd";
    RegisterClassExW(&wc);

    wc.lpfnWndProc = td_disconnect_dlg_proc;
    wc.lpszClassName = L"TandemDisconnectDlgWnd";
    wc.hbrBackground = (HBRUSH)(COLOR_BTNFACE + 1);
    RegisterClassExW(&wc);

    g_classes_registered = 1;
}

static int td_create_viewer_window(void) {
    const TdWinStrings *s = g_strings ? g_strings : td_win_strings(TD_WLOC_EN);
    HINSTANCE inst = GetModuleHandleW(NULL);

    RECT wa;
    if (!SystemParametersInfoW(SPI_GETWORKAREA, 0, &wa, 0)) {
        wa.left = 0; wa.top = 0; wa.right = 1280; wa.bottom = 800;
    }
    int max_w = wa.right - wa.left;
    int max_h = wa.bottom - wa.top;
    int win_w = max_w < 1280 ? max_w : 1280;
    int win_h = max_h < 800 ? max_h : 800;
    if (win_w < 640) win_w = 640;
    if (win_h < 480) win_h = 480;
    int x = wa.left + (max_w - win_w) / 2;
    int y = wa.top + (max_h - win_h) / 2;

    WCHAR title_w[320];
    _snwprintf(title_w, 320, L"%ls — Tandem", g_host_wide[0] ? g_host_wide : L"Desktop");
    title_w[319] = L'\0';

    g_viewer_hwnd = CreateWindowExW(
        0, L"TandemViewerWnd", title_w,
        WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
        x, y, win_w, win_h,
        NULL, NULL, inst, NULL
    );
    if (!g_viewer_hwnd) return 0;

    BOOL dark = TRUE;
    DwmSetWindowAttribute(g_viewer_hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof(dark));

    WCHAR btxt[64];
    const char *labels[6] = {
        s->quality_auto, s->zoom_fit, s->refresh_btn,
        s->clipboard_btn, s->fullscreen_btn, s->disconnect_btn
    };
    int ids[6] = {
        IDC_TD_QUALITY, IDC_TD_ZOOM, IDC_TD_REFRESH,
        IDC_TD_CLIPBOARD, IDC_TD_FULLSCREEN, IDC_TD_DISCONNECT
    };
    HWND *ptrs[6] = {
        &g_btn_quality, &g_btn_zoom, &g_btn_refresh,
        &g_btn_clip, &g_btn_full, &g_btn_disc
    };
    for (int i = 0; i < 6; i++) {
        td_utf8_to_wide(labels[i], btxt, 64);
        HWND b = CreateWindowExW(
            0, L"BUTTON", btxt,
            WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
            0, 0, 64, 24,
            g_viewer_hwnd, (HMENU)(intptr_t)ids[i], inst, NULL
        );
        if (b && g_ui_font) SendMessageW(b, WM_SETFONT, (WPARAM)g_ui_font, TRUE);
        *ptrs[i] = b;
    }

    g_canvas_hwnd = CreateWindowExW(
        0, L"TandemCanvasWnd", L"",
        WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        0, TD_TOOLBAR_H, win_w, win_h - TD_TOOLBAR_H,
        g_viewer_hwnd, NULL, inst, NULL
    );
    if (!g_canvas_hwnd) {
        DestroyWindow(g_viewer_hwnd);
        g_viewer_hwnd = NULL;
        return 0;
    }

    td_viewer_layout();
    RECT cr;
    GetClientRect(g_canvas_hwnd, &cr);
    g_video = td_win_video_create(g_canvas_hwnd, (uint32_t)(cr.right > 64 ? cr.right : 64), (uint32_t)(cr.bottom > 64 ? cr.bottom : 64));
    if (!g_video) {
        DestroyWindow(g_viewer_hwnd);
        g_viewer_hwnd = NULL;
        g_canvas_hwnd = NULL;
        return 0;
    }

    ShowWindow(g_viewer_hwnd, SW_SHOW);
    UpdateWindow(g_viewer_hwnd);
    SetForegroundWindow(g_viewer_hwnd);
    SetFocus(g_canvas_hwnd);
    td_viewer_send_size();
    return 1;
}

static const uint8_t kTdJpegExt[8] = { 0xff, 0xef, 0, 6, 'T', 'D', 'R', 1 };

static void td_viewer_note_frame(const uint8_t *b, size_t n) {
    if (!g_extended) {
        if ((b[0] == 2 && n > 6 && b[6] == 1) ||
            (b[0] == 1 && n >= 3 + sizeof(kTdJpegExt) && memcmp(b + 3, kTdJpegExt, sizeof(kTdJpegExt)) == 0)) {
            g_extended = 1;
        }
    }
    g_codec_name = (b[0] == 2) ? "H.264" : "JPEG";
    g_last_frame = td_now_sec();
    if (g_sample_start <= 0.0) g_sample_start = g_last_frame;
    g_sample_frames++;
    g_sample_bytes += n;
}

static void td_viewer_update_status(void) {
    double now = td_now_sec();
    double elapsed = now - g_sample_start;
    if (g_last_frame <= 0.0 || elapsed < 1.0) return;
    if (now - g_last_frame > 6.0) {
        uint8_t req[1] = { 17 };
        td_enqueue_ctrl(req, 1);
    }
    if (g_viewer_hwnd) {
        char title_utf8[384];
        snprintf(
            title_utf8, sizeof(title_utf8),
            "%s · %s · %ux%u · %.0f fps · %.2f Mbps — Tandem",
            g_host_utf8, g_codec_name, g_pic_w, g_pic_h,
            (double)g_sample_frames / elapsed,
            (double)g_sample_bytes * 8e-6 / elapsed
        );
        WCHAR title_w[384];
        td_utf8_to_wide(title_utf8, title_w, 384);
        SetWindowTextW(g_viewer_hwnd, title_w);
    }
    g_sample_start = now;
    g_sample_frames = 0;
    g_sample_bytes = 0;
}

// ---- Six exported Screen FFI functions ----

int32_t td_screen_open(uint32_t mode, const uint8_t *name, size_t len) {
    if (mode < 1u || mode > 4u || g_role != 0u) return 0;

    td_win_dxgi_ensure_dpi_and_timer();
    if (!g_main_com_inited) {
        if (SUCCEEDED(CoInitializeEx(NULL, COINIT_APARTMENTTHREADED))) {
            g_main_com_inited = 1;
        }
    }
    if (!g_cs_init) {
        InitializeCriticalSection(&g_cs);
        g_cs_init = 1;
    }
    EnterCriticalSection(&g_cs);
    td_queue_clear(&g_ctrl_q);
    td_queue_clear(&g_video_q);
    LeaveCriticalSection(&g_cs);

    InterlockedExchange(&g_ended, 0);
    InterlockedExchange(&g_host_lock_on_disconnect, 0);
    g_closing_until = 0.0;
    g_strings = td_win_strings(td_win_resolve_locale());

    size_t copy_len = len < sizeof(g_host_utf8) - 1u ? len : sizeof(g_host_utf8) - 1u;
    if (name && copy_len > 0) memcpy(g_host_utf8, name, copy_len);
    g_host_utf8[copy_len] = '\0';
    td_utf8_to_wide(g_host_utf8, g_host_wide, 256);

    if (!g_ui_font) {
        g_ui_font = CreateFontW(
            -14, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE,
            DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
            CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_SWISS, L"Segoe UI"
        );
    }
    td_register_classes();

    if (mode != 4u) {
        // Single active host session per interactive user session.
        g_host_mutex = CreateMutexW(NULL, FALSE, L"Local\\TandemScreenHostSession");
        if (!g_host_mutex || GetLastError() == ERROR_ALREADY_EXISTS) {
            if (g_host_mutex) { CloseHandle(g_host_mutex); g_host_mutex = NULL; }
            return 0;
        }
        // Windows has no hardware privacy curtain; require explicit local approval before sharing the real screen.
        if (!td_prompt_host_consent(g_host_utf8)) {
            CloseHandle(g_host_mutex);
            g_host_mutex = NULL;
            return 0;
        }
        g_role = mode;
        g_req_pw = 1920;
        g_req_ph = 1080;
        g_req_quality = 0;
        g_host_zoomed = 0;
        g_host_cursor_mode = 0;
        g_rate_scale = 1.0;
        g_video_seq = 0;
        g_waiting_key = 0;
        g_video_pending = 0;
        g_copy_until = 0.0;
        memset(g_held_vks, 0, sizeof(g_held_vks));
        g_left_held = g_middle_held = g_right_held = 0;
        SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
        td_create_host_bar();
        if (!g_host_bar || !GetDlgItem(g_host_bar, IDC_TD_STOP_SHARE)) {
            if (g_host_bar) DestroyWindow(g_host_bar);
            g_host_bar = NULL;
            SetThreadExecutionState(ES_CONTINUOUS);
            CloseHandle(g_host_mutex);
            g_host_mutex = NULL;
            g_role = 0;
            return 0;
        }
        return 1;
    }

    g_role = 4u;
    g_pic_w = 0;
    g_pic_h = 0;
    g_viewer_quality = 0;
    g_viewer_zoomed = 0;
    g_extended = 0;
    g_fullscreen = 0;
    g_resize_due = 0.0;
    g_sample_start = 0.0;
    g_last_frame = 0.0;
    g_sample_bytes = 0;
    g_sample_frames = 0;
    g_mouse_pressed = 0;
    g_click=g_caret=0;
    memset(g_viewer_keys, 0, sizeof(g_viewer_keys));
    g_requested_until = 0.0;
    g_has_remote_rev = 0;

    if (!td_create_viewer_window()) {
        g_role = 0;
        return 0;
    }
    return 1;
}

int32_t td_screen_resize(uint32_t w, uint32_t h, uint32_t scale, uint32_t pw, uint32_t ph, uint8_t preset) {
    (void)w; (void)h; (void)scale;
    if (g_role == 0u || g_role == 4u || InterlockedCompareExchange(&g_ended, 0, 0)) return 0;

    EnterCriticalSection(&g_cs);
    g_req_pw = pw > 0u ? pw : 1920u;
    g_req_ph = ph > 0u ? ph : 1080u;
    g_req_quality = preset <= 2u ? preset : 0u;
    LeaveCriticalSection(&g_cs);

    InterlockedExchange(&g_config_dirty, 1);
    InterlockedExchange(&g_force_key, 1);

    if (!g_capture_thread) {
        InterlockedExchange(&g_capture_stop, 0);
        g_capture_wake = CreateEventW(NULL, FALSE, FALSE, NULL);
        if (!g_capture_wake) return 0;
        g_capture_thread = CreateThread(NULL, 0, td_host_capture_thread, NULL, 0, NULL);
        if (!g_capture_thread) {
            if (g_capture_wake) { CloseHandle(g_capture_wake); g_capture_wake = NULL; }
            return 0;
        }
    } else if (g_capture_wake) {
        SetEvent(g_capture_wake);
    }
    return 1;
}

int32_t td_screen_pump(void) {
    if (g_role == 0u) return 0;
    MSG msg;
    for (int i = 0; i < 64; i++) {
        if (!PeekMessageW(&msg, NULL, 0, 0, PM_REMOVE)) break;
        if (msg.message == WM_QUIT) {
            InterlockedExchange(&g_ended, 1);
            break;
        }
        if (g_disconnect_dlg && IsDialogMessageW(g_disconnect_dlg, &msg)) continue;
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    if (InterlockedCompareExchange(&g_ended, 0, 0)) return 0;

    if (g_role == 4u) {
        if (g_closing_until > 0.0) {
            if (td_now_sec() >= g_closing_until) {
                InterlockedExchange(&g_ended, 1);
                return 0;
            }
            return 1;
        }
        td_viewer_update_status();
        if (g_resize_due > 0.0 && td_now_sec() >= g_resize_due) {
            td_viewer_send_size();
        }
    } else {
        td_poll_copy();
    }
    return 1;
}

// An image paste can occupy dozens of DATA fragments. Only bypass clipboard
// chunks so that text composition and geometry changes retain their ordering.
uint64_t td_screen_take_input(uint8_t *out, size_t cap) {
    if (g_role != 4 || !g_cs_init || !out || cap < 12) return 0;
    size_t n = 0;
    EnterCriticalSection(&g_cs);
    TdQueue *q = &g_ctrl_q;
    for (size_t i = 0; i < q->count; ++i) {
        TdPacket item = q->items[(q->head+i) % TD_MAX_QUEUE_ITEMS];
        uint8_t kind = item.data[0];
        if (kind == 21) continue;
        if (kind != 11 && kind != 12 && kind != 13 && kind != 15) break;
        for (; i > 0; --i) q->items[(q->head+i) % TD_MAX_QUEUE_ITEMS] = q->items[(q->head+i-1) % TD_MAX_QUEUE_ITEMS];
        q->items[q->head] = item;
        n = td_queue_pop(q, out, cap);
        break;
    }
    LeaveCriticalSection(&g_cs);
    return n;
}

uint64_t td_screen_take(uint8_t *out, size_t cap) {
    if (!g_cs_init || !out || cap == 0u) return 0u;
    size_t n = 0;
    EnterCriticalSection(&g_cs);
    if (g_ctrl_q.count > 0) {
        n = td_queue_pop(&g_ctrl_q, out, cap);
    } else if (g_video_q.count > 0) {
        n = td_queue_pop(&g_video_q, out, cap);
        if (n > 0 && out[0] == 2 && g_video_q.count == 0) {
            double delay = td_now_sec() - g_pending_since;
            g_video_pending = 0;
            if (g_req_quality == 0u) {
                if (delay > 0.045) {
                    g_rate_scale *= 0.8;
                    if (g_rate_scale < 0.16) g_rate_scale = 0.16;
                } else if (delay < 0.012) {
                    g_rate_scale += 0.004;
                    if (g_rate_scale > 1.0) g_rate_scale = 1.0;
                }
            }
            if (g_capture_wake) SetEvent(g_capture_wake);
        }
    }
    LeaveCriticalSection(&g_cs);
    return (uint64_t)n;
}

int32_t td_screen_apply(const uint8_t *b, size_t n) {
    if (!b || n == 0 || g_role == 0u || InterlockedCompareExchange(&g_ended, 0, 0)) return 0;
    if (g_role == 4u && g_closing_until > 0.0) return 1;

    if (b[0] == 21u) {
        td_receive_board(b, n);
        return 1;
    }

    if (g_role == 4u) {
        if (b[0] == 2u) {
            if (n <= 17u) return 0;
            uint32_t w = td_rd_u16be(b + 7);
            uint32_t h = td_rd_u16be(b + 9);
            if (w == 0u || h == 0u || w > 4096u || h > 4096u || ((w | h) & 1u)) return 0;
            g_jpeg_w = g_jpeg_h = 0;
            int first = (g_pic_w == 0u);
            g_pic_w = w;
            g_pic_h = h;
            td_viewer_note_frame(b, n);
            if (g_video && g_canvas_hwnd) {
                uint16_t height;
                size_t start=17u+td_parse_caret(b+17,n-17,&g_caret,&height);
                td_win_video_decode_h264(g_video, g_canvas_hwnd, w, h, (b[5] & 1u) != 0 ? 1 : 0, b + start, n - start);
            }
            if (first && g_canvas_hwnd) InvalidateRect(g_canvas_hwnd, NULL, FALSE);
            return 1;
        }
        if (b[0] == 1u) {
            g_caret=0;
            uint8_t *bgra = NULL;
            uint32_t w = 0, h = 0;
            if (!td_wic_decode_to_bgra(b + 1, n - 1u, &bgra, &w, &h) || !bgra) return 0;
            size_t need = (size_t)w * (size_t)h * 4u;
            if (g_jpeg_cap < need) {
                uint8_t *nb = (uint8_t *)realloc(g_jpeg_canvas, need);
                if (!nb) { free(bgra); return 0; }
                g_jpeg_canvas = nb;
                g_jpeg_cap = need;
            }
            memcpy(g_jpeg_canvas, bgra, need);
            free(bgra);
            g_jpeg_w = w;
            g_jpeg_h = h;
            g_pic_w = w;
            g_pic_h = h;
            td_viewer_note_frame(b, n);
            if (g_video && g_canvas_hwnd) {
                td_win_video_present_bgra(g_video, g_canvas_hwnd, g_jpeg_canvas, w, h);
            }
            uint8_t ack[1] = { 16 };
            td_enqueue_ctrl(ack, 1);
            return 1;
        }
        if (b[0] == 25u) {
            if (n < 13u) return 0;
            uint32_t tx = td_rd_u16le(b + 1);
            uint32_t ty = td_rd_u16le(b + 3);
            uint32_t tw = td_rd_u16le(b + 5);
            uint32_t th = td_rd_u16le(b + 7);
            if (!g_jpeg_canvas || tx + tw > g_jpeg_w || ty + th > g_jpeg_h) {
                const uint8_t refresh = 17;
                td_enqueue_ctrl(&refresh, 1);
                return 1;
            }
            uint8_t *tile = NULL;
            uint32_t dw = 0, dh = 0;
            if (!td_wic_decode_to_bgra(b + 9, n - 9u, &tile, &dw, &dh) || !tile) return 0;
            if (dw != tw || dh != th) { free(tile); return 0; }
            for (uint32_t y = 0; y < th; y++) {
                memcpy(
                    g_jpeg_canvas + ((size_t)(ty + y) * (size_t)g_jpeg_w + (size_t)tx) * 4u,
                    tile + (size_t)y * (size_t)dw * 4u,
                    (size_t)tw * 4u
                );
            }
            free(tile);
            td_viewer_note_frame(b, n);
            if (g_video && g_canvas_hwnd) {
                td_win_video_present_bgra(g_video, g_canvas_hwnd, g_jpeg_canvas, g_jpeg_w, g_jpeg_h);
            }
            uint8_t ack[1] = { 16 };
            td_enqueue_ctrl(ack, 1);
            return 1;
        }
        return 0;
    }

    // Host mode: dispatch validated input and control packets.
    switch (b[0]) {
        case 11:
            if (n != 12u) return 0;
            td_inject_pointer(b[1], b[2], td_rd_u32le(b + 4), td_rd_u32le(b + 8));
            break;
        case 12:
            if (n != 5u) return 0;
            td_inject_vk(td_mac_to_vk(b[2]), b[1] != 0u);
            break;
        case 13:
            if (n != 12u) return 0;
            td_inject_scroll((int8_t)b[2], (int8_t)b[3], td_rd_u32le(b + 4), td_rd_u32le(b + 8));
            break;
        case 14:
            if (n <= 1u) return 0;
            td_inject_utf8_text(b + 1, n - 1u);
            break;
        case 15:
            td_release_all_host_input();
            break;
        case 16:
            break;
        case 17:
            InterlockedExchange(&g_force_key, 1);
            if (g_capture_wake) SetEvent(g_capture_wake);
            break;
        case 18:
            if (n != 2u) return 0;
            EnterCriticalSection(&g_cs);
            g_host_zoomed = b[1] ? 1 : 0;
            LeaveCriticalSection(&g_cs);
            InterlockedExchange(&g_config_dirty, 1);
            InterlockedExchange(&g_force_key, 1);
            if (g_capture_wake) SetEvent(g_capture_wake);
            break;
        case 19: {
            SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
            INPUT wake = {0};
            wake.type = INPUT_MOUSE;
            wake.mi.dwFlags = MOUSEEVENTF_MOVE;
            SendInput(1, &wake, sizeof(wake));
            InterlockedExchange(&g_force_key, 1);
            if (g_capture_wake) SetEvent(g_capture_wake);
            break;
        }
        case 20:
            if (n != 7u) return 0;
            g_copy_rev = GetClipboardSequenceNumber();
            g_copy_id = td_rd_u32le(b + 3);
            g_copy_until = td_now_sec() + 2.0;
            td_inject_ctrl_combo(b[1] == 7u ? 'X' : 'C');
            break;
        case 22:
            if (n != 5u) return 0;
            td_send_board(td_rd_u32le(b + 1), 0);
            break;
        case 23:
            if (n != 2u) return 0;
            EnterCriticalSection(&g_cs);
            g_host_cursor_mode = b[1] ? 1 : 0;
            LeaveCriticalSection(&g_cs);
            break;
        case 27:
            if (n != 2u || b[1] >= 2u) return 0;
            InterlockedExchange(&g_host_lock_on_disconnect, b[1] ? 1 : 0);
            InterlockedExchange(&g_ended, 1);
            break;
        default:
            return 0;
    }
    return 1;
}

void td_screen_close(void) {
    InterlockedExchange(&g_ended, 1);
    InterlockedExchange(&g_capture_stop, 1);
    g_closing_until = 0.0;
    if (g_disconnect_dlg) {
        DestroyWindow(g_disconnect_dlg);
        g_disconnect_dlg = NULL;
    }
    if (g_role >= 1u && g_role <= 3u) {
        td_release_all_host_input();
        SetThreadExecutionState(ES_CONTINUOUS);
        if (InterlockedExchange(&g_host_lock_on_disconnect, 0)) {
            LockWorkStation();
        }
    }
    if (g_capture_wake) SetEvent(g_capture_wake);
    if (g_capture_thread) {
        WaitForSingleObject(g_capture_thread, INFINITE);
        CloseHandle(g_capture_thread);
        g_capture_thread = NULL;
    }
    if (g_capture_wake) {
        CloseHandle(g_capture_wake);
        g_capture_wake = NULL;
    }

    if (g_host_bar) {
        UnregisterHotKey(g_host_bar, TD_HOTKEY_STOP_SHARE);
        DestroyWindow(g_host_bar);
        g_host_bar = NULL;
    }
    if (g_host_mutex) {
        CloseHandle(g_host_mutex);
        g_host_mutex = NULL;
    }

    if (g_video) {
        td_win_video_destroy(g_video);
        g_video = NULL;
    }
    if (g_viewer_hwnd) {
        DestroyWindow(g_viewer_hwnd);
        g_viewer_hwnd = NULL;
        g_canvas_hwnd = NULL;
        g_btn_quality = g_btn_zoom = g_btn_refresh = g_btn_clip = g_btn_full = g_btn_disc = NULL;
    }
    if (g_ui_font) {
        DeleteObject(g_ui_font);
        g_ui_font = NULL;
    }

    free(g_jpeg_canvas);
    g_jpeg_canvas = NULL;
    g_jpeg_w = g_jpeg_h = 0;
    g_jpeg_cap = 0;

    free(g_clip_in);
    g_clip_in = NULL;
    g_clip_in_len = 0;
    g_clip_in_cap = 0;

    if (g_cs_init) {
        EnterCriticalSection(&g_cs);
        td_queue_clear(&g_ctrl_q);
        td_queue_clear(&g_video_q);
        LeaveCriticalSection(&g_cs);
    }

    td_win_dxgi_release_timer();
    if (g_main_com_inited) {
        CoUninitialize();
        g_main_com_inited = 0;
    }
    g_role = 0u;
}

#endif // _WIN32
