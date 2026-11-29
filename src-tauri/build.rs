fn main() {
    // The build number of a release (GitHub's run id): a version republished
    // with fixes keeps its number, and the updater tells it apart by this.
    println!("cargo:rerun-if-env-changed=PYX_BUILD");
    tauri_build::build()
}
