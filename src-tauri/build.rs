fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/pet_zoom.m");
        println!("cargo:rerun-if-changed=src/follow_hotkey.c");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=WebKit");
        println!("cargo:rustc-link-lib=framework=Carbon");
        cc::Build::new().file("src/pet_zoom.m").flag("-fobjc-arc").compile("deskpet_zoom");
        cc::Build::new().file("src/follow_hotkey.c").compile("deskpet_follow_hotkey");
    }
    tauri_build::build()
}
