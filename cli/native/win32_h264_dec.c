// Selected Windows Media Foundation Low-Latency H.264 Decoder & D3D11 Flip-Model Presenter for Tandem.
// Portions adapted from BloodDesk (https://github.com/Dafenxz0/blooddesk) under the MIT License:
// Copyright (c) 2026 Dafenxz0. See THIRD_PARTY_NOTICES.txt for the full MIT license text.

#if defined(_WIN32)

#include "win32_screen_internal.h"
#include <strmif.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mftransform.h>
#include <mferror.h>
#include <codecapi.h>
#include <stdlib.h>
#include <string.h>

#ifndef DXGI_SWAP_CHAIN_FLAG_ALLOW_TEARING
#define DXGI_SWAP_CHAIN_FLAG_ALLOW_TEARING 0x00000800u
#endif
#ifndef DXGI_PRESENT_ALLOW_TEARING
#define DXGI_PRESENT_ALLOW_TEARING 0x00000200u
#endif

static const GUID TD_DEC_IID_IDXGIDevice1 = {
    0x77db970f, 0x6276, 0x48ba, {0xba, 0x28, 0x07, 0x01, 0x43, 0xb4, 0x39, 0x2c}
};
static const GUID TD_DEC_CLSID_MSH264_DEC = {
    0x62ce7e72, 0x4c71, 0x4d20, {0xb1, 0x5d, 0x45, 0x28, 0x31, 0xa8, 0x7d, 0x9d}
};
static const GUID TD_DEC_IID_ID3D11VideoDevice = {
    0x10ec4d5b, 0x975a, 0x4689, {0xb9, 0xe4, 0xd0, 0xaa, 0xc3, 0x0f, 0xe3, 0x33}
};
static const GUID TD_DEC_IID_ID3D11VideoContext = {
    0x61f21c45, 0x3c0e, 0x4a74, {0x9c, 0xea, 0x67, 0x10, 0x0d, 0x9a, 0xd5, 0xe4}
};
static const GUID TD_DEC_IID_IMFDXGIBuffer = {
    0xe7174cfa, 0x1c9e, 0x48b1, {0x88, 0x66, 0x62, 0x62, 0x26, 0xbf, 0xc2, 0x58}
};
static const GUID TD_DEC_IID_ID3D10Multithread = {
    0x9b7e4e00, 0x342c, 0x4106, {0xa1, 0x9f, 0x4f, 0x27, 0x04, 0xf6, 0x89, 0xf0}
};
static const GUID TD_DEC_IID_ICodecAPI = {
    0x901db4c7, 0x31ce, 0x41a2, {0x85, 0xdc, 0x8f, 0xa0, 0xbf, 0x41, 0xb8, 0xda}
};
static const GUID TD_DEC_CODECAPI_AVLowLatencyMode = {
    0x9c27891a, 0xed7a, 0x40e1, {0x88, 0xe8, 0xb2, 0x27, 0x27, 0xa0, 0x24, 0xee}
};
static const GUID TD_DEC_MFSampleExtension_CleanPoint = {
    0x9cdf01d8, 0xa0f0, 0x43ba, {0xb0, 0x77, 0xea, 0xa0, 0x6c, 0xbd, 0x72, 0x8a}
};

struct TdWinVideoPipeline {
    ID3D11Device                   *dev;
    ID3D11DeviceContext            *ctx;
    IDXGISwapChain                 *sc;
    ID3D11VideoDevice              *vdev;
    ID3D11VideoContext             *vctx;
    ID3D11VideoProcessorEnumerator *vpenum;
    ID3D11VideoProcessor           *vp;
    ID3D11Texture2D                *nv12_tex;
    ID3D11VideoProcessorInputView  *in_view;
    ID3D11Texture2D                *bgra_tex;
    ID3D11VideoProcessorInputView  *bgra_view;
    ID3D11VideoProcessorOutputView *out_view;
    IMFDXGIDeviceManager           *dxgi_mgr;
    UINT                            dxgi_token;
    uint32_t vp_w, vp_h;
    uint32_t bgra_tex_w, bgra_tex_h;
    uint32_t sc_w, sc_h;
    int gpu_ready;
    int hw_dec_active;
    int allow_tearing;

    // Cached zero-copy NVDEC/QSV/VCN VideoProcessorInputViews.
    ID3D11Texture2D                *zv_tex[16];
    UINT                            zv_sub[16];
    ID3D11VideoProcessorInputView  *zv_view[16];
    int                             zv_count;

    // Pooled MF input sample/buffer.
    IMFSample                      *in_samp;
    IMFMediaBuffer                 *in_buf;
    size_t                          in_buf_cap;

    // Media Foundation H.264 decoder.
    IMFTransform *dec;
    uint32_t dec_w, dec_h;
    uint32_t out_stride;
    uint32_t out_h;
    int mf_started;
    int com_inited;
    int64_t pts;

    // CPU fallback BGRA buffer (for software GDI present or JPEG frames).
    uint8_t *bgra;
    uint32_t bgra_w, bgra_h;
    size_t   bgra_cap;
    int      has_bgra;

    RECT video_rc;
};

