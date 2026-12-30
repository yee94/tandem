// Selected Windows DXGI Desktop Duplication & GDI fallback capture for Tandem.
// Portions adapted from BloodDesk (https://github.com/Dafenxz0/blooddesk) under the MIT License:
// Copyright (c) 2026 Dafenxz0. See THIRD_PARTY_NOTICES.txt for the full MIT license text.

#if defined(_WIN32)

#include "win32_screen_internal.h"
#include <mmsystem.h>
#include <string.h>

static const GUID TD_IID_ID3D10Multithread = {
    0x9b7e4e00, 0x342c, 0x4106, {0xa1, 0x9f, 0x4f, 0x27, 0x04, 0xf6, 0x89, 0xf0}
};

uint64_t g_td_d3d_dev_gen = 0;
uint64_t g_td_win_frame_gen = 0;

static int g_dpi_init = 0;
static int g_timer_active = 0;

// Monitor tracking (primary monitor by default).
static RECT g_mons[16];
static int  g_mon_count = 0;
static int  g_mon_idx   = 0;

// DXGI Desktop Duplication state.
static int                     g_dxgi_tried       = 0;
static int                     g_dxgi_active      = 0;
static int                     g_dxgi_has_img     = 0;
static int                     g_dxgi_gpu_has_img = 0;
static ID3D11Device           *g_d3d_dev          = NULL;
static ID3D11DeviceContext    *g_d3d_ctx          = NULL;
static IDXGIOutputDuplication *g_dupl             = NULL;
static ID3D11Texture2D        *g_staging          = NULL;
static ID3D11Texture2D        *g_gpu_copy         = NULL;
static int                     g_dxgi_w           = 0;
static int                     g_dxgi_h           = 0;

static int g_glast_cx = -9999, g_glast_cy = -9999, g_glast_cv = -1;
static int g_last_cx  = -9999, g_last_cy  = -9999, g_last_cv  = -1;

// Persistent GDI fallback DIB state.
static HDC     g_mem_dc   = NULL;
static HBITMAP g_dib      = NULL;
static HGDIOBJ g_old_bmp  = NULL;
static void   *g_bits     = NULL;
static int     g_cached_w = 0;
static int     g_cached_h = 0;

static BOOL CALLBACK td_enum_mon_cb(HMONITOR hmon, HDC hdc, LPRECT lprc, LPARAM data) {
    (void)hmon; (void)hdc; (void)data;
    if (lprc && g_mon_count < 16) {
        g_mons[g_mon_count++] = *lprc;
    }
    return TRUE;
}

static void td_refresh_monitors(void) {
    g_mon_count = 0;
    EnumDisplayMonitors(NULL, NULL, td_enum_mon_cb, 0);
    if (g_mon_count == 0) {
        g_mons[0].left = 0;
        g_mons[0].top = 0;
        g_mons[0].right = GetSystemMetrics(SM_CXSCREEN);
        g_mons[0].bottom = GetSystemMetrics(SM_CYSCREEN);
        g_mon_count = 1;
    }
    // Prefer the primary monitor containing (0, 0).
    g_mon_idx = 0;
    for (int i = 0; i < g_mon_count; i++) {
        if (g_mons[i].left == 0 && g_mons[i].top == 0) {
            g_mon_idx = i;
            break;
        }
    }
}

void td_win_dxgi_active_rect(RECT *out) {
    if (!out) return;
    if (g_mon_count == 0) td_refresh_monitors();
    *out = g_mons[g_mon_idx];
}

void td_win_dxgi_ensure_dpi_and_timer(void) {
    if (!g_dpi_init) {
        SetProcessDPIAware();
        g_dpi_init = 1;
    }
    if (!g_timer_active) {
        timeBeginPeriod(1);
        g_timer_active = 1;
    }
}

void td_win_dxgi_release_timer(void) {
    if (g_timer_active) {
        timeEndPeriod(1);
        g_timer_active = 0;
    }
}

