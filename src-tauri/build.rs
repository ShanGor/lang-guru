fn main() {
    println!("cargo:rerun-if-changed=ca.pem");
    let cert = std::fs::read("ca.pem").unwrap_or_default();
    assert!(!String::from_utf8_lossy(&cert).contains("PRIVATE KEY"));
    std::fs::write(
        std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("ca.pem"),
        cert,
    )
    .unwrap();
    tauri_build::build()
}
