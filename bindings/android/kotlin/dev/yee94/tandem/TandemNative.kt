package dev.yee94.tandem

/**
 * Low-level JNI declarations for Tandem Embedded Network SDK (tandem.network/1).
 * Strictly isolated from VpnService / TUN — requires only ordinary INTERNET permission.
 */
object TandemNative {
    init {
        System.loadLibrary("tandem_sdk")
        System.loadLibrary("tandem_jni")
    }

    const val ABI_MAJOR: Int = 1
    const val CAP_BASE: Long = 0x3FL
    const val CAP_ADAPTIVE_ROUTING: Long = 0x40L
    const val CAP_RELAY_SET: Long = 0x80L
    const val CAP_RELAY_CHAIN: Long = 0x100L
    const val CAP_ALL: Long = 0x1FFL

    @JvmStatic external fun threadEnter(): Int
    @JvmStatic external fun threadLeave()
    @JvmStatic external fun abiMajor(): Int
    @JvmStatic external fun capabilities(): Long
    @JvmStatic external fun networkOpen(configUtf8: ByteArray): Long
    @JvmStatic external fun networkOp(handle: Long, reqUtf8: ByteArray): ByteArray?
    @JvmStatic external fun networkClose(handle: Long): Int
}