static void td_gdi_shutdown(void) {
    if (g_mem_dc) {
        if (g_old_bmp) { SelectObject(g_mem_dc, g_old_bmp); g_old_bmp = NULL; }
        DeleteDC(g_mem_dc);
        g_mem_dc = NULL;
    }
    if (g_dib) { DeleteObject(g_dib); g_dib = NULL; }
    g_bits = NULL;
    g_cached_w = 0;
    g_cached_h = 0;
}

void td_win_dxgi_shutdown(void) {
    if (g_gpu_copy) { ID3D11Texture2D_Release(g_gpu_copy); g_gpu_copy = NULL; }
    if (g_staging)  { ID3D11Texture2D_Release(g_staging);  g_staging  = NULL; }
    if (g_dupl)     { IDXGIOutputDuplication_Release(g_dupl); g_dupl  = NULL; }
    if (g_d3d_ctx)  { ID3D11DeviceContext_Release(g_d3d_ctx); g_d3d_ctx = NULL; }
    if (g_d3d_dev)  { ID3D11Device_Release(g_d3d_dev); g_d3d_dev = NULL; }
    td_gdi_shutdown();
    g_dxgi_tried = 0;
    g_dxgi_active = 0;
    g_dxgi_has_img = 0;
    g_dxgi_gpu_has_img = 0;
    g_dxgi_w = 0;
    g_dxgi_h = 0;
    g_glast_cx = -9999; g_glast_cy = -9999; g_glast_cv = -1;
    g_last_cx  = -9999; g_last_cy  = -9999; g_last_cv  = -1;
    g_mon_count = 0;
}

