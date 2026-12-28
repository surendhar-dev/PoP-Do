//! Tauri glue: exposes the functions in `store.rs` to the interface.

mod store;

use std::sync::{Mutex, MutexGuard};
use store::{Plan, Priority, Query, Sound, Store, Task, TaskInput, Theme, View};
use tauri::{AppHandle, Manager, State};

type Db = Mutex<Store>;

fn lock<'a>(db: &'a State<'_, Db>) -> Result<MutexGuard<'a, Store>, String> {
    db.lock().map_err(|_| "Storage is unavailable.".to_string())
}

#[tauri::command]
fn get_view(db: State<'_, Db>, query: Query) -> Result<View, String> {
    Ok(lock(&db)?.view(&query))
}

#[tauri::command]
fn save_task(db: State<'_, Db>, input: TaskInput) -> Result<Task, String> {
    lock(&db)?.save_task(input)
}

#[tauri::command]
fn set_done(db: State<'_, Db>, id: u64, done: bool) -> Result<(), String> {
    lock(&db)?.set_done(id, done)
}

#[tauri::command]
fn delete_task(db: State<'_, Db>, id: u64) -> Result<(), String> {
    lock(&db)?.delete_task(id)
}

#[tauri::command]
fn clear_completed(db: State<'_, Db>) -> Result<usize, String> {
    lock(&db)?.clear_completed()
}

#[tauri::command]
fn set_theme(db: State<'_, Db>, theme: Theme) -> Result<(), String> {
    lock(&db)?.set_theme(theme)
}

#[tauri::command]
fn get_plan(db: State<'_, Db>) -> Result<Plan, String> {
    Ok(lock(&db)?.plan())
}

#[tauri::command]
fn set_sound(db: State<'_, Db>, priority: Priority, sound: Sound) -> Result<(), String> {
    lock(&db)?.set_sound(priority, sound)
}

#[tauri::command]
fn set_ring_on_silent(db: State<'_, Db>, enabled: bool) -> Result<(), String> {
    lock(&db)?.set_ring_on_silent(enabled)
}

#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            // Private app storage on Android; no permissions needed.
            let path = app.path().app_data_dir()?.join("tasks.json");
            app.manage(Mutex::new(Store::open(path)?));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_view,
            save_task,
            set_done,
            delete_task,
            clear_completed,
            set_theme,
            get_plan,
            set_sound,
            set_ring_on_silent,
            app_version
        ])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
