// Embeds the Skali V5 icon into the Windows executable with zero external build dependencies.
fn main() {
    println!("cargo:rerun-if-changed=../../../../assets/logo/skali-icon.ico");

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    let manifest_dir = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let ico_path = manifest_dir
        .join("../../../../assets/logo/skali-icon.ico")
        .canonicalize()
        .unwrap_or_else(|_| manifest_dir.join("../../../../assets/logo/skali-icon.ico"));

    if !ico_path.exists() {
        return;
    }

    let out_dir = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let rc_path = out_dir.join("skali.rc");
    let res_path = out_dir.join("skali.res");

    // Escape backslashes for Windows RC syntax; strip verbatim `\\?\` prefix if present
    let ico_str = ico_path.to_string_lossy();
    let ico_clean = ico_str.strip_prefix(r"\\?\").unwrap_or(&ico_str);
    let ico_escaped = ico_clean.replace('\\', "\\\\");
    let version = std::env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "0.1.0".to_string());
    let rc_content = format!(
        "1 ICON \"{ico_escaped}\"\n\
         1 VERSIONINFO\n\
         BEGIN\n\
           BLOCK \"StringFileInfo\"\n\
           BEGIN\n\
             BLOCK \"040904B0\"\n\
             BEGIN\n\
               VALUE \"ProductName\", \"Skali\"\n\
               VALUE \"FileDescription\", \"Skali — Sovereign Video Publisher\"\n\
               VALUE \"ProductVersion\", \"{version}\"\n\
               VALUE \"LegalCopyright\", \"MIT License\"\n\
             END\n\
           END\n\
           BLOCK \"VarFileInfo\"\n\
           BEGIN\n\
             VALUE \"Translation\", 0x409, 1200\n\
           END\n\
         END\n"
    );

    if std::fs::write(&rc_path, rc_content).is_err() {
        return;
    }

    // Try MSVC rc.exe first (GitHub Actions windows-latest), then llvm-rc / windres
    let compiled = std::process::Command::new("rc.exe")
        .args(["/nologo", "/fo"])
        .arg(&res_path)
        .arg(&rc_path)
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
        || std::process::Command::new("windres")
            .arg(&rc_path)
            .args(["-O", "coff", "-o"])
            .arg(&res_path)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

    if compiled && res_path.exists() {
        println!(
            "cargo:rustc-link-arg-bin=skali-desktop={}",
            res_path.display()
        );
    }
}
