#ifndef TANDEM_WIN32_SCREEN_INTERNAL_H
#define TANDEM_WIN32_SCREEN_INTERNAL_H

#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef COBJMACROS
#define COBJMACROS
#endif
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <stdint.h>
#include <stddef.h>

#if defined(_MSC_VER) && !defined(__clang__)
#define TD_RESTRICT __restrict
#else
#define TD_RESTRICT restrict
#endif

// ---- DXGI Desktop Duplication & GDI fallback capture (win32_dxgi.c) ----

extern uint64_t g_td_d3d_dev_gen;
extern uint64_t g_td_win_frame_gen;

void td_win_dxgi_ensure_dpi_and_timer(void);
void td_win_dxgi_release_timer(void);
void td_win_dxgi_shutdown(void);
void td_win_dxgi_active_rect(RECT *out);
int32_t td_win_dxgi_screen_size(uint32_t *out_w, uint32_t *out_h);
ID3D11Device *td_win_dxgi_get_device(void);

int32_t td_win_dxgi_read_gpu(
    int32_t (*cb)(ID3D11Device *dev, ID3D11DeviceContext *ctx, ID3D11Texture2D *tex,
                  uint32_t w, uint32_t h, int32_t cur_x, int32_t cur_y, int32_t cur_vis, void *ud),
    void *ud,
    int32_t force_read,
    int32_t include_cursor
);

int32_t td_win_dxgi_read_bgra(
    int32_t (*cb)(const uint8_t *bgra, uint32_t pitch, uint32_t w, uint32_t h,
                  int32_t cur_x, int32_t cur_y, int32_t cur_vis, void *ud),
    void *ud,
    int32_t force_read,
    int32_t include_cursor
);

// Fallback GDI BGRA capture into caller callback when DXGI duplication is unavailable.
int32_t td_win_gdi_read_bgra(
    int32_t (*cb)(const uint8_t *bgra, uint32_t pitch, uint32_t w, uint32_t h,
                  int32_t cur_x, int32_t cur_y, int32_t cur_vis, void *ud),
    void *ud,
    int32_t include_cursor
);

// ---- Media Foundation H.264 encoder (win32_h264_enc.c) ----

// out_flags bit 0 = IDR keyframe, bit 1 = SPS+PPS present, bit 7 = zero-copy VRAM GPU path.
int32_t td_win_h264_enc_init(uint32_t w, uint32_t h, uint32_t fps, uint32_t bitrate_bps);
int32_t td_win_h264_enc_capture_and_encode(
    int32_t force_key,
    int32_t include_cursor,
    uint32_t bitrate_bps,
    uint8_t *out_buf,
    size_t out_cap,
    uint32_t *out_flags
);
void td_win_h264_enc_close(void);

// ---- Media Foundation H.264 decoder + D3D11 Flip-Model presenter (win32_h264_dec.c) ----

typedef struct TdWinVideoPipeline TdWinVideoPipeline;

TdWinVideoPipeline *td_win_video_create(HWND hwnd, uint32_t init_w, uint32_t init_h);
void td_win_video_destroy(TdWinVideoPipeline *v);
void td_win_video_resize(TdWinVideoPipeline *v, uint32_t client_w, uint32_t client_h);
void td_win_video_get_rect(TdWinVideoPipeline *v, RECT *out_rc);
int32_t td_win_video_decode_h264(
    TdWinVideoPipeline *v,
    HWND hwnd,
    uint32_t w,
    uint32_t h,
    int32_t is_key,
    const uint8_t *annexb,
    size_t len
);
int32_t td_win_video_present_bgra(
    TdWinVideoPipeline *v,
    HWND hwnd,
    const uint8_t *bgra,
    uint32_t w,
    uint32_t h
);
void td_win_video_paint_fallback(TdWinVideoPipeline *v, HWND hwnd, HDC hdc);

#endif // TANDEM_WIN32_SCREEN_INTERNAL_H
