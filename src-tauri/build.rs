fn main() {
    // swift-rs (used by Tauri's iOS plugins) hardcodes a clang version in
    // the library search path, which may not match the installed Xcode.
    // Resolve the real one so the linker finds clang_rt.ios (from Hush).
    if std::env::var("TARGET").unwrap_or_default().contains("apple-ios") {
        if let Ok(output) = std::process::Command::new("clang").arg("--print-resource-dir").output() {
            let dir = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !dir.is_empty() {
                println!("cargo:rustc-link-search=native={}/lib/darwin", dir);
            }
        }
    }
    tauri_build::build()
}