static void vp_clear_zv_cache(TdWinVideoPipeline *v) {
    for (int i = 0; i < v->zv_count; i++) {
        if (v->zv_view[i]) { ID3D11VideoProcessorInputView_Release(v->zv_view[i]); v->zv_view[i] = NULL; }
        v->zv_tex[i] = NULL;
        v->zv_sub[i] = 0;
    }
    v->zv_count = 0;
}

static void vp_release_views(TdWinVideoPipeline *v) {
    vp_clear_zv_cache(v);
    if (v->bgra_view) { ID3D11VideoProcessorInputView_Release(v->bgra_view); v->bgra_view = NULL; }
    if (v->bgra_tex)  { ID3D11Texture2D_Release(v->bgra_tex); v->bgra_tex = NULL; }
    v->bgra_tex_w = 0; v->bgra_tex_h = 0;
    if (v->in_view)  { ID3D11VideoProcessorInputView_Release(v->in_view); v->in_view = NULL; }
    if (v->nv12_tex) { ID3D11Texture2D_Release(v->nv12_tex); v->nv12_tex = NULL; }
    if (v->vp)       { ID3D11VideoProcessor_Release(v->vp); v->vp = NULL; }
    if (v->vpenum)   { ID3D11VideoProcessorEnumerator_Release(v->vpenum); v->vpenum = NULL; }
    v->vp_w = 0; v->vp_h = 0;
}

static void vp_release_outview(TdWinVideoPipeline *v) {
    if (v->out_view) { ID3D11VideoProcessorOutputView_Release(v->out_view); v->out_view = NULL; }
}

static void vp_destroy_d3d(TdWinVideoPipeline *v) {
    vp_release_views(v);
    vp_release_outview(v);
    if (v->dxgi_mgr) { IMFDXGIDeviceManager_Release(v->dxgi_mgr); v->dxgi_mgr = NULL; }
    if (v->vctx) { ID3D11VideoContext_Release(v->vctx); v->vctx = NULL; }
    if (v->vdev) { ID3D11VideoDevice_Release(v->vdev); v->vdev = NULL; }
    if (v->sc)   { IDXGISwapChain_Release(v->sc); v->sc = NULL; }
    if (v->ctx)  { ID3D11DeviceContext_Release(v->ctx); v->ctx = NULL; }
    if (v->dev)  { ID3D11Device_Release(v->dev); v->dev = NULL; }
    v->gpu_ready = 0;
    v->hw_dec_active = 0;
}

