package dev.yee94.tandem

import java.io.Closeable
import java.nio.charset.StandardCharsets

class TandemSdkException(val code: String, message: String) : RuntimeException("$code: $message")

/**
 * High-level Kotlin wrapper for Tandem Embedded Network SDK.
 * Runs inside host app networking without Android VpnService or TUN devices.
 */
class TandemNetwork private constructor(private var handle: Long) : Closeable {
    companion object {
        fun initThread() {
            val rc = TandemNative.threadEnter()
            if (rc != 0) throw TandemSdkException("internal", "tandem_rt_thread_enter failed: $rc")
            val major = TandemNative.abiMajor()
            val caps = TandemNative.capabilities()
            if (major != TandemNative.ABI_MAJOR) {
                throw TandemSdkException("unsupported", "ABI major mismatch: expected ${TandemNative.ABI_MAJOR}, got $major")
            }
            if ((caps and TandemNative.CAP_BASE) != TandemNative.CAP_BASE) {
                throw TandemSdkException("unsupported", "Missing capabilities mask: 0x${caps.toString(16)}")
            }
        }

        fun open(configJson: String): TandemNetwork {
            val h = TandemNative.networkOpen(configJson.toByteArray(StandardCharsets.UTF_8))
            if (h == 0L) throw TandemSdkException("invalid_arg", "Failed to open Tandem embedded network")
            return TandemNetwork(h)
        }
    }

    fun op(reqJson: String): String {
        val h = handle
        if (h == 0L) throw TandemSdkException("cancelled", "Network handle closed")
        val out = TandemNative.networkOp(h, reqJson.toByteArray(StandardCharsets.UTF_8))
            ?: throw TandemSdkException("internal", "tandem_network_op returned null")
        return String(out, StandardCharsets.UTF_8)
    }

    override fun close() {
        val h = handle
        if (h == 0L) return
        handle = 0L
        TandemNative.networkClose(h)
    }
}
