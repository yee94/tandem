fn main() {
    let (major, minor, caps) = tandem_sdk::init_thread().expect("ABI handshake");
    println!("Tandem SDK Rust binding v{}.{} caps=0x{:x}", major, minor, caps);
    let net = tandem_sdk::EmbeddedNetwork::open(
        r#"{"appId":"yuri","issuerId":"iss1","deviceId":"dev1","instanceId":"rust-example"}"#,
    )
    .expect("open network");
    println!("info: {}", net.op(r#"{"op":"info"}"#).expect("info"));
    drop(net);
    tandem_sdk::leave_thread();
}
