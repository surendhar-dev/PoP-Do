// Desktop entry point (handy for testing on your computer).
// Android starts from `run()` in lib.rs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    popdo_lib::run()
}
