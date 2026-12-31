fn main() {
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").unwrap();
    let lib_dir = std::path::Path::new(&manifest_dir).join("../../build");
    let canonical = lib_dir.canonicalize().unwrap_or(lib_dir);
    println!("cargo:rustc-link-search=native={}", canonical.display());
    println!("cargo:rustc-link-lib=dylib=tandem_sdk");
    println!("cargo:rustc-link-arg=-Wl,-rpath,{}", canonical.display());
}