static int td_dxgi_try_init(void) {
    if (g_dxgi_active) return 1;
    if (g_dxgi_tried) return 0;
    g_dxgi_tried = 1;

    td_refresh_monitors();
    D3D_FEATURE_LEVEL levels[] = { D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_10_1 };
    D3D_FEATURE_LEVEL got_level;
    RECT want_mr;
    td_win_dxgi_active_rect(&want_mr);

    IDXGIAdapter1 *chosen_adapter = NULL;
    IDXGIOutput   *chosen_output  = NULL;
    IDXGIAdapter1 *fallback_adapter = NULL;
    IDXGIOutput   *fallback_output  = NULL;
    int attached_seen = 0;

    IDXGIFactory1 *factory = NULL;
    if (SUCCEEDED(CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&factory)) && factory) {
        for (UINT ai = 0; !chosen_output; ai++) {
            IDXGIAdapter1 *adp = NULL;
            if (IDXGIFactory1_EnumAdapters1(factory, ai, &adp) == DXGI_ERROR_NOT_FOUND || !adp) break;
            DXGI_ADAPTER_DESC1 adesc;
            memset(&adesc, 0, sizeof(adesc));
            IDXGIAdapter1_GetDesc1(adp, &adesc);
            if (adesc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) {
                IDXGIAdapter1_Release(adp);
                continue;
            }
            for (UINT oi = 0; !chosen_output; oi++) {
                IDXGIOutput *out = NULL;
                if (IDXGIAdapter1_EnumOutputs(adp, oi, &out) == DXGI_ERROR_NOT_FOUND || !out) break;
                DXGI_OUTPUT_DESC odesc;
                memset(&odesc, 0, sizeof(odesc));
                if (SUCCEEDED(IDXGIOutput_GetDesc(out, &odesc)) && odesc.AttachedToDesktop) {
                    int rect_match = (odesc.DesktopCoordinates.left == want_mr.left &&
                                      odesc.DesktopCoordinates.top == want_mr.top &&
                                      odesc.DesktopCoordinates.right == want_mr.right &&
                                      odesc.DesktopCoordinates.bottom == want_mr.bottom);
                    if (rect_match) {
                        IDXGIAdapter1_AddRef(adp);
                        chosen_adapter = adp;
                        chosen_output = out;
                        break;
                    }
                    if (!fallback_output || attached_seen == g_mon_idx) {
                        if (fallback_output) IDXGIOutput_Release(fallback_output);
                        if (fallback_adapter) IDXGIAdapter1_Release(fallback_adapter);
                        IDXGIAdapter1_AddRef(adp);
                        IDXGIOutput_AddRef(out);
                        fallback_adapter = adp;
                        fallback_output = out;
                    }
                    attached_seen++;
                }
                IDXGIOutput_Release(out);
            }
            IDXGIAdapter1_Release(adp);
        }
        IDXGIFactory1_Release(factory);
    }

    if (!chosen_output && fallback_output) {
        chosen_adapter = fallback_adapter;
        chosen_output = fallback_output;
        fallback_adapter = NULL;
        fallback_output = NULL;
    }
    if (fallback_output) IDXGIOutput_Release(fallback_output);
    if (fallback_adapter) IDXGIAdapter1_Release(fallback_adapter);

    UINT dev_flags = D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT;
    HRESULT hr;
    if (chosen_adapter && chosen_output) {
        hr = D3D11CreateDevice(
            (IDXGIAdapter *)chosen_adapter, D3D_DRIVER_TYPE_UNKNOWN, NULL, dev_flags,
            levels, 2, D3D11_SDK_VERSION, &g_d3d_dev, &got_level, &g_d3d_ctx);
        if (FAILED(hr)) {
            hr = D3D11CreateDevice(
                (IDXGIAdapter *)chosen_adapter, D3D_DRIVER_TYPE_UNKNOWN, NULL, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                levels, 2, D3D11_SDK_VERSION, &g_d3d_dev, &got_level, &g_d3d_ctx);
        }
        IDXGIAdapter1_Release(chosen_adapter);
        chosen_adapter = NULL;
    } else {
        if (chosen_adapter) { IDXGIAdapter1_Release(chosen_adapter); chosen_adapter = NULL; }
        hr = D3D11CreateDevice(
            NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, dev_flags,
            levels, 2, D3D11_SDK_VERSION, &g_d3d_dev, &got_level, &g_d3d_ctx);
        if (FAILED(hr)) {
            hr = D3D11CreateDevice(
                NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                levels, 2, D3D11_SDK_VERSION, &g_d3d_dev, &got_level, &g_d3d_ctx);
        }
    }
    if (FAILED(hr) || !g_d3d_dev || !g_d3d_ctx) {
        if (chosen_output) IDXGIOutput_Release(chosen_output);
        td_win_dxgi_shutdown();
        g_dxgi_tried = 1;
        return 0;
    }

    ID3D10Multithread *mt = NULL;
    if (SUCCEEDED(ID3D11Device_QueryInterface(g_d3d_dev, &TD_IID_ID3D10Multithread, (void **)&mt)) && mt) {
        ID3D10Multithread_SetMultithreadProtected(mt, TRUE);
        ID3D10Multithread_Release(mt);
    }

    IDXGIOutput *output = chosen_output;
    if (!output) {
        IDXGIDevice *dxgi_dev = NULL;
        hr = ID3D11Device_QueryInterface(g_d3d_dev, &IID_IDXGIDevice, (void **)&dxgi_dev);
        if (FAILED(hr) || !dxgi_dev) { td_win_dxgi_shutdown(); g_dxgi_tried = 1; return 0; }
        IDXGIAdapter *adapter = NULL;
        hr = IDXGIDevice_GetAdapter(dxgi_dev, &adapter);
        IDXGIDevice_Release(dxgi_dev);
        if (FAILED(hr) || !adapter) { td_win_dxgi_shutdown(); g_dxgi_tried = 1; return 0; }
        hr = IDXGIAdapter_EnumOutputs(adapter, (UINT)g_mon_idx, &output);
        if (FAILED(hr) || !output) hr = IDXGIAdapter_EnumOutputs(adapter, 0, &output);
        IDXGIAdapter_Release(adapter);
        if (FAILED(hr) || !output) { td_win_dxgi_shutdown(); g_dxgi_tried = 1; return 0; }
    }

    IDXGIOutput1 *output1 = NULL;
    hr = IDXGIOutput_QueryInterface(output, &IID_IDXGIOutput1, (void **)&output1);
    IDXGIOutput_Release(output);
    if (FAILED(hr) || !output1) { td_win_dxgi_shutdown(); g_dxgi_tried = 1; return 0; }

    hr = IDXGIOutput1_DuplicateOutput(output1, (IUnknown *)g_d3d_dev, &g_dupl);
    IDXGIOutput1_Release(output1);
    if (FAILED(hr) || !g_dupl) { td_win_dxgi_shutdown(); g_dxgi_tried = 1; return 0; }

    DXGI_OUTDUPL_DESC desc;
    IDXGIOutputDuplication_GetDesc(g_dupl, &desc);
    g_dxgi_w = (int)desc.ModeDesc.Width;
    g_dxgi_h = (int)desc.ModeDesc.Height;
    if (g_dxgi_w <= 0 || g_dxgi_h <= 0) { td_win_dxgi_shutdown(); g_dxgi_tried = 1; return 0; }

    D3D11_TEXTURE2D_DESC td;
    memset(&td, 0, sizeof(td));
    td.Width = (UINT)g_dxgi_w;
    td.Height = (UINT)g_dxgi_h;
    td.MipLevels = 1;
    td.ArraySize = 1;
    td.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    td.SampleDesc.Count = 1;
    td.Usage = D3D11_USAGE_STAGING;
    td.CPUAccessFlags = D3D11_CPU_ACCESS_READ;

    hr = ID3D11Device_CreateTexture2D(g_d3d_dev, &td, NULL, &g_staging);
    if (FAILED(hr) || !g_staging) { td_win_dxgi_shutdown(); g_dxgi_tried = 1; return 0; }

    D3D11_TEXTURE2D_DESC gd;
    memset(&gd, 0, sizeof(gd));
    gd.Width = (UINT)g_dxgi_w;
    gd.Height = (UINT)g_dxgi_h;
    gd.MipLevels = 1;
    gd.ArraySize = 1;
    gd.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    gd.SampleDesc.Count = 1;
    gd.Usage = D3D11_USAGE_DEFAULT;
    gd.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
    if (FAILED(ID3D11Device_CreateTexture2D(g_d3d_dev, &gd, NULL, &g_gpu_copy))) {
        gd.BindFlags = 0;
        ID3D11Device_CreateTexture2D(g_d3d_dev, &gd, NULL, &g_gpu_copy);
    }

    g_dxgi_active = 1;
    g_td_d3d_dev_gen++;
    return 1;
}

