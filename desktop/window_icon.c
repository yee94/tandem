#define WIN32_LEAN_AND_MEAN
#include <windows.h>

static BOOL CALLBACK set_window_icon(HWND window, LPARAM result) {
    WCHAR title[32];
    if (!GetWindowTextW(window, title, 32) || lstrcmpW(title, L"Tandem")) return TRUE;
    HINSTANCE module = GetModuleHandleW(NULL);
    HICON large = LoadIconW(module, MAKEINTRESOURCEW(1));
    HICON small = (HICON)LoadImageW(module, MAKEINTRESOURCEW(1), IMAGE_ICON,
        GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_SHARED);
    if (large) SendMessageW(window, WM_SETICON, ICON_BIG, (LPARAM)large);
    if (small) SendMessageW(window, WM_SETICON, ICON_SMALL, (LPARAM)small);
    *(int *)result = large && small &&
        (HICON)SendMessageW(window, WM_GETICON, ICON_BIG, 0) == large &&
        (HICON)SendMessageW(window, WM_GETICON, ICON_SMALL, 0) == small;
    return FALSE;
}

int tandem_window_icon(void) {
    int installed = 0;
    EnumThreadWindows(GetCurrentThreadId(), set_window_icon, (LPARAM)&installed);
    return installed;
}