static void vp_destroy_dec(TdWinVideoPipeline *v) {
    vp_clear_zv_cache(v);
    if (v->in_buf)  { IMFMediaBuffer_Release(v->in_buf); v->in_buf = NULL; }
    if (v->in_samp) { IMFSample_Release(v->in_samp); v->in_samp = NULL; }
    v->in_buf_cap = 0;
    if (v->dec) {
        IMFTransform_ProcessMessage(v->dec, MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
        IMFTransform_ProcessMessage(v->dec, MFT_MESSAGE_COMMAND_FLUSH, 0);
        IMFTransform_Release(v->dec);
        v->dec = NULL;
    }
    v->dec_w = 0; v->dec_h = 0;
}

static int vp_create_outview(TdWinVideoPipeline *v) {
    vp_release_outview(v);
    if (!v->sc || !v->vdev || !v->vpenum) return -1;
    ID3D11Texture2D *bb = NULL;
    if (FAILED(IDXGISwapChain_GetBuffer(v->sc, 0, &IID_ID3D11Texture2D, (void **)&bb))) return -1;
    D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC ovd;
    memset(&ovd, 0, sizeof(ovd));
    ovd.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
    HRESULT hr = ID3D11VideoDevice_CreateVideoProcessorOutputView(
        v->vdev, (ID3D11Resource *)bb, v->vpenum, &ovd, &v->out_view);
    ID3D11Texture2D_Release(bb);
    return SUCCEEDED(hr) ? 0 : -1;
}

static int vp_init_d3d(TdWinVideoPipeline *v, HWND hwnd, uint32_t w, uint32_t h) {
    vp_destroy_d3d(v);
    if (w < 64) w = 64;
    if (h < 64) h = 64;

    DXGI_SWAP_CHAIN_DESC sd;
    memset(&sd, 0, sizeof(sd));
    sd.BufferCount = 2;
    sd.BufferDesc.Width = w;
    sd.BufferDesc.Height = h;
    sd.BufferDesc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
    sd.OutputWindow = hwnd;
    sd.SampleDesc.Count = 1;
    sd.Windowed = TRUE;
    sd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
    sd.Flags = DXGI_SWAP_CHAIN_FLAG_ALLOW_TEARING;

    D3D_FEATURE_LEVEL fl = D3D_FEATURE_LEVEL_11_0;
    v->allow_tearing = 1;
    HRESULT hr = D3D11CreateDeviceAndSwapChain(
        NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT,
        &fl, 1, D3D11_SDK_VERSION, &sd, &v->sc, &v->dev, NULL, &v->ctx);
    if (FAILED(hr)) {
        sd.Flags = 0;
        v->allow_tearing = 0;
        hr = D3D11CreateDeviceAndSwapChain(
            NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            &fl, 1, D3D11_SDK_VERSION, &sd, &v->sc, &v->dev, NULL, &v->ctx);
    }
    if (FAILED(hr)) {
        sd.SwapEffect = DXGI_SWAP_EFFECT_DISCARD;
        sd.Flags = 0;
        v->allow_tearing = 0;
        hr = D3D11CreateDeviceAndSwapChain(
            NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            &fl, 1, D3D11_SDK_VERSION, &sd, &v->sc, &v->dev, NULL, &v->ctx);
    }
    if (FAILED(hr)) return -1;

    IDXGIDevice1 *dxgi1 = NULL;
    if (SUCCEEDED(ID3D11Device_QueryInterface(v->dev, &TD_DEC_IID_IDXGIDevice1, (void **)&dxgi1)) && dxgi1) {
        IDXGIDevice1_SetMaximumFrameLatency(dxgi1, 1);
        IDXGIDevice1_Release(dxgi1);
    }

    if (FAILED(ID3D11Device_QueryInterface(v->dev, &TD_DEC_IID_ID3D11VideoDevice, (void **)&v->vdev)) ||
        FAILED(ID3D11DeviceContext_QueryInterface(v->ctx, &TD_DEC_IID_ID3D11VideoContext, (void **)&v->vctx))) {
        vp_destroy_d3d(v);
        return -2;
    }

    ID3D10Multithread *mt = NULL;
    if (SUCCEEDED(ID3D11Device_QueryInterface(v->dev, &TD_DEC_IID_ID3D10Multithread, (void **)&mt)) && mt) {
        ID3D10Multithread_SetMultithreadProtected(mt, TRUE);
        ID3D10Multithread_Release(mt);
    }

    if (SUCCEEDED(MFCreateDXGIDeviceManager(&v->dxgi_token, &v->dxgi_mgr)) && v->dxgi_mgr) {
        if (FAILED(IMFDXGIDeviceManager_ResetDevice(v->dxgi_mgr, (IUnknown *)v->dev, v->dxgi_token))) {
            IMFDXGIDeviceManager_Release(v->dxgi_mgr);
            v->dxgi_mgr = NULL;
        }
    }
    v->sc_w = w; v->sc_h = h;
    v->gpu_ready = 1;
    return 0;
}

static RECT compute_fit_rect(int win_w, int win_h, int src_w, int src_h) {
    RECT r = {0, 0, win_w, win_h};
    if (win_w <= 0 || win_h <= 0 || src_w <= 0 || src_h <= 0) return r;
    double sa = (double)src_w / (double)src_h;
    double wa = (double)win_w / (double)win_h;
    int dw = win_w, dh = win_h;
    if (wa > sa) dw = (int)(win_h * sa + 0.5);
    else         dh = (int)(win_w / sa + 0.5);
    r.left = (win_w - dw) / 2;
    r.top  = (win_h - dh) / 2;
    r.right = r.left + dw;
    r.bottom = r.top + dh;
    return r;
}

static int vp_ensure_nv12_pipeline(TdWinVideoPipeline *v, uint32_t fw, uint32_t fh) {
    if (!v->gpu_ready) return -1;
    if (v->vp && v->vp_w == fw && v->vp_h == fh && v->nv12_tex && v->in_view) {
        if (!v->out_view) return vp_create_outview(v);
        return 0;
    }
    vp_release_views(v);
    vp_release_outview(v);

    D3D11_VIDEO_PROCESSOR_CONTENT_DESC cd;
    memset(&cd, 0, sizeof(cd));
    cd.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
    cd.InputWidth = fw; cd.InputHeight = fh;
    cd.OutputWidth = v->sc_w ? v->sc_w : fw;
    cd.OutputHeight = v->sc_h ? v->sc_h : fh;
    cd.Usage = D3D11_VIDEO_USAGE_PLAYBACK_NORMAL;

    if (FAILED(ID3D11VideoDevice_CreateVideoProcessorEnumerator(v->vdev, &cd, &v->vpenum))) return -1;
    if (FAILED(ID3D11VideoDevice_CreateVideoProcessor(v->vdev, v->vpenum, 0, &v->vp))) { vp_release_views(v); return -2; }

    D3D11_TEXTURE2D_DESC td;
    memset(&td, 0, sizeof(td));
    td.Width = fw; td.Height = fh; td.MipLevels = 1; td.ArraySize = 1;
    td.Format = DXGI_FORMAT_NV12;
    td.SampleDesc.Count = 1;
    td.Usage = D3D11_USAGE_DEFAULT;
    td.BindFlags = D3D11_BIND_DECODER;
    if (FAILED(ID3D11Device_CreateTexture2D(v->dev, &td, NULL, &v->nv12_tex))) {
        td.BindFlags = 0;
        if (FAILED(ID3D11Device_CreateTexture2D(v->dev, &td, NULL, &v->nv12_tex))) {
            vp_release_views(v);
            return -3;
        }
    }

    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC ivd;
    memset(&ivd, 0, sizeof(ivd));
    ivd.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
    if (FAILED(ID3D11VideoDevice_CreateVideoProcessorInputView(
            v->vdev, (ID3D11Resource *)v->nv12_tex, v->vpenum, &ivd, &v->in_view))) {
        vp_release_views(v);
        return -4;
    }
    if (vp_create_outview(v) != 0) { vp_release_views(v); return -5; }

    D3D11_VIDEO_PROCESSOR_COLOR_SPACE in_cs;
    memset(&in_cs, 0, sizeof(in_cs));
    in_cs.Nominal_Range = 1;
    ID3D11VideoContext_VideoProcessorSetStreamColorSpace(v->vctx, v->vp, 0, &in_cs);

    D3D11_VIDEO_COLOR bg;
    memset(&bg, 0, sizeof(bg));
    bg.RGBA.R = 0.0f; bg.RGBA.G = 0.0f; bg.RGBA.B = 0.0f; bg.RGBA.A = 1.0f;
    ID3D11VideoContext_VideoProcessorSetOutputBackgroundColor(v->vctx, v->vp, FALSE, &bg);

    v->vp_w = fw; v->vp_h = fh;
    return 0;
}

static void nv12_to_bgra(const uint8_t *nv12, uint32_t stride, uint32_t aligned_h, uint32_t w, uint32_t h, uint8_t *bgra) {
    const uint8_t *y_plane = nv12;
    const uint8_t *uv_plane = nv12 + (size_t)stride * (size_t)aligned_h;
    for (uint32_t y = 0; y < h; y++) {
        const uint8_t *yr = y_plane + (size_t)y * stride;
        const uint8_t *uvr = uv_plane + (size_t)(y >> 1) * stride;
        uint8_t *dst = bgra + (size_t)y * w * 4u;
        for (uint32_t x = 0; x < w; x++) {
            int Y = (int)yr[x] - 16;
            int U = (int)uvr[(x & ~1u)] - 128;
            int V = (int)uvr[(x & ~1u) + 1] - 128;
            if (Y < 0) Y = 0;
            int C = 298 * Y + 128;
            int r = (C + 409 * V) >> 8;
            int g = (C - 100 * U - 208 * V) >> 8;
            int b = (C + 516 * U) >> 8;
            dst[x * 4 + 0] = (uint8_t)(b < 0 ? 0 : (b > 255 ? 255 : b));
            dst[x * 4 + 1] = (uint8_t)(g < 0 ? 0 : (g > 255 ? 255 : g));
            dst[x * 4 + 2] = (uint8_t)(r < 0 ? 0 : (r > 255 ? 255 : r));
            dst[x * 4 + 3] = 255;
        }
    }
}

static int mf_configure_nv12_out(TdWinVideoPipeline *v) {
    for (DWORD i = 0; i < 16; i++) {
        IMFMediaType *ot = NULL;
        HRESULT hr = IMFTransform_GetOutputAvailableType(v->dec, 0, i, &ot);
        if (FAILED(hr)) break;
        GUID sub = {0};
        IMFMediaType_GetGUID(ot, &MF_MT_SUBTYPE, &sub);
        if (memcmp(&sub, &MFVideoFormat_NV12, sizeof(GUID)) == 0) {
            hr = IMFTransform_SetOutputType(v->dec, 0, ot, 0);
            if (SUCCEEDED(hr)) {
                UINT64 fsz = 0;
                if (SUCCEEDED(IMFMediaType_GetUINT64(ot, &MF_MT_FRAME_SIZE, &fsz))) {
                    v->out_h = (uint32_t)(fsz & 0xFFFFFFFFu);
                    v->out_stride = (uint32_t)(fsz >> 32);
                }
                UINT32 st = 0;
                if (SUCCEEDED(IMFMediaType_GetUINT32(ot, &MF_MT_DEFAULT_STRIDE, &st)) && (int32_t)st > 0) {
                    v->out_stride = (uint32_t)(int32_t)st;
                }
                if (v->out_stride < v->dec_w) v->out_stride = v->dec_w;
                if (v->out_h < v->dec_h) v->out_h = v->dec_h;
                IMFMediaType_Release(ot);
                return 0;
            }
        }
        IMFMediaType_Release(ot);
    }
    return -1;
}

static int vp_init_h264_decoder(TdWinVideoPipeline *v, uint32_t w, uint32_t h) {
    if (v->dec && v->dec_w == w && v->dec_h == h) return 0;
    vp_destroy_dec(v);
    if (!v->mf_started) {
        HRESULT chr = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
        if (SUCCEEDED(chr)) v->com_inited = 1;
        if (FAILED(MFStartup(MF_VERSION, MFSTARTUP_LITE))) return -1;
        v->mf_started = 1;
    }

    HRESULT hr = CoCreateInstance(&TD_DEC_CLSID_MSH264_DEC, NULL, CLSCTX_INPROC_SERVER, &IID_IMFTransform, (void **)&v->dec);
    if (FAILED(hr) || !v->dec) return -2;

    IMFAttributes *attr = NULL;
    if (SUCCEEDED(IMFTransform_GetAttributes(v->dec, &attr)) && attr) {
        IMFAttributes_SetUINT32(attr, &TD_DEC_CODECAPI_AVLowLatencyMode, 1);
        IMFAttributes_Release(attr);
    }
    ICodecAPI *capi = NULL;
    if (SUCCEEDED(IMFTransform_QueryInterface(v->dec, &TD_DEC_IID_ICodecAPI, (void **)&capi)) && capi) {
        VARIANT vt;
        VariantInit(&vt);
        vt.vt = VT_BOOL;
        vt.boolVal = VARIANT_TRUE;
        ICodecAPI_SetValue(capi, &TD_DEC_CODECAPI_AVLowLatencyMode, &vt);
        ICodecAPI_Release(capi);
    }

    v->hw_dec_active = 0;
    if (v->dxgi_mgr) {
        if (SUCCEEDED(IMFTransform_ProcessMessage(v->dec, MFT_MESSAGE_SET_D3D_MANAGER, (ULONG_PTR)v->dxgi_mgr))) {
            v->hw_dec_active = 1;
        }
    }

    IMFMediaType *in_t = NULL;
    if (FAILED(MFCreateMediaType(&in_t))) { vp_destroy_dec(v); return -3; }
    IMFMediaType_SetGUID(in_t, &MF_MT_MAJOR_TYPE, &MFMediaType_Video);
    IMFMediaType_SetGUID(in_t, &MF_MT_SUBTYPE, &MFVideoFormat_H264);
    IMFMediaType_SetUINT64(in_t, &MF_MT_FRAME_SIZE, ((UINT64)w << 32) | (UINT64)h);
    IMFMediaType_SetUINT32(in_t, &MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    hr = IMFTransform_SetInputType(v->dec, 0, in_t, 0);
    IMFMediaType_Release(in_t);
    if (FAILED(hr)) { vp_destroy_dec(v); return -4; }

    v->dec_w = w; v->dec_h = h;
    v->out_stride = w; v->out_h = h;
    if (mf_configure_nv12_out(v) != 0) { vp_destroy_dec(v); return -5; }

    IMFTransform_ProcessMessage(v->dec, MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
    IMFTransform_ProcessMessage(v->dec, MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
    v->pts = 0;
    return 0;
}

TdWinVideoPipeline *td_win_video_create(HWND hwnd, uint32_t init_w, uint32_t init_h) {
    TdWinVideoPipeline *v = (TdWinVideoPipeline *)calloc(1, sizeof(TdWinVideoPipeline));
    if (!v) return NULL;
    if (hwnd) {
        vp_init_d3d(v, hwnd, init_w, init_h);
    }
    return v;
}

void td_win_video_destroy(TdWinVideoPipeline *v) {
    if (!v) return;
    vp_destroy_dec(v);
    vp_destroy_d3d(v);
    if (v->bgra) { free(v->bgra); v->bgra = NULL; }
    if (v->mf_started) {
        MFShutdown();
        v->mf_started = 0;
    }
    if (v->com_inited) {
        CoUninitialize();
        v->com_inited = 0;
    }
    free(v);
}

void td_win_video_resize(TdWinVideoPipeline *v, uint32_t w, uint32_t h) {
    if (!v || !v->gpu_ready || !v->sc || w < 16 || h < 16) return;
    if (v->sc_w == w && v->sc_h == h) return;
    vp_release_outview(v);
    UINT rflags = v->allow_tearing ? DXGI_SWAP_CHAIN_FLAG_ALLOW_TEARING : 0u;
    if (SUCCEEDED(IDXGISwapChain_ResizeBuffers(v->sc, 0, w, h, DXGI_FORMAT_UNKNOWN, rflags))) {
        v->sc_w = w; v->sc_h = h;
        if (v->vpenum) vp_create_outview(v);
    }
}

void td_win_video_get_rect(TdWinVideoPipeline *v, RECT *out_rc) {
    if (!out_rc) return;
    if (!v) { memset(out_rc, 0, sizeof(*out_rc)); return; }
    *out_rc = v->video_rc;
}

int32_t td_win_video_decode_h264(
    TdWinVideoPipeline *v,
    HWND hwnd,
    uint32_t w,
    uint32_t h,
    int32_t is_key,
    const uint8_t *annexb,
    size_t len
) {
    if (!v || !hwnd || !annexb || len < 4 || w == 0 || h == 0) return 0;
    if (vp_init_h264_decoder(v, w, h) != 0) return 0;

    if (!v->in_samp || !v->in_buf || v->in_buf_cap < len) {
        if (v->in_buf)  { IMFMediaBuffer_Release(v->in_buf); v->in_buf = NULL; }
        if (v->in_samp) { IMFSample_Release(v->in_samp); v->in_samp = NULL; }
        size_t alloc_cap = len < 262144u ? 262144u : (len + 65536u);
        if (SUCCEEDED(MFCreateSample(&v->in_samp)) && SUCCEEDED(MFCreateMemoryBuffer((DWORD)alloc_cap, &v->in_buf))) {
            IMFSample_AddBuffer(v->in_samp, v->in_buf);
            v->in_buf_cap = alloc_cap;
        } else {
            if (v->in_buf)  { IMFMediaBuffer_Release(v->in_buf); v->in_buf = NULL; }
            if (v->in_samp) { IMFSample_Release(v->in_samp); v->in_samp = NULL; }
            v->in_buf_cap = 0;
            return 0;
        }
    }

    BYTE *ptr = NULL;
    if (SUCCEEDED(IMFMediaBuffer_Lock(v->in_buf, &ptr, NULL, NULL))) {
        memcpy(ptr, annexb, len);
        IMFMediaBuffer_Unlock(v->in_buf);
        IMFMediaBuffer_SetCurrentLength(v->in_buf, (DWORD)len);
        IMFSample_SetSampleTime(v->in_samp, v->pts);
        IMFSample_SetSampleDuration(v->in_samp, 166667);
        IMFSample_SetUINT32(v->in_samp, &TD_DEC_MFSampleExtension_CleanPoint, is_key ? 1u : 0u);
        v->pts += 166667;
        IMFTransform_ProcessInput(v->dec, 0, v->in_samp, 0);
    }

    int presented = 0;
    for (int iter = 0; iter < 4; iter++) {
        MFT_OUTPUT_STREAM_INFO osi;
        memset(&osi, 0, sizeof(osi));
        IMFTransform_GetOutputStreamInfo(v->dec, 0, &osi);
        int mft_allocs = (osi.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES)) != 0;

        MFT_OUTPUT_DATA_BUFFER odb;
        memset(&odb, 0, sizeof(odb));
        IMFSample *out_s = NULL;
        IMFMediaBuffer *out_b = NULL;
        if (!mft_allocs) {
            DWORD need = osi.cbSize ? osi.cbSize : (w * h * 3u / 2u + 65536u);
            if (FAILED(MFCreateSample(&out_s)) || FAILED(MFCreateMemoryBuffer(need, &out_b))) {
                if (out_b) IMFMediaBuffer_Release(out_b);
                if (out_s) IMFSample_Release(out_s);
                break;
            }
            IMFSample_AddBuffer(out_s, out_b);
            odb.pSample = out_s;
        }
        DWORD status = 0;
        HRESULT hr = IMFTransform_ProcessOutput(v->dec, 0, 1, &odb, &status);
        if (hr == MF_E_TRANSFORM_STREAM_CHANGE) {
            if (out_b) IMFMediaBuffer_Release(out_b);
            if (out_s) IMFSample_Release(out_s);
            if (odb.pEvents) IMFCollection_Release(odb.pEvents);
            mf_configure_nv12_out(v);
            continue;
        }
        if (hr == MF_E_TRANSFORM_NEED_MORE_INPUT || FAILED(hr)) {
            if (out_b) IMFMediaBuffer_Release(out_b);
            if (out_s) IMFSample_Release(out_s);
            if (odb.pEvents) IMFCollection_Release(odb.pEvents);
            break;
        }

        IMFSample *got_s = odb.pSample;
        IMFMediaBuffer *got_b = NULL;
        if (got_s && SUCCEEDED(IMFSample_GetBufferByIndex(got_s, 0, &got_b)) && got_b) {
            RECT cr;
            GetClientRect(hwnd, &cr);
            int cw = cr.right, ch = cr.bottom;
            IMFDXGIBuffer *dxgi_b = NULL;
            if (cw > 16 && ch > 16 && v->gpu_ready &&
                SUCCEEDED(IMFMediaBuffer_QueryInterface(got_b, &TD_DEC_IID_IMFDXGIBuffer, (void **)&dxgi_b)) && dxgi_b) {
                ID3D11Texture2D *dec_tex = NULL;
                UINT sub_idx = 0;
                if (SUCCEEDED(IMFDXGIBuffer_GetResource(dxgi_b, &IID_ID3D11Texture2D, (void **)&dec_tex)) && dec_tex) {
                    IMFDXGIBuffer_GetSubresourceIndex(dxgi_b, &sub_idx);
                    D3D11_TEXTURE2D_DESC td;
                    ID3D11Texture2D_GetDesc(dec_tex, &td);
                    v->video_rc = compute_fit_rect(cw, ch, (int)w, (int)h);
                    td_win_video_resize(v, (uint32_t)cw, (uint32_t)ch);
                    if (vp_ensure_nv12_pipeline(v, td.Width, td.Height) == 0) {
                        ID3D11VideoProcessorInputView *zv = NULL;
                        int cached = 0;
                        for (int ci = 0; ci < v->zv_count; ci++) {
                            if (v->zv_tex[ci] == dec_tex && v->zv_sub[ci] == sub_idx) {
                                zv = v->zv_view[ci];
                                cached = 1;
                                break;
                            }
                        }
                        if (!zv) {
                            D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC ivd;
                            memset(&ivd, 0, sizeof(ivd));
                            ivd.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
                            ivd.Texture2D.ArraySlice = sub_idx;
                            if (SUCCEEDED(ID3D11VideoDevice_CreateVideoProcessorInputView(
                                    v->vdev, (ID3D11Resource *)dec_tex, v->vpenum, &ivd, &zv)) && zv) {
                                if (v->zv_count < 16) {
                                    v->zv_tex[v->zv_count] = dec_tex;
                                    v->zv_sub[v->zv_count] = sub_idx;
                                    v->zv_view[v->zv_count] = zv;
                                    v->zv_count++;
                                    cached = 1;
                                }
                            }
                        }
                        if (zv) {
                            RECT src_r = {0, 0, (LONG)w, (LONG)h};
                            RECT out_r = {0, 0, cw, ch};
                            ID3D11VideoContext_VideoProcessorSetStreamSourceRect(v->vctx, v->vp, 0, TRUE, &src_r);
                            ID3D11VideoContext_VideoProcessorSetStreamDestRect(v->vctx, v->vp, 0, TRUE, &v->video_rc);
                            ID3D11VideoContext_VideoProcessorSetOutputTargetRect(v->vctx, v->vp, TRUE, &out_r);
                            D3D11_VIDEO_PROCESSOR_STREAM strm;
                            memset(&strm, 0, sizeof(strm));
                            strm.Enable = TRUE;
                            strm.pInputSurface = zv;
                            ID3D11VideoContext_VideoProcessorBlt(v->vctx, v->vp, v->out_view, 0, 1, &strm);
                            IDXGISwapChain_Present(v->sc, 0, v->allow_tearing ? DXGI_PRESENT_ALLOW_TEARING : 0u);
                            if (!cached) ID3D11VideoProcessorInputView_Release(zv);
                            presented = 1;
                        }
                    }
                    ID3D11Texture2D_Release(dec_tex);
                }
                IMFDXGIBuffer_Release(dxgi_b);
            }
            if (!presented) {
                IMFMediaBuffer_Release(got_b);
                got_b = NULL;
                if (SUCCEEDED(IMFSample_ConvertToContiguousBuffer(got_s, &got_b)) && got_b) {
                    BYTE *nv12 = NULL;
                    DWORD cur_len = 0;
                    if (SUCCEEDED(IMFMediaBuffer_Lock(got_b, &nv12, NULL, &cur_len)) && nv12) {
                        uint32_t stride = v->out_stride >= w ? v->out_stride : w;
                        uint32_t ah = v->out_h >= h ? v->out_h : h;
                        if ((size_t)stride * ah * 3u / 2u > cur_len && (size_t)w * h * 3u / 2u <= cur_len) {
                            stride = w; ah = h;
                        }
                        if (cw > 16 && ch > 16 && (size_t)stride * ah * 3u / 2u <= cur_len) {
                            v->video_rc = compute_fit_rect(cw, ch, (int)w, (int)h);
                            if (v->gpu_ready) {
                                td_win_video_resize(v, (uint32_t)cw, (uint32_t)ch);
                                if (vp_ensure_nv12_pipeline(v, w, h) == 0) {
                                    if (stride == w && ah == h) {
                                        ID3D11DeviceContext_UpdateSubresource(v->ctx, (ID3D11Resource *)v->nv12_tex, 0, NULL, nv12, stride, 0);
                                    } else {
                                        size_t pack_sz = (size_t)w * h * 3u / 2u;
                                        if (v->bgra_cap < pack_sz) {
                                            uint8_t *nb = (uint8_t *)realloc(v->bgra, pack_sz);
                                            if (nb) { v->bgra = nb; v->bgra_cap = pack_sz; }
                                        }
                                        if (v->bgra_cap >= pack_sz) {
                                            for (uint32_t y = 0; y < h; y++) memcpy(v->bgra + (size_t)y * w, nv12 + (size_t)y * stride, w);
                                            const uint8_t *uvs = nv12 + (size_t)stride * ah;
                                            uint8_t *uvd = v->bgra + (size_t)w * h;
                                            for (uint32_t y = 0; y < h / 2; y++) memcpy(uvd + (size_t)y * w, uvs + (size_t)y * stride, w);
                                            ID3D11DeviceContext_UpdateSubresource(v->ctx, (ID3D11Resource *)v->nv12_tex, 0, NULL, v->bgra, w, 0);
                                        }
                                    }
                                    RECT src_r = {0, 0, (LONG)w, (LONG)h};
                                    RECT out_r = {0, 0, cw, ch};
                                    ID3D11VideoContext_VideoProcessorSetStreamSourceRect(v->vctx, v->vp, 0, TRUE, &src_r);
                                    ID3D11VideoContext_VideoProcessorSetStreamDestRect(v->vctx, v->vp, 0, TRUE, &v->video_rc);
                                    ID3D11VideoContext_VideoProcessorSetOutputTargetRect(v->vctx, v->vp, TRUE, &out_r);
                                    D3D11_VIDEO_PROCESSOR_STREAM strm;
                                    memset(&strm, 0, sizeof(strm));
                                    strm.Enable = TRUE;
                                    strm.pInputSurface = v->in_view;
                                    ID3D11VideoContext_VideoProcessorBlt(v->vctx, v->vp, v->out_view, 0, 1, &strm);
                                    IDXGISwapChain_Present(v->sc, 0, v->allow_tearing ? DXGI_PRESENT_ALLOW_TEARING : 0u);
                                    presented = 1;
                                }
                            }
                            if (!presented) {
                                size_t need_bgra = (size_t)w * h * 4u;
                                if (v->bgra_cap < need_bgra) {
                                    uint8_t *nb = (uint8_t *)realloc(v->bgra, need_bgra);
                                    if (nb) { v->bgra = nb; v->bgra_cap = need_bgra; }
                                }
                                if (v->bgra_cap >= need_bgra) {
                                    nv12_to_bgra(nv12, stride, ah, w, h, v->bgra);
                                    v->bgra_w = w; v->bgra_h = h; v->has_bgra = 1;
                                    InvalidateRect(hwnd, NULL, FALSE);
                                    presented = 1;
                                }
                            }
                        }
                        IMFMediaBuffer_Unlock(got_b);
                    }
                }
            }
            if (got_b) IMFMediaBuffer_Release(got_b);
        }
        if (got_s) IMFSample_Release(got_s);
        if (out_b) IMFMediaBuffer_Release(out_b);
        if (odb.pEvents) IMFCollection_Release(odb.pEvents);
    }

    return presented ? 1 : 0;
}

int32_t td_win_video_present_bgra(
    TdWinVideoPipeline *v,
    HWND hwnd,
    const uint8_t *bgra,
    uint32_t w,
    uint32_t h
) {
    if (!v || !hwnd || !bgra || w == 0 || h == 0) return 0;
    RECT cr;
    GetClientRect(hwnd, &cr);
    int cw = cr.right, ch = cr.bottom;
    if (cw <= 16 || ch <= 16) return 1;
    v->video_rc = compute_fit_rect(cw, ch, (int)w, (int)h);

    if (v->gpu_ready) {
        td_win_video_resize(v, (uint32_t)cw, (uint32_t)ch);
        if (vp_ensure_nv12_pipeline(v, w, h) == 0) {
            if (!v->bgra_tex || !v->bgra_view || v->bgra_tex_w != w || v->bgra_tex_h != h) {
                if (v->bgra_view) { ID3D11VideoProcessorInputView_Release(v->bgra_view); v->bgra_view = NULL; }
                if (v->bgra_tex)  { ID3D11Texture2D_Release(v->bgra_tex); v->bgra_tex = NULL; }
                D3D11_TEXTURE2D_DESC td;
                memset(&td, 0, sizeof(td));
                td.Width = w; td.Height = h; td.MipLevels = 1; td.ArraySize = 1;
                td.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
                td.SampleDesc.Count = 1;
                td.Usage = D3D11_USAGE_DEFAULT;
                if (SUCCEEDED(ID3D11Device_CreateTexture2D(v->dev, &td, NULL, &v->bgra_tex)) && v->bgra_tex) {
                    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC ivd;
                    memset(&ivd, 0, sizeof(ivd));
                    ivd.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
                    if (SUCCEEDED(ID3D11VideoDevice_CreateVideoProcessorInputView(
                            v->vdev, (ID3D11Resource *)v->bgra_tex, v->vpenum, &ivd, &v->bgra_view))) {
                        v->bgra_tex_w = w; v->bgra_tex_h = h;
                    }
                }
            }
            if (v->bgra_tex && v->bgra_view && v->out_view) {
                ID3D11DeviceContext_UpdateSubresource(v->ctx, (ID3D11Resource *)v->bgra_tex, 0, NULL, bgra, w * 4u, 0);
                RECT src_r = {0, 0, (LONG)w, (LONG)h};
                RECT out_r = {0, 0, cw, ch};
                ID3D11VideoContext_VideoProcessorSetStreamSourceRect(v->vctx, v->vp, 0, TRUE, &src_r);
                ID3D11VideoContext_VideoProcessorSetStreamDestRect(v->vctx, v->vp, 0, TRUE, &v->video_rc);
                ID3D11VideoContext_VideoProcessorSetOutputTargetRect(v->vctx, v->vp, TRUE, &out_r);
                D3D11_VIDEO_PROCESSOR_STREAM strm;
                memset(&strm, 0, sizeof(strm));
                strm.Enable = TRUE;
                strm.pInputSurface = v->bgra_view;
                ID3D11VideoContext_VideoProcessorBlt(v->vctx, v->vp, v->out_view, 0, 1, &strm);
                IDXGISwapChain_Present(v->sc, 0, v->allow_tearing ? DXGI_PRESENT_ALLOW_TEARING : 0u);
                return 1;
            }
        }
    }

    // Software GDI fallback when D3D11 VideoProcessor is unavailable.
    size_t need = (size_t)w * (size_t)h * 4u;
    if (v->bgra_cap < need) {
        uint8_t *nb = (uint8_t *)realloc(v->bgra, need);
        if (!nb) return 0;
        v->bgra = nb;
        v->bgra_cap = need;
    }
    memcpy(v->bgra, bgra, need);
    v->bgra_w = w; v->bgra_h = h; v->has_bgra = 1;
    InvalidateRect(hwnd, NULL, FALSE);
    return 1;
}

void td_win_video_paint_fallback(TdWinVideoPipeline *v, HWND hwnd, HDC hdc) {
    RECT cr;
    GetClientRect(hwnd, &cr);
    HBRUSH blk = CreateSolidBrush(RGB(14, 15, 18));
    FillRect(hdc, &cr, blk);
    DeleteObject(blk);
    if (!v || !v->has_bgra || !v->bgra || v->bgra_w == 0 || v->bgra_h == 0) return;

    v->video_rc = compute_fit_rect(cr.right, cr.bottom, (int)v->bgra_w, (int)v->bgra_h);
    BITMAPINFO bmi;
    memset(&bmi, 0, sizeof(bmi));
    bmi.bmiHeader.biSize        = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth       = (LONG)v->bgra_w;
    bmi.bmiHeader.biHeight      = -(LONG)v->bgra_h;
    bmi.bmiHeader.biPlanes      = 1;
    bmi.bmiHeader.biBitCount    = 32;
    bmi.bmiHeader.biCompression = BI_RGB;
    SetStretchBltMode(hdc, HALFTONE);
    StretchDIBits(
        hdc,
        v->video_rc.left, v->video_rc.top,
        v->video_rc.right - v->video_rc.left,
        v->video_rc.bottom - v->video_rc.top,
        0, 0, (int)v->bgra_w, (int)v->bgra_h,
        v->bgra, &bmi, DIB_RGB_COLORS, SRCCOPY
    );
}

#endif // _WIN32
