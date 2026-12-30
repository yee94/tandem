// Selected Windows Media Foundation Hardware/Software H.264 encoder for Tandem.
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
#include <wchar.h>
#if defined(__x86_64__) || defined(_M_X64) || defined(__SSE2__)
#include <emmintrin.h>
#define TD_HAVE_SSE2 1
#endif

static const GUID TD_ENC_IID_ID3D11VideoDevice = {
    0x10ec4d5b, 0x975a, 0x4689, {0xb9, 0xe4, 0xd0, 0xaa, 0xc3, 0x0f, 0xe3, 0x33}
};
static const GUID TD_ENC_IID_ID3D11VideoContext = {
    0x61f21c45, 0x3c0e, 0x4a74, {0x9c, 0xea, 0x67, 0x10, 0x0d, 0x9a, 0xd5, 0xe4}
};
static const GUID TD_ENC_IID_ICodecAPI = {
    0x901db4c7, 0x31ce, 0x41a2, {0x85, 0xdc, 0x8f, 0xa0, 0xbf, 0x41, 0xb8, 0xda}
};
static const GUID TD_ENC_CODECAPI_AVLowLatencyMode = {
    0x9c27891a, 0xed7a, 0x40e1, {0x88, 0xe8, 0xb2, 0x27, 0x27, 0xa0, 0x24, 0xee}
};
static const GUID TD_ENC_CODECAPI_AVEncCommonQualityVsSpeed = {
    0x98332df8, 0x03cd, 0x476b, {0x89, 0xfa, 0x3f, 0x9e, 0x44, 0x2d, 0xec, 0x9f}
};
static const GUID TD_ENC_CODECAPI_AVEncVideoMaxNumRefFrame = {
    0x964829ed, 0x94f9, 0x43b4, {0xb7, 0x4d, 0xef, 0x40, 0x94, 0x4b, 0x69, 0xa0}
};
static const GUID TD_ENC_CODECAPI_AVEncMPVDefaultBPictureCount = {
    0x8d390aac, 0xdc5c, 0x4200, {0xb5, 0x7f, 0x81, 0x4d, 0x04, 0xba, 0xba, 0xb2}
};
static const GUID TD_ENC_CODECAPI_AVEncCommonRateControlMode = {
    0x1c0608e9, 0x370c, 0x4710, {0x8a, 0x58, 0xcb, 0x61, 0x81, 0xc4, 0x24, 0x23}
};
static const GUID TD_ENC_CODECAPI_AVEncCommonMeanBitRate = {
    0xf7222374, 0x2144, 0x4815, {0xb5, 0x50, 0xa3, 0x7f, 0x8e, 0x12, 0xee, 0x52}
};
static const GUID TD_ENC_CODECAPI_AVEncCommonMaxBitRate = {
    0x9651eae4, 0x39b9, 0x4ebf, {0x85, 0xef, 0xd7, 0xf4, 0x44, 0xec, 0x74, 0x65}
};
static const GUID TD_ENC_CODECAPI_AVEncCommonBufferSize = {
    0x0db96574, 0xb6a4, 0x4c8b, {0x81, 0x06, 0x37, 0x73, 0xde, 0x03, 0x10, 0xcd}
};
static const GUID TD_ENC_CODECAPI_AVEncMPVGOPSize = {
    0x95f31b26, 0x95a4, 0x41aa, {0x93, 0x03, 0x24, 0x6a, 0x7f, 0xc6, 0xee, 0xf1}
};
static const GUID TD_ENC_CODECAPI_AVEncVideoForceKeyFrame = {
    0x398c1b98, 0x8353, 0x475a, {0x9e, 0xf2, 0x8f, 0x26, 0x5d, 0x26, 0x03, 0x45}
};

static int                     g_mf_started    = 0;
static int                     g_com_inited    = 0;
static IMFTransform           *g_mft           = NULL;
static ICodecAPI              *g_capi          = NULL;
static IMFMediaEventGenerator *g_evg           = NULL;
static UINT32                  g_is_async      = 0;
static int                     g_provides_samp = 0;
static DWORD                   g_out_buf_min   = 524288;
static uint32_t                g_enc_w         = 0;
static uint32_t                g_enc_h         = 0;
static uint32_t                g_enc_fps       = 60;
static uint32_t                g_enc_bitrate   = 8000000;
static uint64_t                g_frame_idx     = 0;

// Cached Annex-B SPS + PPS NAL units normalized to 4-byte start codes (00 00 00 01).
static uint8_t                 g_sps_pps[512];
static size_t                  g_sps_pps_len   = 0;
static int g_input_ready = 0;

// Zero-Copy VRAM GPU Pipeline (DXGI -> ID3D11VideoProcessor BGRA->NV12 -> NVENC/QSV/AMF).
static int                              g_gpu_enc_active = 0;
static IMFDXGIDeviceManager            *g_gpu_mgr        = NULL;
static ID3D11Device                    *g_gpu_dev        = NULL;
static uint64_t                         g_gpu_dev_gen    = 0;
static ID3D11VideoDevice               *g_gpu_vdev       = NULL;
static ID3D11VideoContext              *g_gpu_vctx       = NULL;
static ID3D11VideoProcessorEnumerator  *g_gpu_vpenum     = NULL;
static ID3D11VideoProcessor            *g_gpu_vp         = NULL;
static ID3D11Texture2D                 *g_gpu_in_tex     = NULL;
static ID3D11VideoProcessorInputView   *g_gpu_in_view    = NULL;
static ID3D11Texture2D                 *g_gpu_cur_tex    = NULL;
static ID3D11VideoProcessorInputView   *g_gpu_cur_view   = NULL;
static ID3D11Texture2D                 *g_gpu_out_tex[4]  = { NULL, NULL, NULL, NULL };
static ID3D11VideoProcessorOutputView  *g_gpu_out_view[4] = { NULL, NULL, NULL, NULL };
static uint32_t                         g_gpu_vp_sw      = 0;
static uint32_t                         g_gpu_vp_sh      = 0;
static uint32_t                         g_gpu_slot       = 0;

// 4-slot COM-refcount-safe IMFMediaBuffer ring pool for CPU readback path.
static IMFMediaBuffer *g_mb_pool[4] = { NULL, NULL, NULL, NULL };
static size_t          g_mb_pool_sz = 0;

static void strip_pool_shutdown(void);

static void mb_pool_clear(void) {
    for (int i = 0; i < 4; i++) {
        if (g_mb_pool[i]) {
            IMFMediaBuffer_Release(g_mb_pool[i]);
            g_mb_pool[i] = NULL;
        }
    }
    g_mb_pool_sz = 0;
}

static IMFMediaBuffer *mb_pool_acquire(size_t buf_sz) {
    if (g_mb_pool_sz != buf_sz) {
        mb_pool_clear();
        g_mb_pool_sz = buf_sz;
    }
    for (int i = 0; i < 4; i++) {
        IMFMediaBuffer *b = g_mb_pool[i];
        if (!b) {
            if (FAILED(MFCreateMemoryBuffer((DWORD)buf_sz, &b)) || !b) return NULL;
            g_mb_pool[i] = b;
            IMFMediaBuffer_AddRef(b);
            return b;
        }
        IMFMediaBuffer_AddRef(b);
        ULONG refs = IMFMediaBuffer_Release(b);
        if (refs == 1u) {
            IMFMediaBuffer_AddRef(b);
            return b;
        }
    }
    IMFMediaBuffer *fresh = NULL;
    if (FAILED(MFCreateMemoryBuffer((DWORD)buf_sz, &fresh)) || !fresh) return NULL;
    return fresh;
}

static void gpu_enc_shutdown(void) {
    for (int i = 0; i < 4; i++) {
        if (g_gpu_out_view[i]) { ID3D11VideoProcessorOutputView_Release(g_gpu_out_view[i]); g_gpu_out_view[i] = NULL; }
        if (g_gpu_out_tex[i])  { ID3D11Texture2D_Release(g_gpu_out_tex[i]); g_gpu_out_tex[i] = NULL; }
    }
    if (g_gpu_cur_view) { ID3D11VideoProcessorInputView_Release(g_gpu_cur_view); g_gpu_cur_view = NULL; }
    if (g_gpu_cur_tex)  { ID3D11Texture2D_Release(g_gpu_cur_tex); g_gpu_cur_tex = NULL; }
    if (g_gpu_in_view)  { ID3D11VideoProcessorInputView_Release(g_gpu_in_view); g_gpu_in_view = NULL; }
    g_gpu_in_tex = NULL;
    if (g_gpu_vp)     { ID3D11VideoProcessor_Release(g_gpu_vp); g_gpu_vp = NULL; }
    if (g_gpu_vpenum) { ID3D11VideoProcessorEnumerator_Release(g_gpu_vpenum); g_gpu_vpenum = NULL; }
    if (g_gpu_vctx)   { ID3D11VideoContext_Release(g_gpu_vctx); g_gpu_vctx = NULL; }
    if (g_gpu_vdev)   { ID3D11VideoDevice_Release(g_gpu_vdev); g_gpu_vdev = NULL; }
    if (g_gpu_mgr)    { IMFDXGIDeviceManager_Release(g_gpu_mgr); g_gpu_mgr = NULL; }
    if (g_gpu_dev)    { ID3D11Device_Release(g_gpu_dev); g_gpu_dev = NULL; }
    g_gpu_dev_gen = 0;
    g_gpu_vp_sw = 0;
    g_gpu_vp_sh = 0;
    g_gpu_slot = 0;
    g_gpu_enc_active = 0;
}