ID3D11Device *td_win_dxgi_get_device(void) {
    td_win_dxgi_ensure_dpi_and_timer();
    if (!td_dxgi_try_init()) return NULL;
    return g_d3d_dev;
}

int32_t td_win_dxgi_screen_size(uint32_t *out_w, uint32_t *out_h) {
    td_win_dxgi_ensure_dpi_and_timer();
    RECT mr;
    td_win_dxgi_active_rect(&mr);
    int w = mr.right - mr.left;
    int h = mr.bottom - mr.top;
    if (w <= 0 || h <= 0) return -1;
    if (out_w) *out_w = (uint32_t)w;
    if (out_h) *out_h = (uint32_t)h;
    return 0;
}

static void td_query_cursor(int include_cursor, int *out_vis, int *out_x, int *out_y) {
    if (!include_cursor) {
        *out_vis = 0; *out_x = -1; *out_y = -1;
        return;
    }
    CURSORINFO ci;
    ci.cbSize = sizeof(ci);
    int vis = GetCursorInfo(&ci) && (ci.flags & CURSOR_SHOWING);
    RECT mr;
    td_win_dxgi_active_rect(&mr);
    *out_vis = vis;
    *out_x = vis ? (int)(ci.ptScreenPos.x - mr.left) : -1;
    *out_y = vis ? (int)(ci.ptScreenPos.y - mr.top) : -1;
}

