//! Safe Rust binding for Tandem Embedded Network SDK (`tandem.network/1`).
//! Links `libtandem_sdk` directly with `--rt-prefix tandem_rt` and zero VPN/TUN dependencies.

use std::ffi::CStr;
use std::os::raw::c_char;

pub const TANDEM_ABI_MAJOR: u32 = 1;
pub const TANDEM_CAP_BASE: u64 = 0x3f;
pub const TANDEM_CAP_ADAPTIVE_ROUTING: u64 = 0x40;
pub const TANDEM_CAP_RELAY_SET: u64 = 0x80;
pub const TANDEM_CAP_RELAY_CHAIN: u64 = 0x100;
pub const TANDEM_CAP_ALL: u64 = 0x1ff;
pub const TANDEM_OK: i32 = 0;
pub const TANDEM_ERR_BUFFER_TOO_SMALL: i32 = -2;
pub const TANDEM_ERR_INVALID_HANDLE: i32 = -3;

extern "C" {
    fn tandem_abi_major() -> u32;
    fn tandem_abi_minor() -> u32;
    fn tandem_capabilities() -> u64;
    fn tandem_rt_thread_enter() -> i32;
    fn tandem_rt_thread_leave();
    fn tandem_rt_last_trap_code() -> i32;
    fn tandem_rt_last_trap_msg() -> *const c_char;
    fn tandem_network_open(cfg_ptr: *const u8, cfg_len: usize, out_handle: *mut u64) -> i32;
    fn tandem_network_op(
        handle: u64,
        req_ptr: *const u8,
        req_len: usize,
        out_ptr: *mut u8,
        out_cap: usize,
        out_needed: *mut u64,
    ) -> i32;
    fn tandem_network_close(handle: u64) -> i32;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SdkError {
    Unsupported(String),
    Status(i32),
    Trap(i32, String),
}

fn check_trap() -> Result<(), SdkError> {
    let code = unsafe { tandem_rt_last_trap_code() };
    if code != 0 {
        let msg = unsafe {
            let p = tandem_rt_last_trap_msg();
            if p.is_null() {
                "trap".to_string()
            } else {
                CStr::from_ptr(p).to_string_lossy().into_owned()
            }
        };
        return Err(SdkError::Trap(code, msg));
    }
    Ok(())
}

pub fn init_thread() -> Result<(u32, u32, u64), SdkError> {
    let rc = unsafe { tandem_rt_thread_enter() };
    check_trap()?;
    if rc != 0 {
        return Err(SdkError::Status(rc));
    }
    let major = unsafe { tandem_abi_major() };
    let minor = unsafe { tandem_abi_minor() };
    let caps = unsafe { tandem_capabilities() };
    if major != TANDEM_ABI_MAJOR {
        return Err(SdkError::Unsupported(format!(
            "ABI major mismatch: expected {}, got {}",
            TANDEM_ABI_MAJOR, major
        )));
    }
    if (caps & TANDEM_CAP_BASE) != TANDEM_CAP_BASE {
        return Err(SdkError::Unsupported(format!(
            "Missing capabilities: 0x{:x}",
            caps
        )));
    }
    Ok((major, minor, caps))
}

pub fn leave_thread() {
    unsafe { tandem_rt_thread_leave() };
}

pub struct EmbeddedNetwork {
    handle: u64,
}

impl EmbeddedNetwork {
    pub fn open(config_json: &str) -> Result<Self, SdkError> {
        let mut h: u64 = 0;
        let b = config_json.as_bytes();
        let rc = unsafe { tandem_network_open(b.as_ptr(), b.len(), &mut h) };
        check_trap()?;
        if rc != TANDEM_OK || h == 0 {
            return Err(SdkError::Status(rc));
        }
        Ok(Self { handle: h })
    }

    pub fn op(&self, req_json: &str) -> Result<String, SdkError> {
        let b = req_json.as_bytes();
        let mut out = vec![0u8; 4096];
        let mut needed: u64 = 0;
        let mut rc = unsafe {
            tandem_network_op(
                self.handle,
                b.as_ptr(),
                b.len(),
                out.as_mut_ptr(),
                out.len(),
                &mut needed,
            )
        };
        check_trap()?;
        if rc == TANDEM_ERR_BUFFER_TOO_SMALL {
            out.resize(needed as usize, 0);
            rc = unsafe {
                tandem_network_op(
                    self.handle,
                    b.as_ptr(),
                    b.len(),
                    out.as_mut_ptr(),
                    out.len(),
                    &mut needed,
                )
            };
            check_trap()?;
        }
        if rc != TANDEM_OK {
            return Err(SdkError::Status(rc));
        }
        out.truncate(needed as usize);
        String::from_utf8(out).map_err(|_| SdkError::Status(-16))
    }

    pub fn close(&mut self) -> i32 {
        if self.handle == 0 {
            return TANDEM_ERR_INVALID_HANDLE;
        }
        let h = self.handle;
        self.handle = 0;
        unsafe { tandem_network_close(h) }
    }
}

impl Drop for EmbeddedNetwork {
    fn drop(&mut self) {
        if self.handle != 0 {
            let _ = self.close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rust_binding_abi_and_selection_work() {
        let (major, minor, caps) = init_thread().expect("init_thread");
        assert_eq!(major, 1);
        assert_eq!(minor, 1);
        assert_eq!(caps & TANDEM_CAP_ALL, TANDEM_CAP_ALL);

        let mut net = EmbeddedNetwork::open(
            r#"{"appId":"yuri","issuerId":"iss1","deviceId":"dev1","instanceId":"rust-inst-1"}"#,
        )
        .expect("open");
        let info = net.op(r#"{"op":"info"}"#).expect("info");
        assert!(info.contains("\"instanceId\":\"rust-inst-1\""));

        let sel = net.op(r#"{"op":"select","eligible":[],"nowMs":1000}"#).expect("select");
        assert!(sel.contains("\"error\":\"unavailable\""));
        let rank = net.op(r#"{"op":"rank","goal":"interactive","current":{"rttMs":100},"candidate":{"rttMs":80},"streak":2,"nowMs":30000}"#).expect("rank");
        assert!(rank.contains("\"promote\":true"));

        assert_eq!(net.close(), TANDEM_OK);
        assert_eq!(net.close(), TANDEM_ERR_INVALID_HANDLE);
        leave_thread();
    }
}