static void release_mft_only(void) {
    if (g_mft) {
        IMFTransform_ProcessMessage(g_mft, MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
        IMFTransform_ProcessMessage(g_mft, MFT_MESSAGE_COMMAND_FLUSH, 0);
    }
    if (g_evg)  { IMFMediaEventGenerator_Release(g_evg); g_evg = NULL; }
    if (g_capi) { ICodecAPI_Release(g_capi); g_capi = NULL; }
    if (g_mft)  { IMFTransform_Release(g_mft); g_mft = NULL; }
    gpu_enc_shutdown();
    mb_pool_clear();
    g_is_async = 0;
    g_provides_samp = 0;
    g_enc_w = 0;
    g_enc_h = 0;
    g_frame_idx = 0;
    g_input_ready = 0;
    g_sps_pps_len = 0;
}

void td_win_h264_enc_close(void) {
    release_mft_only();
    strip_pool_shutdown();
    if (g_mf_started) {
        MFShutdown();
        g_mf_started = 0;
    }
    if (g_com_inited) {
        CoUninitialize();
        g_com_inited = 0;
    }
}

static inline uint8_t rgb_to_y(int r, int g, int b) {
    return (uint8_t)(((66 * r + 129 * g + 25 * b + 128) >> 8) + 16);
}
static inline uint8_t rgb_to_u(int r, int g, int b) {
    return (uint8_t)(((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128);
}
static inline uint8_t rgb_to_v(int r, int g, int b) {
    return (uint8_t)(((112 * r - 94 * g - 18 * b + 128) >> 8) + 128);
}

static int try_activate_mft(IMFActivate *act, int is_hw_cand, uint32_t w, uint32_t h, uint32_t fps, uint32_t bitrate) {
    IMFTransform *mft = NULL;
    HRESULT hr = IMFActivate_ActivateObject(act, &IID_IMFTransform, (void **)&mft);
    if (FAILED(hr) || !mft) return 0;

    IMFAttributes *attrs = NULL;
    UINT32 is_async = 0;
    if (SUCCEEDED(IMFTransform_GetAttributes(mft, &attrs)) && attrs) {
        IMFAttributes_GetUINT32(attrs, &MF_TRANSFORM_ASYNC, &is_async);
        if (is_async) IMFAttributes_SetUINT32(attrs, &MF_TRANSFORM_ASYNC_UNLOCK, 1);
        IMFAttributes_SetUINT32(attrs, &TD_ENC_CODECAPI_AVLowLatencyMode, 1);
        IMFAttributes_Release(attrs);
    }

    IMFDXGIDeviceManager *gpu_mgr = NULL;
    UINT gpu_token = 0;
    ID3D11Device *gpu_dev = NULL;
    int gpu_attached = 0;
    if (is_hw_cand) {
        gpu_dev = td_win_dxgi_get_device();
        if (gpu_dev && SUCCEEDED(MFCreateDXGIDeviceManager(&gpu_token, &gpu_mgr)) && gpu_mgr) {
            if (SUCCEEDED(IMFDXGIDeviceManager_ResetDevice(gpu_mgr, (IUnknown *)gpu_dev, gpu_token)) &&
                SUCCEEDED(IMFTransform_ProcessMessage(mft, MFT_MESSAGE_SET_D3D_MANAGER, (ULONG_PTR)gpu_mgr))) {
                gpu_attached = 1;
            } else {
                IMFDXGIDeviceManager_Release(gpu_mgr);
                gpu_mgr = NULL;
                gpu_dev = NULL;
            }
        }
    }

    ICodecAPI *capi = NULL;
    if (SUCCEEDED(IMFTransform_QueryInterface(mft, &TD_ENC_IID_ICodecAPI, (void **)&capi)) && capi) {
        VARIANT v;
        v.vt = VT_BOOL; v.boolVal = VARIANT_TRUE;
        ICodecAPI_SetValue(capi, &TD_ENC_CODECAPI_AVLowLatencyMode, &v);
        v.vt = VT_UI4; v.ulVal = 0;
        ICodecAPI_SetValue(capi, &TD_ENC_CODECAPI_AVEncCommonQualityVsSpeed, &v);
        v.vt = VT_UI4; v.ulVal = 1;
        ICodecAPI_SetValue(capi, &TD_ENC_CODECAPI_AVEncVideoMaxNumRefFrame, &v);
        v.vt = VT_UI4; v.ulVal = 0;
        ICodecAPI_SetValue(capi, &TD_ENC_CODECAPI_AVEncMPVDefaultBPictureCount, &v);
        v.vt = VT_UI4; v.ulVal = eAVEncCommonRateControlMode_LowDelayVBR;
        ICodecAPI_SetValue(capi, &TD_ENC_CODECAPI_AVEncCommonRateControlMode, &v);
        v.vt = VT_UI4; v.ulVal = (ULONG)bitrate;
        ICodecAPI_SetValue(capi, &TD_ENC_CODECAPI_AVEncCommonMeanBitRate, &v);
        v.vt = VT_UI4; v.ulVal = (ULONG)(bitrate + (bitrate >> 2));
        ICodecAPI_SetValue(capi, &TD_ENC_CODECAPI_AVEncCommonMaxBitRate, &v);
        v.vt = VT_UI4; v.ulVal = (ULONG)(bitrate >> 2);
        ICodecAPI_SetValue(capi, &TD_ENC_CODECAPI_AVEncCommonBufferSize, &v);
        v.vt = VT_UI4; v.ulVal = (ULONG)(fps * 2u);
        ICodecAPI_SetValue(capi, &TD_ENC_CODECAPI_AVEncMPVGOPSize, &v);
    }

    IMFMediaType *outType = NULL;
    if (FAILED(MFCreateMediaType(&outType)) || !outType) {
        if (gpu_mgr) IMFDXGIDeviceManager_Release(gpu_mgr);
        if (capi) ICodecAPI_Release(capi);
        IMFTransform_Release(mft);
        return 0;
    }
    IMFMediaType_SetGUID(outType, &MF_MT_MAJOR_TYPE, &MFMediaType_Video);
    IMFMediaType_SetGUID(outType, &MF_MT_SUBTYPE, &MFVideoFormat_H264);
    IMFMediaType_SetUINT32(outType, &MF_MT_AVG_BITRATE, bitrate);
    IMFMediaType_SetUINT32(outType, &MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    IMFMediaType_SetUINT64(outType, &MF_MT_FRAME_SIZE, ((UINT64)w << 32) | (UINT64)h);
    IMFMediaType_SetUINT64(outType, &MF_MT_FRAME_RATE, ((UINT64)fps << 32) | 1ULL);
    IMFMediaType_SetUINT32(outType, &MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Main);
    hr = IMFTransform_SetOutputType(mft, 0, outType, 0);
    if (FAILED(hr)) {
        IMFMediaType_SetUINT32(outType, &MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Base);
        hr = IMFTransform_SetOutputType(mft, 0, outType, 0);
    }
    IMFMediaType_Release(outType);
    if (FAILED(hr)) {
        if (gpu_mgr) IMFDXGIDeviceManager_Release(gpu_mgr);
        if (capi) ICodecAPI_Release(capi);
        IMFTransform_Release(mft);
        return 0;
    }

    IMFMediaType *inType = NULL;
    if (FAILED(MFCreateMediaType(&inType)) || !inType) {
        if (gpu_mgr) IMFDXGIDeviceManager_Release(gpu_mgr);
        if (capi) ICodecAPI_Release(capi);
        IMFTransform_Release(mft);
        return 0;
    }
    IMFMediaType_SetGUID(inType, &MF_MT_MAJOR_TYPE, &MFMediaType_Video);
    IMFMediaType_SetGUID(inType, &MF_MT_SUBTYPE, &MFVideoFormat_NV12);
    IMFMediaType_SetUINT32(inType, &MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    IMFMediaType_SetUINT64(inType, &MF_MT_FRAME_SIZE, ((UINT64)w << 32) | (UINT64)h);
    IMFMediaType_SetUINT64(inType, &MF_MT_FRAME_RATE, ((UINT64)fps << 32) | 1ULL);
    hr = IMFTransform_SetInputType(mft, 0, inType, 0);
    IMFMediaType_Release(inType);
    if (FAILED(hr)) {
        if (gpu_mgr) IMFDXGIDeviceManager_Release(gpu_mgr);
        if (capi) ICodecAPI_Release(capi);
        IMFTransform_Release(mft);
        return 0;
    }

    IMFMediaEventGenerator *evg = NULL;
    if (is_async) {
        hr = IMFTransform_QueryInterface(mft, &IID_IMFMediaEventGenerator, (void **)&evg);
        if (FAILED(hr) || !evg) {
            if (gpu_mgr) IMFDXGIDeviceManager_Release(gpu_mgr);
            if (capi) ICodecAPI_Release(capi);
            IMFTransform_Release(mft);
            return 0;
        }
    }

    MFT_OUTPUT_STREAM_INFO osi;
    memset(&osi, 0, sizeof(osi));
    IMFTransform_GetOutputStreamInfo(mft, 0, &osi);

    hr = IMFTransform_ProcessMessage(mft, MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
    if (FAILED(hr)) {
        if (gpu_mgr) IMFDXGIDeviceManager_Release(gpu_mgr);
        if (evg) IMFMediaEventGenerator_Release(evg);
        if (capi) ICodecAPI_Release(capi);
        IMFTransform_Release(mft);
        return 0;
    }
    IMFTransform_ProcessMessage(mft, MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);

    g_mft = mft;
    g_capi = capi;
    g_evg = evg;
    g_is_async = is_async;
    g_provides_samp = (osi.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES)) != 0;
    g_out_buf_min = osi.cbSize > 524288u ? osi.cbSize : 524288u;
    g_enc_w = w;
    g_enc_h = h;
    g_enc_fps = fps;
    g_enc_bitrate = bitrate;
    g_frame_idx = 0;
    g_sps_pps_len = 0;
    if (gpu_attached && gpu_mgr && gpu_dev) {
        g_gpu_mgr = gpu_mgr;
        ID3D11Device_AddRef(gpu_dev);
        g_gpu_dev = gpu_dev;
        g_gpu_dev_gen = g_td_d3d_dev_gen;
        g_gpu_enc_active = 1;
    }
    return 1;
}

static int encoder_priority(IMFActivate *act) {
    WCHAR name[256];
    memset(name, 0, sizeof(name));
    UINT32 nlen = 0;
    IMFActivate_GetString(act, &MFT_FRIENDLY_NAME_Attribute, name, 256, &nlen);
    if (wcsstr(name, L"NVIDIA")) return 100;
    if (wcsstr(name, L"Intel") || wcsstr(name, L"QuickSync")) return 85;
    if (wcsstr(name, L"AMD")) return 75;
    if (wcsstr(name, L"DX12")) return 60;
    return 20;
}

int32_t td_win_h264_enc_init(uint32_t w, uint32_t h, uint32_t fps, uint32_t bitrate_bps) {
    w &= ~1u;
    h &= ~1u;
    if (w < 64u || h < 64u || w > 4096u || h > 4096u) return -1;
    if (fps < 5u) fps = 30u;
    if (fps > 120u) fps = 120u;
    if (bitrate_bps < 400000u) bitrate_bps = 400000u;

    if (g_mft && g_enc_w == w && g_enc_h == h && g_enc_fps == fps) {
        if (g_capi && g_enc_bitrate != bitrate_bps) {
            VARIANT v; v.vt = VT_UI4; v.ulVal = (ULONG)bitrate_bps;
            ICodecAPI_SetValue(g_capi, &TD_ENC_CODECAPI_AVEncCommonMeanBitRate, &v);
            v.ulVal = (ULONG)(bitrate_bps + (bitrate_bps >> 2));
            ICodecAPI_SetValue(g_capi, &TD_ENC_CODECAPI_AVEncCommonMaxBitRate, &v);
            g_enc_bitrate = bitrate_bps;
        }
        return 0;
    }

    release_mft_only();

    if (!g_mf_started) {
        HRESULT chr = CoInitializeEx(NULL, COINIT_MULTITHREADED);
        if (SUCCEEDED(chr)) g_com_inited = 1;
        if (FAILED(MFStartup(MF_VERSION, MFSTARTUP_LITE))) return -2;
        g_mf_started = 1;
    }

    MFT_REGISTER_TYPE_INFO outInfo = { MFMediaType_Video, MFVideoFormat_H264 };
    UINT32 flags = MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_ASYNCMFT | MFT_ENUM_FLAG_SORTANDFILTER;
    IMFActivate **acts = NULL;
    UINT32 count = 0;
    HRESULT hr = MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, flags, NULL, &outInfo, &acts, &count);
    if (FAILED(hr) || !acts || count == 0) return -4;

    UINT32 order[32];
    int prio[32];
    UINT32 n = count > 32u ? 32u : count;
    for (UINT32 i = 0; i < n; i++) {
        order[i] = i;
        prio[i] = encoder_priority(acts[i]);
    }
    for (UINT32 i = 0; i < n; i++) {
        for (UINT32 j = i + 1; j < n; j++) {
            if (prio[j] > prio[i]) {
                int tp = prio[i]; prio[i] = prio[j]; prio[j] = tp;
                UINT32 to = order[i]; order[i] = order[j]; order[j] = to;
            }
        }
    }

    int ok = 0;
    for (UINT32 i = 0; i < n; i++) {
        if (try_activate_mft(acts[order[i]], prio[i] >= 60, w, h, fps, bitrate_bps)) {
            ok = 1;
            break;
        }
    }
    for (UINT32 i = 0; i < count; i++) IMFActivate_Release(acts[i]);
    CoTaskMemFree(acts);
    return ok ? 0 : -5;
}

static size_t find_start_code(const uint8_t *buf, size_t len, size_t from, size_t *out_sc_len) {
    size_t pos = from;
    while (pos + 3 < len) {
        const uint8_t *z = (const uint8_t *)memchr(buf + pos, 0, len - pos - 2);
        if (!z) return len;
        size_t p = (size_t)(z - buf);
        if (p + 3 < len && buf[p + 1] == 0) {
            if (buf[p + 2] == 1) { *out_sc_len = 3; return p; }
            if (buf[p + 2] == 0 && p + 4 < len && buf[p + 3] == 1) { *out_sc_len = 4; return p; }
        }
        pos = p + 1;
    }
    return len;
}

static void inspect_nals(const uint8_t *buf, size_t len, int *has_sps_pps, int *has_idr) {
    *has_sps_pps = 0;
    *has_idr = 0;
    size_t sps_start = 0, sps_end = 0, sps_sc = 0;
    size_t pps_start = 0, pps_end = 0, pps_sc = 0;

    size_t sc_len = 0;
    size_t i = find_start_code(buf, len, 0, &sc_len);
    while (i + sc_len < len) {
        uint8_t ntype = buf[i + sc_len] & 0x1Fu;
        if (ntype == 5) { *has_idr = 1; break; }
        if (ntype == 1) break;
        size_t next_sc = 0;
        size_t next = find_start_code(buf, len, i + sc_len + 1, &next_sc);
        if (ntype == 7) { sps_start = i + sc_len; sps_end = next; sps_sc = sc_len; (void)sps_sc; }
        else if (ntype == 8) { pps_start = i + sc_len; pps_end = next; pps_sc = sc_len; (void)pps_sc; }
        i = next;
        sc_len = next_sc;
    }

    if (sps_end > sps_start && pps_end > pps_start) {
        *has_sps_pps = 1;
        size_t slen = sps_end - sps_start;
        size_t plen = pps_end - pps_start;
        if (4u + slen + 4u + plen <= sizeof(g_sps_pps)) {
            static const uint8_t sc4[4] = {0, 0, 0, 1};
            memcpy(g_sps_pps, sc4, 4);
            memcpy(g_sps_pps + 4, buf + sps_start, slen);
            memcpy(g_sps_pps + 4 + slen, sc4, 4);
            memcpy(g_sps_pps + 8 + slen, buf + pps_start, plen);
            g_sps_pps_len = 8u + slen + plen;
        }
    }
}

// Guarantees Annex-B output starts with a 4-byte start code (00 00 00 01) for Tandem screen-v1 validation.
static int32_t copy_sample_to_out(IMFSample *samp, uint8_t *out_buf, size_t out_cap, uint32_t *out_flags) {
    IMFMediaBuffer *mb = NULL;
    if (FAILED(IMFSample_ConvertToContiguousBuffer(samp, &mb)) || !mb) return -1;
    BYTE *p = NULL;
    DWORD len = 0;
    if (FAILED(IMFMediaBuffer_Lock(mb, &p, NULL, &len))) {
        IMFMediaBuffer_Release(mb);
        return -1;
    }
    if (!p || len < 4) {
        IMFMediaBuffer_Unlock(mb);
        IMFMediaBuffer_Release(mb);
        return -1;
    }

    int has_sps = 0, has_idr = 0;
    inspect_nals(p, (size_t)len, &has_sps, &has_idr);

    size_t first_sc_len = 0;
    size_t first_sc = find_start_code(p, (size_t)len, 0, &first_sc_len);
    if (first_sc >= (size_t)len || first_sc_len < 3u) {
        IMFMediaBuffer_Unlock(mb);
        IMFMediaBuffer_Release(mb);
        return -1;
    }
    const uint8_t *nal_p = p + first_sc;
    size_t nal_len = (size_t)len - first_sc;

    size_t prefix = (has_idr && !has_sps && g_sps_pps_len > 0) ? g_sps_pps_len : 0;
    size_t extra_zero = (prefix == 0 && first_sc_len == 3u) ? 1u : 0u;
    int32_t res = -2;
    if (prefix + extra_zero + nal_len <= out_cap) {
        size_t pos = 0;
        if (prefix > 0) {
            memcpy(out_buf, g_sps_pps, prefix);
            pos += prefix;
        } else if (extra_zero) {
            out_buf[pos++] = 0;
        }
        memcpy(out_buf + pos, nal_p, nal_len);
        pos += nal_len;
        if (pos >= 5u && out_buf[0] == 0 && out_buf[1] == 0 && out_buf[2] == 0 && out_buf[3] == 1) {
            res = (int32_t)pos;
            if (out_flags) {
                uint32_t fl = 0;
                if (has_idr) fl |= 0x01u;
                if (has_sps || prefix > 0) fl |= 0x02u;
                *out_flags = fl;
            }
        }
    }
    IMFMediaBuffer_Unlock(mb);
    IMFMediaBuffer_Release(mb);
    return res;
}

#ifdef TD_HAVE_SSE2
static inline __m128i sse2_extract_chan_u16(__m128i lo4, __m128i hi4, int shift) {
    __m128i mask = _mm_set1_epi32(0xFF);
    __m128i a = _mm_and_si128(_mm_srli_epi32(lo4, shift), mask);
    __m128i b = _mm_and_si128(_mm_srli_epi32(hi4, shift), mask);
    return _mm_packs_epi32(a, b);
}

static inline __m128i sse2_pair_sum_4(__m128i v8) {
    __m128i even = _mm_and_si128(v8, _mm_set1_epi32(0x0000FFFF));
    __m128i odd  = _mm_srli_epi32(v8, 16);
    __m128i sum4 = _mm_add_epi32(even, odd);
    return _mm_packs_epi32(sum4, sum4);
}

static void bgra_to_nv12_same_strip(
    const uint8_t *TD_RESTRICT bgra, uint32_t pitch,
    uint8_t *TD_RESTRICT y_plane, uint8_t *TD_RESTRICT uv_plane,
    uint32_t dw, uint32_t y_start, uint32_t y_end
) {
    const __m128i c66  = _mm_set1_epi16(66);
    const __m128i c129 = _mm_set1_epi16(129);
    const __m128i c25  = _mm_set1_epi16(25);
    const __m128i cm38 = _mm_set1_epi16(-38);
    const __m128i cm74 = _mm_set1_epi16(-74);
    const __m128i c112 = _mm_set1_epi16(112);
    const __m128i cm94 = _mm_set1_epi16(-94);
    const __m128i cm18 = _mm_set1_epi16(-18);
    const __m128i c128 = _mm_set1_epi16(128);
    const __m128i c16  = _mm_set1_epi16(16);
    const __m128i c2   = _mm_set1_epi16(2);

    uint32_t w8 = dw & ~7u;
    for (uint32_t y = y_start; y < y_end; y += 2) {
        const uint8_t *r0 = bgra + (size_t)y * pitch;
        const uint8_t *r1 = r0 + pitch;
        uint8_t *dy0 = y_plane + (size_t)y * (size_t)dw;
        uint8_t *dy1 = dy0 + dw;
        uint8_t *duv = uv_plane + (size_t)(y >> 1) * (size_t)dw;
        uint32_t x = 0;
        for (; x < w8; x += 8) {
            __m128i p0a = _mm_loadu_si128((const __m128i *)(r0 + (size_t)x * 4u));
            __m128i p0b = _mm_loadu_si128((const __m128i *)(r0 + (size_t)(x + 4u) * 4u));
            __m128i p1a = _mm_loadu_si128((const __m128i *)(r1 + (size_t)x * 4u));
            __m128i p1b = _mm_loadu_si128((const __m128i *)(r1 + (size_t)(x + 4u) * 4u));

            __m128i b0 = sse2_extract_chan_u16(p0a, p0b, 0);
            __m128i g0 = sse2_extract_chan_u16(p0a, p0b, 8);
            __m128i r0v = sse2_extract_chan_u16(p0a, p0b, 16);

            __m128i y0 = _mm_add_epi16(_mm_mullo_epi16(c66, r0v), _mm_mullo_epi16(c129, g0));
            y0 = _mm_add_epi16(y0, _mm_mullo_epi16(c25, b0));
            y0 = _mm_add_epi16(_mm_srli_epi16(_mm_add_epi16(y0, c128), 8), c16);
            _mm_storel_epi64((__m128i *)(dy0 + x), _mm_packus_epi16(y0, y0));

            __m128i b1 = sse2_extract_chan_u16(p1a, p1b, 0);
            __m128i g1 = sse2_extract_chan_u16(p1a, p1b, 8);
            __m128i r1v = sse2_extract_chan_u16(p1a, p1b, 16);

            __m128i y1 = _mm_add_epi16(_mm_mullo_epi16(c66, r1v), _mm_mullo_epi16(c129, g1));
            y1 = _mm_add_epi16(y1, _mm_mullo_epi16(c25, b1));
            y1 = _mm_add_epi16(_mm_srli_epi16(_mm_add_epi16(y1, c128), 8), c16);
            _mm_storel_epi64((__m128i *)(dy1 + x), _mm_packus_epi16(y1, y1));

            __m128i cr = _mm_srli_epi16(_mm_add_epi16(sse2_pair_sum_4(_mm_add_epi16(r0v, r1v)), c2), 2);
            __m128i cg = _mm_srli_epi16(_mm_add_epi16(sse2_pair_sum_4(_mm_add_epi16(g0, g1)), c2), 2);
            __m128i cb = _mm_srli_epi16(_mm_add_epi16(sse2_pair_sum_4(_mm_add_epi16(b0, b1)), c2), 2);

            __m128i uv_u = _mm_add_epi16(_mm_mullo_epi16(cm38, cr), _mm_mullo_epi16(cm74, cg));
            uv_u = _mm_add_epi16(uv_u, _mm_mullo_epi16(c112, cb));
            uv_u = _mm_add_epi16(_mm_srai_epi16(_mm_add_epi16(uv_u, c128), 8), c128);

            __m128i uv_v = _mm_add_epi16(_mm_mullo_epi16(c112, cr), _mm_mullo_epi16(cm94, cg));
            uv_v = _mm_add_epi16(uv_v, _mm_mullo_epi16(cm18, cb));
            uv_v = _mm_add_epi16(_mm_srai_epi16(_mm_add_epi16(uv_v, c128), 8), c128);

            __m128i u8 = _mm_packus_epi16(uv_u, uv_u);
            __m128i v8 = _mm_packus_epi16(uv_v, uv_v);
            _mm_storel_epi64((__m128i *)(duv + x), _mm_unpacklo_epi8(u8, v8));
        }
        for (; x < dw; x += 2) {
            const uint8_t *p00 = r0 + (size_t)x * 4u;
            const uint8_t *p01 = p00 + 4;
            const uint8_t *p10 = r1 + (size_t)x * 4u;
            const uint8_t *p11 = p10 + 4;
            dy0[x]     = rgb_to_y(p00[2], p00[1], p00[0]);
            dy0[x + 1] = rgb_to_y(p01[2], p01[1], p01[0]);
            dy1[x]     = rgb_to_y(p10[2], p10[1], p10[0]);
            dy1[x + 1] = rgb_to_y(p11[2], p11[1], p11[0]);
            int cr = (p00[2] + p01[2] + p10[2] + p11[2] + 2) >> 2;
            int cg = (p00[1] + p01[1] + p10[1] + p11[1] + 2) >> 2;
            int cb = (p00[0] + p01[0] + p10[0] + p11[0] + 2) >> 2;
            duv[x]     = rgb_to_u(cr, cg, cb);
            duv[x + 1] = rgb_to_v(cr, cg, cb);
        }
    }
}

typedef struct {
    const uint8_t *bgra;
    uint32_t pitch;
    uint8_t *y_plane;
    uint8_t *uv_plane;
    uint32_t dw;
    uint32_t y0;
    uint32_t y1;
    int half_scale;
} StripJob;

static void bgra_to_nv12_half_strip(
    const uint8_t *TD_RESTRICT bgra, uint32_t pitch,
    uint8_t *TD_RESTRICT y_plane, uint8_t *TD_RESTRICT uv_plane,
    uint32_t dw, uint32_t y_start, uint32_t y_end
) {
    const __m128i c66  = _mm_set1_epi16(66);
    const __m128i c129 = _mm_set1_epi16(129);
    const __m128i c25  = _mm_set1_epi16(25);
    const __m128i cm38 = _mm_set1_epi16(-38);
    const __m128i cm74 = _mm_set1_epi16(-74);
    const __m128i c112 = _mm_set1_epi16(112);
    const __m128i cm94 = _mm_set1_epi16(-94);
    const __m128i cm18 = _mm_set1_epi16(-18);
    const __m128i c128 = _mm_set1_epi16(128);
    const __m128i c16  = _mm_set1_epi16(16);
    const __m128i c2   = _mm_set1_epi16(2);

    uint32_t w4 = dw & ~3u;
    for (uint32_t y = y_start; y < y_end; y += 2) {
        const uint8_t *s0 = bgra + (size_t)(y * 2u) * pitch;
        const uint8_t *s1 = s0 + pitch;
        const uint8_t *s2 = s1 + pitch;
        const uint8_t *s3 = s2 + pitch;
        uint8_t *dy0 = y_plane + (size_t)y * (size_t)dw;
        uint8_t *dy1 = dy0 + dw;
        uint8_t *duv = uv_plane + (size_t)(y >> 1) * (size_t)dw;
        uint32_t x = 0;
        for (; x < w4; x += 4) {
            size_t ox = (size_t)(x * 2u) * 4u;
            __m128i a0 = _mm_loadu_si128((const __m128i *)(s0 + ox));
            __m128i a1 = _mm_loadu_si128((const __m128i *)(s0 + ox + 16u));
            __m128i b0 = _mm_loadu_si128((const __m128i *)(s1 + ox));
            __m128i b1 = _mm_loadu_si128((const __m128i *)(s1 + ox + 16u));

            __m128i ab_b = _mm_add_epi16(sse2_pair_sum_4(_mm_add_epi16(sse2_extract_chan_u16(a0, a1, 0), sse2_extract_chan_u16(b0, b1, 0))), c2);
            __m128i ab_g = _mm_add_epi16(sse2_pair_sum_4(_mm_add_epi16(sse2_extract_chan_u16(a0, a1, 8), sse2_extract_chan_u16(b0, b1, 8))), c2);
            __m128i ab_r = _mm_add_epi16(sse2_pair_sum_4(_mm_add_epi16(sse2_extract_chan_u16(a0, a1, 16), sse2_extract_chan_u16(b0, b1, 16))), c2);
            __m128i r0v = _mm_srli_epi16(ab_r, 2);
            __m128i g0v = _mm_srli_epi16(ab_g, 2);
            __m128i b0v = _mm_srli_epi16(ab_b, 2);

            __m128i c0 = _mm_loadu_si128((const __m128i *)(s2 + ox));
            __m128i c1 = _mm_loadu_si128((const __m128i *)(s2 + ox + 16u));
            __m128i d0 = _mm_loadu_si128((const __m128i *)(s3 + ox));
            __m128i d1 = _mm_loadu_si128((const __m128i *)(s3 + ox + 16u));

            __m128i cd_b = _mm_add_epi16(sse2_pair_sum_4(_mm_add_epi16(sse2_extract_chan_u16(c0, c1, 0), sse2_extract_chan_u16(d0, d1, 0))), c2);
            __m128i cd_g = _mm_add_epi16(sse2_pair_sum_4(_mm_add_epi16(sse2_extract_chan_u16(c0, c1, 8), sse2_extract_chan_u16(d0, d1, 8))), c2);
            __m128i cd_r = _mm_add_epi16(sse2_pair_sum_4(_mm_add_epi16(sse2_extract_chan_u16(c0, c1, 16), sse2_extract_chan_u16(d0, d1, 16))), c2);
            __m128i r1v = _mm_srli_epi16(cd_r, 2);
            __m128i g1v = _mm_srli_epi16(cd_g, 2);
            __m128i b1v = _mm_srli_epi16(cd_b, 2);

            __m128i y0 = _mm_add_epi16(_mm_mullo_epi16(c66, r0v), _mm_mullo_epi16(c129, g0v));
            y0 = _mm_add_epi16(_mm_srli_epi16(_mm_add_epi16(_mm_add_epi16(y0, _mm_mullo_epi16(c25, b0v)), c128), 8), c16);
            __m128i y0_8 = _mm_packus_epi16(y0, y0);
            uint32_t out_y0;
            _mm_store_ss((float *)&out_y0, _mm_castsi128_ps(y0_8));
            memcpy(dy0 + x, &out_y0, 4u);

            __m128i y1 = _mm_add_epi16(_mm_mullo_epi16(c66, r1v), _mm_mullo_epi16(c129, g1v));
            y1 = _mm_add_epi16(_mm_srli_epi16(_mm_add_epi16(_mm_add_epi16(y1, _mm_mullo_epi16(c25, b1v)), c128), 8), c16);
            __m128i y1_8 = _mm_packus_epi16(y1, y1);
            uint32_t out_y1;
            _mm_store_ss((float *)&out_y1, _mm_castsi128_ps(y1_8));
            memcpy(dy1 + x, &out_y1, 4u);

            __m128i cr = _mm_srli_epi16(_mm_add_epi16(sse2_pair_sum_4(_mm_add_epi16(r0v, r1v)), c2), 2);
            __m128i cg = _mm_srli_epi16(_mm_add_epi16(sse2_pair_sum_4(_mm_add_epi16(g0v, g1v)), c2), 2);
            __m128i cb = _mm_srli_epi16(_mm_add_epi16(sse2_pair_sum_4(_mm_add_epi16(b0v, b1v)), c2), 2);

            __m128i uv_u = _mm_add_epi16(_mm_mullo_epi16(cm38, cr), _mm_mullo_epi16(cm74, cg));
            uv_u = _mm_add_epi16(_mm_srai_epi16(_mm_add_epi16(_mm_add_epi16(uv_u, _mm_mullo_epi16(c112, cb)), c128), 8), c128);
            __m128i uv_v = _mm_add_epi16(_mm_mullo_epi16(c112, cr), _mm_mullo_epi16(cm94, cg));
            uv_v = _mm_add_epi16(_mm_srai_epi16(_mm_add_epi16(_mm_add_epi16(uv_v, _mm_mullo_epi16(cm18, cb)), c128), 8), c128);
            __m128i uv = _mm_unpacklo_epi8(_mm_packus_epi16(uv_u, uv_u), _mm_packus_epi16(uv_v, uv_v));
            uint32_t out_uv;
            _mm_store_ss((float *)&out_uv, _mm_castsi128_ps(uv));
            memcpy(duv + x, &out_uv, 4u);
        }
        for (; x < dw; x += 2) {
            size_t ox0 = (size_t)(x * 2u) * 4u;
            size_t ox1 = ox0 + 8u;
            int b00 = (s0[ox0] + s0[ox0 + 4] + s1[ox0] + s1[ox0 + 4] + 2) >> 2;
            int g00 = (s0[ox0 + 1] + s0[ox0 + 5] + s1[ox0 + 1] + s1[ox0 + 5] + 2) >> 2;
            int r00 = (s0[ox0 + 2] + s0[ox0 + 6] + s1[ox0 + 2] + s1[ox0 + 6] + 2) >> 2;
            int b01 = (s0[ox1] + s0[ox1 + 4] + s1[ox1] + s1[ox1 + 4] + 2) >> 2;
            int g01 = (s0[ox1 + 1] + s0[ox1 + 5] + s1[ox1 + 1] + s1[ox1 + 5] + 2) >> 2;
            int r01 = (s0[ox1 + 2] + s0[ox1 + 6] + s1[ox1 + 2] + s1[ox1 + 6] + 2) >> 2;
            int b10 = (s2[ox0] + s2[ox0 + 4] + s3[ox0] + s3[ox0 + 4] + 2) >> 2;
            int g10 = (s2[ox0 + 1] + s2[ox0 + 5] + s3[ox0 + 1] + s3[ox0 + 5] + 2) >> 2;
            int r10 = (s2[ox0 + 2] + s2[ox0 + 6] + s3[ox0 + 2] + s3[ox0 + 6] + 2) >> 2;
            int b11 = (s2[ox1] + s2[ox1 + 4] + s3[ox1] + s3[ox1 + 4] + 2) >> 2;
            int g11 = (s2[ox1 + 1] + s2[ox1 + 5] + s3[ox1 + 1] + s3[ox1 + 5] + 2) >> 2;
            int r11 = (s2[ox1 + 2] + s2[ox1 + 6] + s3[ox1 + 2] + s3[ox1 + 6] + 2) >> 2;
            dy0[x] = rgb_to_y(r00, g00, b00);
            dy0[x + 1] = rgb_to_y(r01, g01, b01);
            dy1[x] = rgb_to_y(r10, g10, b10);
            dy1[x + 1] = rgb_to_y(r11, g11, b11);
            int cr = (r00 + r01 + r10 + r11 + 2) >> 2;
            int cg = (g00 + g01 + g10 + g11 + 2) >> 2;
            int cb = (b00 + b01 + b10 + b11 + 2) >> 2;
            duv[x] = rgb_to_u(cr, cg, cb);
            duv[x + 1] = rgb_to_v(cr, cg, cb);
        }
    }
}

static HANDLE        g_pool_threads[3] = { NULL, NULL, NULL };
static HANDLE        g_pool_start[3]   = { NULL, NULL, NULL };
static HANDLE        g_pool_done[3]    = { NULL, NULL, NULL };
static StripJob      g_pool_jobs[3];
static volatile LONG g_pool_quit       = 0;
static int           g_pool_ready      = 0;

static DWORD WINAPI strip_worker_proc(LPVOID param) {
    int id = (int)(intptr_t)param;
    for (;;) {
        WaitForSingleObject(g_pool_start[id], INFINITE);
        if (InterlockedCompareExchange(&g_pool_quit, 0, 0)) break;
        StripJob *j = &g_pool_jobs[id];
        if (j->half_scale) {
            bgra_to_nv12_half_strip(j->bgra, j->pitch, j->y_plane, j->uv_plane, j->dw, j->y0, j->y1);
        } else {
            bgra_to_nv12_same_strip(j->bgra, j->pitch, j->y_plane, j->uv_plane, j->dw, j->y0, j->y1);
        }
        SetEvent(g_pool_done[id]);
    }
    return 0;
}

static void strip_pool_init(void) {
    if (g_pool_ready) return;
    InterlockedExchange(&g_pool_quit, 0);
    for (int i = 0; i < 3; i++) {
        g_pool_start[i] = CreateEventW(NULL, FALSE, FALSE, NULL);
        g_pool_done[i]  = CreateEventW(NULL, FALSE, FALSE, NULL);
        g_pool_threads[i] = CreateThread(NULL, 0, strip_worker_proc, (LPVOID)(intptr_t)i, 0, NULL);
        if (!g_pool_start[i] || !g_pool_done[i] || !g_pool_threads[i]) {
            strip_pool_shutdown();
            return;
        }
    }
    g_pool_ready = 1;
}

static void strip_pool_shutdown(void) {
    InterlockedExchange(&g_pool_quit, 1);
    for (int i = 0; i < 3; i++) {
        if (g_pool_start[i]) SetEvent(g_pool_start[i]);
    }
    for (int i = 0; i < 3; i++) {
        if (g_pool_threads[i]) {
            WaitForSingleObject(g_pool_threads[i], 2000);
            CloseHandle(g_pool_threads[i]);
            g_pool_threads[i] = NULL;
        }
        if (g_pool_start[i]) { CloseHandle(g_pool_start[i]); g_pool_start[i] = NULL; }
        if (g_pool_done[i])  { CloseHandle(g_pool_done[i]);  g_pool_done[i]  = NULL; }
    }
    g_pool_ready = 0;
}

static void strip_pool_dispatch(
    const uint8_t *bgra, uint32_t pitch,
    uint8_t *y_plane, uint8_t *uv_plane,
    uint32_t dw, uint32_t dh, int half_scale
) {
    strip_pool_init();
    uint32_t q1 = (dh / 4u) & ~1u;
    uint32_t q2 = (dh / 2u) & ~1u;
    uint32_t q3 = ((dh * 3u) / 4u) & ~1u;
    if (g_pool_ready) {
        uint32_t starts[3] = { q1, q2, q3 };
        uint32_t ends[3]   = { q2, q3, dh };
        for (int i = 0; i < 3; i++) {
            g_pool_jobs[i].bgra = bgra;
            g_pool_jobs[i].pitch = pitch;
            g_pool_jobs[i].y_plane = y_plane;
            g_pool_jobs[i].uv_plane = uv_plane;
            g_pool_jobs[i].dw = dw;
            g_pool_jobs[i].y0 = starts[i];
            g_pool_jobs[i].y1 = ends[i];
            g_pool_jobs[i].half_scale = half_scale;
            SetEvent(g_pool_start[i]);
        }
        if (half_scale) bgra_to_nv12_half_strip(bgra, pitch, y_plane, uv_plane, dw, 0, q1);
        else bgra_to_nv12_same_strip(bgra, pitch, y_plane, uv_plane, dw, 0, q1);
        WaitForMultipleObjects(3, g_pool_done, TRUE, INFINITE);
    } else {
        if (half_scale) bgra_to_nv12_half_strip(bgra, pitch, y_plane, uv_plane, dw, 0, dh);
        else bgra_to_nv12_same_strip(bgra, pitch, y_plane, uv_plane, dw, 0, dh);
    }
}
#else
static void strip_pool_shutdown(void) {}
#endif

static void bgra_to_nv12(
    const uint8_t *TD_RESTRICT bgra, uint32_t pitch, uint32_t sw, uint32_t sh,
    uint8_t *TD_RESTRICT nv12, uint32_t dw, uint32_t dh
) {
    uint8_t *y_plane = nv12;
    uint8_t *uv_plane = nv12 + (size_t)dw * (size_t)dh;

    if (sw == dw && sh == dh) {
#ifdef TD_HAVE_SSE2
        if (dh >= 480u) {
            strip_pool_dispatch(bgra, pitch, y_plane, uv_plane, dw, dh, 0);
        } else {
            bgra_to_nv12_same_strip(bgra, pitch, y_plane, uv_plane, dw, 0, dh);
        }
#else
        for (uint32_t y = 0; y < dh; y += 2) {
            const uint8_t *r0 = bgra + (size_t)y * pitch;
            const uint8_t *r1 = r0 + pitch;
            uint8_t *dy0 = y_plane + (size_t)y * (size_t)dw;
            uint8_t *dy1 = dy0 + dw;
            uint8_t *duv = uv_plane + (size_t)(y >> 1) * (size_t)dw;
            for (uint32_t x = 0; x < dw; x += 2) {
                const uint8_t *p00 = r0 + (size_t)x * 4u;
                const uint8_t *p01 = p00 + 4;
                const uint8_t *p10 = r1 + (size_t)x * 4u;
                const uint8_t *p11 = p10 + 4;
                dy0[x]     = rgb_to_y(p00[2], p00[1], p00[0]);
                dy0[x + 1] = rgb_to_y(p01[2], p01[1], p01[0]);
                dy1[x]     = rgb_to_y(p10[2], p10[1], p10[0]);
                dy1[x + 1] = rgb_to_y(p11[2], p11[1], p11[0]);
                int cr = (p00[2] + p01[2] + p10[2] + p11[2] + 2) >> 2;
                int cg = (p00[1] + p01[1] + p10[1] + p11[1] + 2) >> 2;
                int cb = (p00[0] + p01[0] + p10[0] + p11[0] + 2) >> 2;
                duv[x]     = rgb_to_u(cr, cg, cb);
                duv[x + 1] = rgb_to_v(cr, cg, cb);
            }
        }
#endif
    } else if (sw >= dw * 2u && sh >= dh * 2u && sw <= dw * 2u + 1u && sh <= dh * 2u + 1u) {
#ifdef TD_HAVE_SSE2
        if (dh >= 480u) {
            strip_pool_dispatch(bgra, pitch, y_plane, uv_plane, dw, dh, 1);
        } else {
            bgra_to_nv12_half_strip(bgra, pitch, y_plane, uv_plane, dw, 0, dh);
        }
#else
        for (uint32_t y = 0; y < dh; y += 2) {
            const uint8_t *s0 = bgra + (size_t)(y * 2u) * pitch;
            const uint8_t *s1 = s0 + pitch;
            const uint8_t *s2 = s1 + pitch;
            const uint8_t *s3 = s2 + pitch;
            uint8_t *dy0 = y_plane + (size_t)y * (size_t)dw;
            uint8_t *dy1 = dy0 + dw;
            uint8_t *duv = uv_plane + (size_t)(y >> 1) * (size_t)dw;
            for (uint32_t x = 0; x < dw; x += 2) {
                size_t ox0 = (size_t)(x * 2u) * 4u;
                size_t ox1 = ox0 + 8u;
                int b00 = (s0[ox0] + s0[ox0 + 4] + s1[ox0] + s1[ox0 + 4] + 2) >> 2;
                int g00 = (s0[ox0 + 1] + s0[ox0 + 5] + s1[ox0 + 1] + s1[ox0 + 5] + 2) >> 2;
                int r00 = (s0[ox0 + 2] + s0[ox0 + 6] + s1[ox0 + 2] + s1[ox0 + 6] + 2) >> 2;
                int b01 = (s0[ox1] + s0[ox1 + 4] + s1[ox1] + s1[ox1 + 4] + 2) >> 2;
                int g01 = (s0[ox1 + 1] + s0[ox1 + 5] + s1[ox1 + 1] + s1[ox1 + 5] + 2) >> 2;
                int r01 = (s0[ox1 + 2] + s0[ox1 + 6] + s1[ox1 + 2] + s1[ox1 + 6] + 2) >> 2;
                int b10 = (s2[ox0] + s2[ox0 + 4] + s3[ox0] + s3[ox0 + 4] + 2) >> 2;
                int g10 = (s2[ox0 + 1] + s2[ox0 + 5] + s3[ox0 + 1] + s3[ox0 + 5] + 2) >> 2;
                int r10 = (s2[ox0 + 2] + s2[ox0 + 6] + s3[ox0 + 2] + s3[ox0 + 6] + 2) >> 2;
                int b11 = (s2[ox1] + s2[ox1 + 4] + s3[ox1] + s3[ox1 + 4] + 2) >> 2;
                int g11 = (s2[ox1 + 1] + s2[ox1 + 5] + s3[ox1 + 1] + s3[ox1 + 5] + 2) >> 2;
                int r11 = (s2[ox1 + 2] + s2[ox1 + 6] + s3[ox1 + 2] + s3[ox1 + 6] + 2) >> 2;
                dy0[x] = rgb_to_y(r00, g00, b00);
                dy0[x + 1] = rgb_to_y(r01, g01, b01);
                dy1[x] = rgb_to_y(r10, g10, b10);
                dy1[x + 1] = rgb_to_y(r11, g11, b11);
                int cr = (r00 + r01 + r10 + r11 + 2) >> 2;
                int cg = (g00 + g01 + g10 + g11 + 2) >> 2;
                int cb = (b00 + b01 + b10 + b11 + 2) >> 2;
                duv[x] = rgb_to_u(cr, cg, cb);
                duv[x + 1] = rgb_to_v(cr, cg, cb);
            }
        }
#endif
    } else {
        for (uint32_t y = 0; y < dh; y += 2) {
            uint32_t sy0 = (uint32_t)(((uint64_t)y * sh) / dh);
            uint32_t sy1 = (uint32_t)(((uint64_t)(y + 1u) * sh) / dh);
            if (sy0 >= sh) sy0 = sh - 1u;
            if (sy1 >= sh) sy1 = sh - 1u;
            const uint8_t *r0 = bgra + (size_t)sy0 * pitch;
            const uint8_t *r1 = bgra + (size_t)sy1 * pitch;
            uint8_t *dy0 = y_plane + (size_t)y * (size_t)dw;
            uint8_t *dy1 = dy0 + dw;
            uint8_t *duv = uv_plane + (size_t)(y >> 1) * (size_t)dw;
            for (uint32_t x = 0; x < dw; x += 2) {
                uint32_t sx0 = (uint32_t)(((uint64_t)x * sw) / dw);
                uint32_t sx1 = (uint32_t)(((uint64_t)(x + 1u) * sw) / dw);
                if (sx0 >= sw) sx0 = sw - 1u;
                if (sx1 >= sw) sx1 = sw - 1u;
                const uint8_t *p00 = r0 + (size_t)sx0 * 4u;
                const uint8_t *p01 = r0 + (size_t)sx1 * 4u;
                const uint8_t *p10 = r1 + (size_t)sx0 * 4u;
                const uint8_t *p11 = r1 + (size_t)sx1 * 4u;
                dy0[x]     = rgb_to_y(p00[2], p00[1], p00[0]);
                dy0[x + 1] = rgb_to_y(p01[2], p01[1], p01[0]);
                dy1[x]     = rgb_to_y(p10[2], p10[1], p10[0]);
                dy1[x + 1] = rgb_to_y(p11[2], p11[1], p11[0]);
                int cr = (p00[2] + p01[2] + p10[2] + p11[2] + 2) >> 2;
                int cg = (p00[1] + p01[1] + p10[1] + p11[1] + 2) >> 2;
                int cb = (p00[0] + p01[0] + p10[0] + p11[0] + 2) >> 2;
                duv[x]     = rgb_to_u(cr, cg, cb);
                duv[x + 1] = rgb_to_v(cr, cg, cb);
            }
        }
    }
}

static const uint8_t NV12_CUR[16][11] = {
    {1,0,0,0,0,0,0,0,0,0,0},
    {1,1,0,0,0,0,0,0,0,0,0},
    {1,2,1,0,0,0,0,0,0,0,0},
    {1,2,2,1,0,0,0,0,0,0,0},
    {1,2,2,2,1,0,0,0,0,0,0},
    {1,2,2,2,2,1,0,0,0,0,0},
    {1,2,2,2,2,2,1,0,0,0,0},
    {1,2,2,2,2,2,2,1,0,0,0},
    {1,2,2,2,2,2,2,2,1,0,0},
    {1,2,2,2,2,2,2,2,2,1,0},
    {1,2,2,2,2,2,1,1,1,1,1},
    {1,2,2,1,2,2,1,0,0,0,0},
    {1,2,1,0,1,2,2,1,0,0,0},
    {1,1,0,0,1,2,2,1,0,0,0},
    {0,0,0,0,0,1,2,2,1,0,0},
    {0,0,0,0,0,0,1,1,0,0,0},
};

static void draw_cursor_nv12(uint8_t *nv12, uint32_t dw, uint32_t dh, uint32_t sw, uint32_t sh, int32_t cx, int32_t cy, int32_t vis) {
    if (!vis || cx < 0 || cy < 0 || sw == 0 || sh == 0) return;
    uint32_t dx0 = (uint32_t)(((uint64_t)cx * dw) / sw);
    uint32_t dy0 = (uint32_t)(((uint64_t)cy * dh) / sh);
    uint8_t *y_plane = nv12;
    uint8_t *uv_plane = nv12 + (size_t)dw * (size_t)dh;
    for (uint32_t r = 0; r < 16u && dy0 + r < dh; r++) {
        uint8_t *yrow = y_plane + (size_t)(dy0 + r) * (size_t)dw;
        uint8_t *uvrow = uv_plane + (size_t)((dy0 + r) >> 1) * (size_t)dw;
        for (uint32_t c = 0; c < 11u && dx0 + c < dw; c++) {
            uint8_t m = NV12_CUR[r][c];
            if (m == 0) continue;
            yrow[dx0 + c] = (m == 1) ? 18u : 235u;
            uint32_t uvx = (dx0 + c) & ~1u;
            uvrow[uvx] = 128u;
            uvrow[uvx + 1u] = 128u;
        }
    }
}

typedef struct {
    uint32_t dw;
    uint32_t dh;
    IMFMediaBuffer *mb;
} BgraConvCtx;

static int32_t on_bgra_frame(
    const uint8_t *bgra, uint32_t pitch, uint32_t sw, uint32_t sh,
    int32_t cur_x, int32_t cur_y, int32_t cur_vis, void *ud
) {
    BgraConvCtx *ctx = (BgraConvCtx *)ud;
    size_t nv12_sz = (size_t)ctx->dw * (size_t)ctx->dh * 3u / 2u;
    IMFMediaBuffer *buf = mb_pool_acquire(nv12_sz);
    if (!buf) return -1;
    BYTE *dst = NULL;
    if (FAILED(IMFMediaBuffer_Lock(buf, &dst, NULL, NULL)) || !dst) {
        IMFMediaBuffer_Release(buf);
        return -1;
    }
    bgra_to_nv12(bgra, pitch, sw, sh, dst, ctx->dw, ctx->dh);
    draw_cursor_nv12(dst, ctx->dw, ctx->dh, sw, sh, cur_x, cur_y, cur_vis);
    IMFMediaBuffer_Unlock(buf);
    IMFMediaBuffer_SetCurrentLength(buf, (DWORD)nv12_sz);
    ctx->mb = buf;
    return 0;
}

// Do not block shutdown indefinitely if an asynchronous driver stops replying.
static HRESULT next_encoder_event(IMFMediaEvent **out) {
    ULONGLONG deadline = GetTickCount64() + 250;
    for (;;) {
        HRESULT hr = IMFMediaEventGenerator_GetEvent(g_evg, MF_EVENT_FLAG_NO_WAIT, out);
        if (hr != MF_E_NO_EVENTS_AVAILABLE || GetTickCount64() >= deadline) return hr;
        Sleep(1);
    }
}

static int32_t encode_nv12_buffer(
    IMFMediaBuffer *buf,
    int32_t force_key, uint32_t bitrate_bps, uint8_t *out_buf, size_t out_cap, uint32_t *out_flags
) {
    if (g_capi) {
        if (bitrate_bps >= 400000u && bitrate_bps != g_enc_bitrate) {
            VARIANT vb; vb.vt = VT_UI4; vb.ulVal = (ULONG)bitrate_bps;
            ICodecAPI_SetValue(g_capi, &TD_ENC_CODECAPI_AVEncCommonMeanBitRate, &vb);
            vb.ulVal = (ULONG)(bitrate_bps + (bitrate_bps >> 2));
            ICodecAPI_SetValue(g_capi, &TD_ENC_CODECAPI_AVEncCommonMaxBitRate, &vb);
            g_enc_bitrate = bitrate_bps;
        }
        if (force_key) {
            VARIANT vk; vk.vt = VT_UI4; vk.ulVal = 1;
            ICodecAPI_SetValue(g_capi, &TD_ENC_CODECAPI_AVEncVideoForceKeyFrame, &vk);
        }
    }

    int32_t produced = 0;
    if (g_is_async && g_evg && !g_input_ready) {
        for (int tries = 0; tries < 16; tries++) {
            IMFMediaEvent *ev = NULL;
            HRESULT hr = next_encoder_event(&ev);
            if (FAILED(hr) || !ev) { IMFMediaBuffer_Release(buf); return -2; }
            MediaEventType met = 0;
            IMFMediaEvent_GetType(ev, &met);
            IMFMediaEvent_Release(ev);
            if (met == METransformNeedInput) { g_input_ready = 1; break; }
            if (met == METransformHaveOutput) {
                MFT_OUTPUT_DATA_BUFFER ob = {0}; DWORD st = 0;
                if (SUCCEEDED(IMFTransform_ProcessOutput(g_mft, 0, 1, &ob, &st)) && ob.pSample) {
                    produced = copy_sample_to_out(ob.pSample, out_buf, out_cap, out_flags);
                    IMFSample_Release(ob.pSample);
                }
                if (ob.pEvents) IMFCollection_Release(ob.pEvents);
                if (produced != 0) break;
            }
        }
    }

    if (g_is_async && !g_input_ready) { IMFMediaBuffer_Release(buf); return produced; }
    IMFSample *sample = NULL;
    if (FAILED(MFCreateSample(&sample)) || !sample) {
        IMFMediaBuffer_Release(buf);
        return -3;
    }
    IMFSample_AddBuffer(sample, buf);
    LONGLONG dur = 10000000LL / (LONGLONG)g_enc_fps;
    IMFSample_SetSampleTime(sample, (LONGLONG)g_frame_idx * dur);
    IMFSample_SetSampleDuration(sample, dur);
    g_frame_idx++;

    HRESULT hr = IMFTransform_ProcessInput(g_mft, 0, sample, 0);
    g_input_ready = 0;
    IMFMediaBuffer_Release(buf);
    IMFSample_Release(sample);
    if (FAILED(hr)) return -4;

    if (g_is_async && g_evg) {
        for (int tries = 0; tries < 8; tries++) {
            IMFMediaEvent *ev = NULL;
            hr = next_encoder_event(&ev);
            if (FAILED(hr) || !ev) break;
            MediaEventType met = 0;
            IMFMediaEvent_GetType(ev, &met);
            IMFMediaEvent_Release(ev);
            if (met == METransformHaveOutput) {
                MFT_OUTPUT_DATA_BUFFER ob = {0}; DWORD st = 0;
                hr = IMFTransform_ProcessOutput(g_mft, 0, 1, &ob, &st);
                if (SUCCEEDED(hr) && ob.pSample) {
                    produced = copy_sample_to_out(ob.pSample, out_buf, out_cap, out_flags);
                    IMFSample_Release(ob.pSample);
                }
                if (ob.pEvents) IMFCollection_Release(ob.pEvents);
                break;
            }
            if (met == METransformNeedInput) { g_input_ready = 1; break; }
        }
    } else {
        MFT_OUTPUT_DATA_BUFFER ob = {0};
        IMFSample *osamp = NULL; IMFMediaBuffer *obuf = NULL;
        if (!g_provides_samp) {
            if (FAILED(MFCreateSample(&osamp))) return -3;
            if (FAILED(MFCreateMemoryBuffer(g_out_buf_min, &obuf)) || FAILED(IMFSample_AddBuffer(osamp, obuf))) {
                if (obuf) IMFMediaBuffer_Release(obuf);
                IMFSample_Release(osamp);
                return -3;
            }
            ob.pSample = osamp;
        }
        DWORD st = 0;
        hr = IMFTransform_ProcessOutput(g_mft, 0, 1, &ob, &st);
        if (SUCCEEDED(hr) && ob.pSample) {
            produced = copy_sample_to_out(ob.pSample, out_buf, out_cap, out_flags);
            if (g_provides_samp) IMFSample_Release(ob.pSample);
        }
        if (obuf) IMFMediaBuffer_Release(obuf);
        if (osamp) IMFSample_Release(osamp);
        if (ob.pEvents) IMFCollection_Release(ob.pEvents);
    }
    return produced;
}

static int gpu_enc_ensure_vp(ID3D11Device *dev, ID3D11DeviceContext *ctx, uint32_t sw, uint32_t sh) {
    if (!dev || !ctx || dev != g_gpu_dev || g_td_d3d_dev_gen != g_gpu_dev_gen) return 0;
    if (g_gpu_vp && g_gpu_vp_sw == sw && g_gpu_vp_sh == sh && g_gpu_out_view[0]) return 1;

    for (int i = 0; i < 4; i++) {
        if (g_gpu_out_view[i]) { ID3D11VideoProcessorOutputView_Release(g_gpu_out_view[i]); g_gpu_out_view[i] = NULL; }
        if (g_gpu_out_tex[i])  { ID3D11Texture2D_Release(g_gpu_out_tex[i]); g_gpu_out_tex[i] = NULL; }
    }
    if (g_gpu_cur_view) { ID3D11VideoProcessorInputView_Release(g_gpu_cur_view); g_gpu_cur_view = NULL; }
    if (g_gpu_cur_tex)  { ID3D11Texture2D_Release(g_gpu_cur_tex); g_gpu_cur_tex = NULL; }
    if (g_gpu_in_view)  { ID3D11VideoProcessorInputView_Release(g_gpu_in_view); g_gpu_in_view = NULL; }
    g_gpu_in_tex = NULL;
    if (g_gpu_vp)     { ID3D11VideoProcessor_Release(g_gpu_vp); g_gpu_vp = NULL; }
    if (g_gpu_vpenum) { ID3D11VideoProcessorEnumerator_Release(g_gpu_vpenum); g_gpu_vpenum = NULL; }

    if (!g_gpu_vdev && FAILED(ID3D11Device_QueryInterface(dev, &TD_ENC_IID_ID3D11VideoDevice, (void **)&g_gpu_vdev))) return 0;
    if (!g_gpu_vctx && FAILED(ID3D11DeviceContext_QueryInterface(ctx, &TD_ENC_IID_ID3D11VideoContext, (void **)&g_gpu_vctx))) return 0;

    D3D11_VIDEO_PROCESSOR_CONTENT_DESC cd;
    memset(&cd, 0, sizeof(cd));
    cd.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
    cd.InputWidth = sw; cd.InputHeight = sh;
    cd.OutputWidth = g_enc_w; cd.OutputHeight = g_enc_h;
    cd.Usage = D3D11_VIDEO_USAGE_OPTIMAL_SPEED;

    if (FAILED(ID3D11VideoDevice_CreateVideoProcessorEnumerator(g_gpu_vdev, &cd, &g_gpu_vpenum)) || !g_gpu_vpenum) return 0;
    if (FAILED(ID3D11VideoDevice_CreateVideoProcessor(g_gpu_vdev, g_gpu_vpenum, 0, &g_gpu_vp)) || !g_gpu_vp) return 0;

    D3D11_TEXTURE2D_DESC td;
    memset(&td, 0, sizeof(td));
    td.Width = g_enc_w;
    td.Height = g_enc_h;
    td.MipLevels = 1;
    td.ArraySize = 1;
    td.Format = DXGI_FORMAT_NV12;
    td.SampleDesc.Count = 1;
    td.Usage = D3D11_USAGE_DEFAULT;
    td.BindFlags = D3D11_BIND_RENDER_TARGET;

    D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC ovd;
    memset(&ovd, 0, sizeof(ovd));
    ovd.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;

    for (int i = 0; i < 4; i++) {
        if (FAILED(ID3D11Device_CreateTexture2D(dev, &td, NULL, &g_gpu_out_tex[i])) || !g_gpu_out_tex[i]) return 0;
        if (FAILED(ID3D11VideoDevice_CreateVideoProcessorOutputView(
                g_gpu_vdev, (ID3D11Resource *)g_gpu_out_tex[i], g_gpu_vpenum, &ovd, &g_gpu_out_view[i])) || !g_gpu_out_view[i]) {
            return 0;
        }
    }

    uint8_t cur_px[16 * 16 * 4];
    memset(cur_px, 0, sizeof(cur_px));
    for (int r = 0; r < 16; r++) {
        for (int c = 0; c < 11; c++) {
            uint8_t m = NV12_CUR[r][c];
            if (m == 1) {
                cur_px[(r * 16 + c) * 4 + 0] = 14;
                cur_px[(r * 16 + c) * 4 + 1] = 12;
                cur_px[(r * 16 + c) * 4 + 2] = 12;
                cur_px[(r * 16 + c) * 4 + 3] = 255;
            } else if (m == 2) {
                cur_px[(r * 16 + c) * 4 + 0] = 254;
                cur_px[(r * 16 + c) * 4 + 1] = 252;
                cur_px[(r * 16 + c) * 4 + 2] = 252;
                cur_px[(r * 16 + c) * 4 + 3] = 255;
            }
        }
    }
    D3D11_TEXTURE2D_DESC ctd;
    memset(&ctd, 0, sizeof(ctd));
    ctd.Width = 16; ctd.Height = 16; ctd.MipLevels = 1; ctd.ArraySize = 1;
    ctd.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    ctd.SampleDesc.Count = 1;
    ctd.Usage = D3D11_USAGE_DEFAULT;
    D3D11_SUBRESOURCE_DATA csd = { cur_px, 16 * 4, 0 };
    if (SUCCEEDED(ID3D11Device_CreateTexture2D(dev, &ctd, &csd, &g_gpu_cur_tex)) && g_gpu_cur_tex) {
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC ivd;
        memset(&ivd, 0, sizeof(ivd));
        ivd.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
        ID3D11VideoDevice_CreateVideoProcessorInputView(g_gpu_vdev, (ID3D11Resource *)g_gpu_cur_tex, g_gpu_vpenum, &ivd, &g_gpu_cur_view);
    }

    g_gpu_vp_sw = sw;
    g_gpu_vp_sh = sh;
    return 1;
}

typedef struct {
    IMFMediaBuffer *mb;
} GpuConvCtx;

static int32_t on_dxgi_gpu_tex(
    ID3D11Device *dev, ID3D11DeviceContext *ctx, ID3D11Texture2D *tex,
    uint32_t sw, uint32_t sh, int32_t cur_x, int32_t cur_y, int32_t cur_vis, void *ud
) {
    GpuConvCtx *gc = (GpuConvCtx *)ud;
    if (!gpu_enc_ensure_vp(dev, ctx, sw, sh)) return -1;

    if (g_gpu_in_tex != tex || !g_gpu_in_view) {
        if (g_gpu_in_view) { ID3D11VideoProcessorInputView_Release(g_gpu_in_view); g_gpu_in_view = NULL; }
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC ivd;
        memset(&ivd, 0, sizeof(ivd));
        ivd.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
        if (FAILED(ID3D11VideoDevice_CreateVideoProcessorInputView(
                g_gpu_vdev, (ID3D11Resource *)tex, g_gpu_vpenum, &ivd, &g_gpu_in_view)) || !g_gpu_in_view) {
            return -1;
        }
        g_gpu_in_tex = tex;
    }

    uint32_t slot = g_gpu_slot & 3u;
    g_gpu_slot = (slot + 1u) & 3u;

    RECT src_r = { 0, 0, (LONG)sw, (LONG)sh };
    RECT dst_r = { 0, 0, (LONG)g_enc_w, (LONG)g_enc_h };
    ID3D11VideoContext_VideoProcessorSetStreamFrameFormat(g_gpu_vctx, g_gpu_vp, 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
    ID3D11VideoContext_VideoProcessorSetStreamSourceRect(g_gpu_vctx, g_gpu_vp, 0, TRUE, &src_r);
    ID3D11VideoContext_VideoProcessorSetStreamDestRect(g_gpu_vctx, g_gpu_vp, 0, TRUE, &dst_r);
    ID3D11VideoContext_VideoProcessorSetOutputTargetRect(g_gpu_vctx, g_gpu_vp, TRUE, &dst_r);

    D3D11_VIDEO_PROCESSOR_STREAM streams[2];
    memset(streams, 0, sizeof(streams));
    streams[0].Enable = TRUE;
    streams[0].pInputSurface = g_gpu_in_view;
    UINT scnt = 1;

    if (cur_vis && g_gpu_cur_view && cur_x >= 0 && cur_y >= 0 && sw > 0 && sh > 0) {
        LONG dx0 = (LONG)(((uint64_t)cur_x * g_enc_w) / sw);
        LONG dy0 = (LONG)(((uint64_t)cur_y * g_enc_h) / sh);
        LONG cw = (LONG)g_enc_w - dx0;
        LONG ch = (LONG)g_enc_h - dy0;
        if (cw > 16) cw = 16;
        if (ch > 16) ch = 16;
        if (dx0 >= 0 && dy0 >= 0 && cw > 0 && ch > 0) {
            RECT csrc = { 0, 0, cw, ch };
            RECT cdst = { dx0, dy0, dx0 + cw, dy0 + ch };
            ID3D11VideoContext_VideoProcessorSetStreamFrameFormat(g_gpu_vctx, g_gpu_vp, 1, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
            ID3D11VideoContext_VideoProcessorSetStreamSourceRect(g_gpu_vctx, g_gpu_vp, 1, TRUE, &csrc);
            ID3D11VideoContext_VideoProcessorSetStreamDestRect(g_gpu_vctx, g_gpu_vp, 1, TRUE, &cdst);
            ID3D11VideoContext_VideoProcessorSetStreamAlpha(g_gpu_vctx, g_gpu_vp, 1, TRUE, 1.0f);
            streams[1].Enable = TRUE;
            streams[1].pInputSurface = g_gpu_cur_view;
            scnt = 2;
        }
    }

    HRESULT hr = ID3D11VideoContext_VideoProcessorBlt(g_gpu_vctx, g_gpu_vp, g_gpu_out_view[slot], 0, scnt, streams);
    if (FAILED(hr)) return -1;

    IMFMediaBuffer *mb = NULL;
    hr = MFCreateDXGISurfaceBuffer(&IID_ID3D11Texture2D, (IUnknown *)g_gpu_out_tex[slot], 0, FALSE, &mb);
    if (FAILED(hr) || !mb) return -1;

    size_t nv12_sz = (size_t)g_enc_w * (size_t)g_enc_h * 3u / 2u;
    IMFMediaBuffer_SetCurrentLength(mb, (DWORD)nv12_sz);
    gc->mb = mb;
    return 0;
}

int32_t td_win_h264_enc_capture_and_encode(
    int32_t force_key,
    int32_t include_cursor,
    uint32_t bitrate_bps,
    uint8_t *out_buf,
    size_t out_cap,
    uint32_t *out_flags
) {
    if (!g_mft || !out_buf || out_cap < 1024u) return -1;
    if (out_flags) *out_flags = 0;

    if (g_gpu_enc_active) {
        if (g_td_d3d_dev_gen != g_gpu_dev_gen && td_win_dxgi_get_device() != NULL) {
            uint32_t rw = g_enc_w, rh = g_enc_h, rfps = g_enc_fps, rbr = g_enc_bitrate;
            release_mft_only();
            if (td_win_h264_enc_init(rw, rh, rfps, rbr) != 0) return -1;
        }
        if (g_gpu_enc_active) {
            GpuConvCtx gc = { NULL };
            int32_t grc = td_win_dxgi_read_gpu(on_dxgi_gpu_tex, &gc, force_key, include_cursor);
            if (grc == 0) return 0;
            if (grc > 0 && gc.mb) {
                int32_t enc = encode_nv12_buffer(gc.mb, force_key, bitrate_bps, out_buf, out_cap, out_flags);
                if (enc >= 0) {
                    if (out_flags) *out_flags |= 0x80u;
                    return enc;
                }
            }
            g_gpu_enc_active = 0;
        }
    }

    BgraConvCtx ctx = { g_enc_w, g_enc_h, NULL };
    int32_t rc = td_win_dxgi_read_bgra(on_bgra_frame, &ctx, force_key, include_cursor);
    if (rc == 0) return 0;
    if (rc < 0 || !ctx.mb) {
        // Fallback to GDI BitBlt capture when DXGI duplication is unavailable.
        ctx.mb = NULL;
        rc = td_win_gdi_read_bgra(on_bgra_frame, &ctx, include_cursor);
        if (rc <= 0 || !ctx.mb) return -99;
    }
    return encode_nv12_buffer(ctx.mb, force_key, bitrate_bps, out_buf, out_cap, out_flags);
}

#endif // _WIN32
