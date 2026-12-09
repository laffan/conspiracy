// No commands of its own: the app's Rust core calls the iOS side through
// run_mobile_plugin (src/browser.rs). JS only listens to its `state`
// event, through the built-in registerListener / removeListener.
const COMMANDS: &[&str] = &[];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).ios_path("ios").build();
}