int32_t td_win_dxgi_read_gpu(
    int32_t (*cb)(ID3D11Device *dev, ID3D11DeviceContext *ctx, ID3D11Texture2D *tex,
                  uint32_t w, uint32_t h, int32_t cur_x, int32_t cur_y, int32_t cur_vis, void *ud),
    void *ud,
    int32_t force_read,
    int32_t include_cursor
) {
    td_win_dxgi_ensure_dpi_and_timer();
    if (!cb || !td_dxgi_try_init() || !g_gpu_copy) return -1;

    int cur_vis = 0, cur_x = -1, cur_y = -1;
    td_query_cursor(include_cursor, &cur_vis, &cur_x, &cur_y);
    int cur_moved = (cur_vis != g_glast_cv) || (cur_vis && (cur_x != g_glast_cx || cur_y != g_glast_cy));

    DXGI_OUTDUPL_FRAME_INFO info;
    IDXGIResource *res = NULL;
    UINT timeout_ms = g_dxgi_gpu_has_img ? 0u : 16u;
    HRESULT hr = IDXGIOutputDuplication_AcquireNextFrame(g_dupl, timeout_ms, &info, &res);

    if (hr == DXGI_ERROR_WAIT_TIMEOUT) {
        if (!g_dxgi_gpu_has_img) return -1;
        if (!force_read && !cur_moved) return 0;
        int32_t rc = cb(g_d3d_dev, g_d3d_ctx, g_gpu_copy, (uint32_t)g_dxgi_w, (uint32_t)g_dxgi_h, cur_x, cur_y, cur_vis, ud);
        g_glast_cx = cur_x; g_glast_cy = cur_y; g_glast_cv = cur_vis;
        if (cur_moved) g_td_win_frame_gen++;
        return rc >= 0 ? 1 : rc;
    }

    if (FAILED(hr) || !res) {
        if (hr == DXGI_ERROR_ACCESS_LOST) {
            td_win_dxgi_shutdown();
        }
        return -1;
    }

    if (g_dxgi_gpu_has_img && info.LastPresentTime.QuadPart == 0) {
        IDXGIResource_Release(res);
        IDXGIOutputDuplication_ReleaseFrame(g_dupl);
        if (!force_read && !cur_moved) return 0;
        int32_t rc = cb(g_d3d_dev, g_d3d_ctx, g_gpu_copy, (uint32_t)g_dxgi_w, (uint32_t)g_dxgi_h, cur_x, cur_y, cur_vis, ud);
        g_glast_cx = cur_x; g_glast_cy = cur_y; g_glast_cv = cur_vis;
        if (cur_moved) g_td_win_frame_gen++;
        return rc >= 0 ? 1 : rc;
    }

    ID3D11Texture2D *tex = NULL;
    hr = IDXGIResource_QueryInterface(res, &IID_ID3D11Texture2D, (void **)&tex);
    IDXGIResource_Release(res);
    if (FAILED(hr) || !tex) {
        IDXGIOutputDuplication_ReleaseFrame(g_dupl);
        return -1;
    }

    ID3D11DeviceContext_CopyResource(g_d3d_ctx, (ID3D11Resource *)g_gpu_copy, (ID3D11Resource *)tex);
    ID3D11Texture2D_Release(tex);
    IDXGIOutputDuplication_ReleaseFrame(g_dupl);

    g_dxgi_gpu_has_img = 1;
    g_dxgi_has_img = 0;
    int32_t rc = cb(g_d3d_dev, g_d3d_ctx, g_gpu_copy, (uint32_t)g_dxgi_w, (uint32_t)g_dxgi_h, cur_x, cur_y, cur_vis, ud);
    g_glast_cx = cur_x; g_glast_cy = cur_y; g_glast_cv = cur_vis;
    g_td_win_frame_gen++;
    return rc >= 0 ? 1 : rc;
}

int32_t td_win_dxgi_read_bgra(
    int32_t (*cb)(const uint8_t *bgra, uint32_t pitch, uint32_t w, uint32_t h,
                  int32_t cur_x, int32_t cur_y, int32_t cur_vis, void *ud),
    void *ud,
    int32_t force_read,
    int32_t include_cursor
) {
    td_win_dxgi_ensure_dpi_and_timer();
    if (!cb || !td_dxgi_try_init()) return -1;

    int cur_vis = 0, cur_x = -1, cur_y = -1;
    td_query_cursor(include_cursor, &cur_vis, &cur_x, &cur_y);
    int cur_moved = (cur_vis != g_last_cv) || (cur_vis && (cur_x != g_last_cx || cur_y != g_last_cy));

    DXGI_OUTDUPL_FRAME_INFO info;
    IDXGIResource *res = NULL;
    UINT timeout_ms = g_dxgi_has_img ? 0u : 16u;
    HRESULT hr = IDXGIOutputDuplication_AcquireNextFrame(g_dupl, timeout_ms, &info, &res);

    if (hr == DXGI_ERROR_WAIT_TIMEOUT) {
        if (!g_dxgi_has_img) {
            if (g_dxgi_gpu_has_img && g_gpu_copy) {
                ID3D11DeviceContext_CopyResource(g_d3d_ctx, (ID3D11Resource *)g_staging, (ID3D11Resource *)g_gpu_copy);
                g_dxgi_has_img = 1;
            } else {
                return -1;
            }
        }
        if (!force_read && !cur_moved) return 0;
        D3D11_MAPPED_SUBRESOURCE mapped;
        hr = ID3D11DeviceContext_Map(g_d3d_ctx, (ID3D11Resource *)g_staging, 0, D3D11_MAP_READ, 0, &mapped);
        if (FAILED(hr) || !mapped.pData) return -1;
        int32_t rc = cb((const uint8_t *)mapped.pData, mapped.RowPitch, (uint32_t)g_dxgi_w, (uint32_t)g_dxgi_h, cur_x, cur_y, cur_vis, ud);
        ID3D11DeviceContext_Unmap(g_d3d_ctx, (ID3D11Resource *)g_staging, 0);
        g_last_cx = cur_x; g_last_cy = cur_y; g_last_cv = cur_vis;
        if (cur_moved) g_td_win_frame_gen++;
        return rc >= 0 ? 1 : rc;
    }

    if (FAILED(hr) || !res) {
        if (hr == DXGI_ERROR_ACCESS_LOST) {
            td_win_dxgi_shutdown();
        }
        return -1;
    }

    if (g_dxgi_has_img && info.LastPresentTime.QuadPart == 0) {
        IDXGIResource_Release(res);
        IDXGIOutputDuplication_ReleaseFrame(g_dupl);
        if (!force_read && !cur_moved) return 0;
        D3D11_MAPPED_SUBRESOURCE mapped;
        hr = ID3D11DeviceContext_Map(g_d3d_ctx, (ID3D11Resource *)g_staging, 0, D3D11_MAP_READ, 0, &mapped);
        if (FAILED(hr) || !mapped.pData) return -1;
        int32_t rc = cb((const uint8_t *)mapped.pData, mapped.RowPitch, (uint32_t)g_dxgi_w, (uint32_t)g_dxgi_h, cur_x, cur_y, cur_vis, ud);
        ID3D11DeviceContext_Unmap(g_d3d_ctx, (ID3D11Resource *)g_staging, 0);
        g_last_cx = cur_x; g_last_cy = cur_y; g_last_cv = cur_vis;
        if (cur_moved) g_td_win_frame_gen++;
        return rc >= 0 ? 1 : rc;
    }

    ID3D11Texture2D *tex = NULL;
    hr = IDXGIResource_QueryInterface(res, &IID_ID3D11Texture2D, (void **)&tex);
    IDXGIResource_Release(res);
    if (FAILED(hr) || !tex) {
        IDXGIOutputDuplication_ReleaseFrame(g_dupl);
        return -1;
    }

    ID3D11DeviceContext_CopyResource(g_d3d_ctx, (ID3D11Resource *)g_staging, (ID3D11Resource *)tex);
    ID3D11Texture2D_Release(tex);
    IDXGIOutputDuplication_ReleaseFrame(g_dupl);

    D3D11_MAPPED_SUBRESOURCE mapped;
    hr = ID3D11DeviceContext_Map(g_d3d_ctx, (ID3D11Resource *)g_staging, 0, D3D11_MAP_READ, 0, &mapped);
    if (FAILED(hr) || !mapped.pData) return -1;

    int32_t rc = cb((const uint8_t *)mapped.pData, mapped.RowPitch, (uint32_t)g_dxgi_w, (uint32_t)g_dxgi_h, cur_x, cur_y, cur_vis, ud);
    ID3D11DeviceContext_Unmap(g_d3d_ctx, (ID3D11Resource *)g_staging, 0);
    g_dxgi_has_img = 1;
    g_last_cx = cur_x; g_last_cy = cur_y; g_last_cv = cur_vis;
    g_td_win_frame_gen++;
    return rc >= 0 ? 1 : rc;
}

static int td_ensure_dib(HDC screen_dc, int w, int h) {
    if (g_mem_dc && g_dib && g_bits && g_cached_w == w && g_cached_h == h) return 1;
    td_gdi_shutdown();

    g_mem_dc = CreateCompatibleDC(screen_dc);
    if (!g_mem_dc) return 0;

    BITMAPINFO bmi;
    memset(&bmi, 0, sizeof(bmi));
    bmi.bmiHeader.biSize        = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth       = w;
    bmi.bmiHeader.biHeight      = -h; // top-down BGRA
    bmi.bmiHeader.biPlanes      = 1;
    bmi.bmiHeader.biBitCount    = 32;
    bmi.bmiHeader.biCompression = BI_RGB;

    g_dib = CreateDIBSection(screen_dc, &bmi, DIB_RGB_COLORS, &g_bits, NULL, 0);
    if (!g_dib || !g_bits) {
        DeleteDC(g_mem_dc);
        g_mem_dc = NULL;
        return 0;
    }
    g_old_bmp = SelectObject(g_mem_dc, g_dib);
    g_cached_w = w;
    g_cached_h = h;
    return 1;
}

int32_t td_win_gdi_read_bgra(
    int32_t (*cb)(const uint8_t *bgra, uint32_t pitch, uint32_t w, uint32_t h,
                  int32_t cur_x, int32_t cur_y, int32_t cur_vis, void *ud),
    void *ud,
    int32_t include_cursor
) {
    td_win_dxgi_ensure_dpi_and_timer();
    if (!cb) return -1;

    RECT mr;
    td_win_dxgi_active_rect(&mr);
    int w = mr.right - mr.left;
    int h = mr.bottom - mr.top;
    if (w <= 0 || h <= 0) return -1;

    HDC screen_dc = GetDC(NULL);
    if (!screen_dc) return -2;
    if (!td_ensure_dib(screen_dc, w, h)) {
        ReleaseDC(NULL, screen_dc);
        return -3;
    }

    BOOL ok = BitBlt(g_mem_dc, 0, 0, w, h, screen_dc, mr.left, mr.top, SRCCOPY | CAPTUREBLT);
    ReleaseDC(NULL, screen_dc);
    if (!ok) return -4;

    int cur_vis = 0, cur_x = -1, cur_y = -1;
    td_query_cursor(include_cursor, &cur_vis, &cur_x, &cur_y);

    int32_t rc = cb((const uint8_t *)g_bits, (uint32_t)w * 4u, (uint32_t)w, (uint32_t)h, cur_x, cur_y, cur_vis, ud);
    g_td_win_frame_gen++;
    return rc >= 0 ? 1 : rc;
}

#endif // _WIN32
