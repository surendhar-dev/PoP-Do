//! All task logic and storage. Nothing in here depends on Tauri,
//! so it can be unit tested with plain `cargo test`.

use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs, io,
    io::Write,
    path::{Path, PathBuf},
};

const MAX_TITLE: usize = 120;
const MAX_DETAILS: usize = 2000;
/// Number of card colours defined in styles.css (.c0 to .c5).
const CARD_COLORS: u64 = 6;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Priority {
    Low,
    #[default]
    Medium,
    High,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    #[default]
    Light,
    Dark,
}

/// The reminder sound for one priority.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sound {
    /// "soft", "bright", "urgent" (built in) or "custom" (the user's MP3).
    pub key: String,
    /// File name of a custom sound.
    #[serde(default)]
    pub name: String,
    /// Where Android keeps the app's copy of a custom sound.
    #[serde(default)]
    pub uri: String,
}

impl Sound {
    fn built_in(key: &str) -> Self {
        Self { key: key.into(), name: String::new(), uri: String::new() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sounds {
    pub low: Sound,
    pub medium: Sound,
    pub high: Sound,
    /// Play reminders at alarm volume, so vibrate or silent mode doesn't mute them.
    #[serde(default)]
    pub ring_on_silent: bool,
}

impl Default for Sounds {
    fn default() -> Self {
        Self {
            low: Sound::built_in("soft"),
            medium: Sound::built_in("bright"),
            high: Sound::built_in("urgent"),
            ring_on_silent: false,
        }
    }
}

/// Tasks without a time are reminded at this time on their due date.
const DEFAULT_REMINDER_TIME: &str = "09:00";

#[derive(Debug, Serialize)]
pub struct Reminder {
    pub id: u64,
    pub title: String,
    pub date: String,
    pub time: String,
    pub priority: Priority,
}

/// Everything Android needs to schedule notifications.
#[derive(Debug, Serialize)]
pub struct Plan {
    pub sounds: Sounds,
    pub reminders: Vec<Reminder>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: u64,
    pub title: String,
    #[serde(default)]
    pub details: String,
    /// "YYYY-MM-DD"
    pub due_date: String,
    /// "HH:MM" (24 hour), or empty for "any time"
    #[serde(default)]
    pub due_time: String,
    #[serde(default)]
    pub priority: Priority,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub color: u8,
}

/// What the create/edit form sends.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskInput {
    pub id: Option<u64>,
    pub title: String,
    #[serde(default)]
    pub details: String,
    pub due_date: String,
    #[serde(default)]
    pub due_time: String,
    #[serde(default)]
    pub priority: Priority,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Data {
    pub next_id: u64,
    pub theme: Theme,
    pub sounds: Sounds,
    pub tasks: Vec<Task>,
}

/// Which tasks the screens are asking for.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    /// Day selected on the Home screen.
    pub date: String,
    /// true = "Done" tab on the Tasks screen.
    pub done_tab: bool,
    pub search: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub theme: Theme,
    pub sounds: Sounds,
    /// Tasks due on the selected day: open ones first, then by time.
    pub day: Vec<Task>,
    /// Tasks for the current Active/Done tab, filtered by the search text.
    pub list: Vec<Task>,
    pub active_count: usize,
    pub done_count: usize,
    /// Dates that still have open tasks (shown as dots on the date chips).
    pub busy_dates: BTreeSet<String>,
}

pub struct Store {
    path: PathBuf,
    data: Data,
}

impl Store {
    /// Loads saved data. A missing file means a first launch. A damaged file is
    /// renamed (not deleted) so it can still be recovered.
    pub fn open(path: PathBuf) -> io::Result<Self> {
        let data = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(data) => data,
                Err(_) => {
                    fs::rename(&path, path.with_extension("corrupt.json"))?;
                    Data::default()
                }
            },
            Err(e) if e.kind() == io::ErrorKind::NotFound => Data::default(),
            Err(e) => return Err(e),
        };
        Ok(Self { path, data })
    }

    pub fn view(&self, query: &Query) -> View {
        let needle = query.search.trim().to_lowercase();

        let mut day: Vec<Task> = self
            .data
            .tasks
            .iter()
            .filter(|t| t.due_date == query.date)
            .cloned()
            .collect();
        day.sort_by_key(|t| (t.done, sort_key(t)));

        let mut list: Vec<Task> = self
            .data
            .tasks
            .iter()
            .filter(|t| t.done == query.done_tab)
            .filter(|t| {
                needle.is_empty()
                    || t.title.to_lowercase().contains(&needle)
                    || t.details.to_lowercase().contains(&needle)
            })
            .cloned()
            .collect();
        list.sort_by_key(sort_key);
        if query.done_tab {
            list.reverse(); // most recent first
        }

        let done_count = self.data.tasks.iter().filter(|t| t.done).count();
        View {
            theme: self.data.theme,
            sounds: self.data.sounds.clone(),
            day,
            list,
            active_count: self.data.tasks.len() - done_count,
            done_count,
            busy_dates: self
                .data
                .tasks
                .iter()
                .filter(|t| !t.done)
                .map(|t| t.due_date.clone())
                .collect(),
        }
    }

    /// One reminder per unfinished task. Android skips the ones already past.
    pub fn plan(&self) -> Plan {
        Plan {
            sounds: self.data.sounds.clone(),
            reminders: self
                .data
                .tasks
                .iter()
                .filter(|t| !t.done)
                .map(|t| Reminder {
                    id: t.id,
                    title: t.title.clone(),
                    date: t.due_date.clone(),
                    time: if t.due_time.is_empty() {
                        DEFAULT_REMINDER_TIME.into()
                    } else {
                        t.due_time.clone()
                    },
                    priority: t.priority,
                })
                .collect(),
        }
    }

    pub fn set_sound(&mut self, priority: Priority, sound: Sound) -> Result<(), String> {
        match sound.key.as_str() {
            "soft" | "bright" | "urgent" => {}
            "custom" if !sound.uri.is_empty() => {}
            _ => return Err("Choose a sound.".into()),
        }
        self.change(|data| {
            let slot = match priority {
                Priority::Low => &mut data.sounds.low,
                Priority::Medium => &mut data.sounds.medium,
                Priority::High => &mut data.sounds.high,
            };
            *slot = sound;
            Ok(())
        })
    }

    pub fn set_ring_on_silent(&mut self, enabled: bool) -> Result<(), String> {
        self.change(|data| {
            data.sounds.ring_on_silent = enabled;
            Ok(())
        })
    }

    /// Creates a task (no id) or updates an existing one.
    pub fn save_task(&mut self, input: TaskInput) -> Result<Task, String> {
        let title = input.title.trim().to_string();
        let details = input.details.trim().to_string();
        if title.is_empty() {
            return Err("Give your task a title.".into());
        }
        if title.chars().count() > MAX_TITLE {
            return Err(format!("Keep the title under {MAX_TITLE} characters."));
        }
        if details.chars().count() > MAX_DETAILS {
            return Err(format!("Keep the details under {MAX_DETAILS} characters."));
        }
        if !valid_date(&input.due_date) {
            return Err("Pick a due date.".into());
        }
        if !input.due_time.is_empty() && !valid_time(&input.due_time) {
            return Err("That time doesn't look right.".into());
        }

        self.change(|data| {
            let task = match input.id {
                Some(id) => {
                    let task = find(data, id)?;
                    task.title = title;
                    task.details = details;
                    task.due_date = input.due_date;
                    task.due_time = input.due_time;
                    task.priority = input.priority;
                    task.clone()
                }
                None => {
                    data.next_id += 1;
                    let task = Task {
                        id: data.next_id,
                        title,
                        details,
                        due_date: input.due_date,
                        due_time: input.due_time,
                        priority: input.priority,
                        done: false,
                        color: ((data.next_id - 1) % CARD_COLORS) as u8,
                    };
                    data.tasks.push(task.clone());
                    task
                }
            };
            Ok(task)
        })
    }

    pub fn set_done(&mut self, id: u64, done: bool) -> Result<(), String> {
        self.change(|data| {
            find(data, id)?.done = done;
            Ok(())
        })
    }

    pub fn delete_task(&mut self, id: u64) -> Result<(), String> {
        self.change(|data| {
            find(data, id)?;
            data.tasks.retain(|t| t.id != id);
            Ok(())
        })
    }

    /// Returns how many tasks were removed.
    pub fn clear_completed(&mut self) -> Result<usize, String> {
        self.change(|data| {
            let before = data.tasks.len();
            data.tasks.retain(|t| !t.done);
            Ok(before - data.tasks.len())
        })
    }

    pub fn set_theme(&mut self, theme: Theme) -> Result<(), String> {
        self.change(|data| {
            data.theme = theme;
            Ok(())
        })
    }

    /// Applies an edit to a copy, writes it to disk, and only then keeps it.
    /// If saving fails, memory and disk stay in agreement.
    fn change<T>(
        &mut self,
        edit: impl FnOnce(&mut Data) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut next = self.data.clone();
        let result = edit(&mut next)?;
        write_atomic(&self.path, &next).map_err(|e| format!("Couldn't save: {e}"))?;
        self.data = next;
        Ok(result)
    }
}

/// Write to a temporary file, then rename it over the real one, so that closing
/// the app mid-save can't leave a half-written file.
fn write_atomic(path: &Path, data: &Data) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    let mut file = fs::File::create(&tmp)?;
    file.write_all(&serde_json::to_vec(data)?)?;
    file.sync_all()?;
    fs::rename(tmp, path)
}

fn find(data: &mut Data, id: u64) -> Result<&mut Task, String> {
    data.tasks
        .iter_mut()
        .find(|t| t.id == id)
        .ok_or_else(|| "That task no longer exists.".to_string())
}

/// Date, then time (tasks without a time go last), then priority (High first).
fn sort_key(t: &Task) -> (String, String, u8, u64) {
    let time = if t.due_time.is_empty() {
        "99:99".to_string()
    } else {
        t.due_time.clone()
    };
    let rank = match t.priority {
        Priority::High => 0,
        Priority::Medium => 1,
        Priority::Low => 2,
    };
    (t.due_date.clone(), time, rank, t.id)
}

/// Parses exactly `len` ASCII digits.
fn number(s: &str, len: usize) -> Option<u32> {
    if s.len() != len || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

fn valid_date(s: &str) -> bool {
    let parts: Vec<&str> = s.split('-').collect();
    let [y, m, d] = parts[..] else { return false };
    let (Some(y), Some(m), Some(d)) = (number(y, 4), number(m, 2), number(d, 2)) else {
        return false;
    };
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    let days = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=days).contains(&d)
}

fn valid_time(s: &str) -> bool {
    matches!(
        s.split_once(':').map(|(h, m)| (number(h, 2), number(m, 2))),
        Some((Some(0..=23), Some(0..=59)))
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("popdo-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir.join("tasks.json")
    }

    fn input(title: &str, date: &str, time: &str) -> TaskInput {
        TaskInput {
            id: None,
            title: title.into(),
            details: String::new(),
            due_date: date.into(),
            due_time: time.into(),
            priority: Priority::Medium,
        }
    }

    fn on(date: &str) -> Query {
        Query {
            date: date.into(),
            ..Query::default()
        }
    }

    #[test]
    fn tasks_and_theme_survive_a_restart() {
        let path = temp_path("restart");
        let mut store = Store::open(path.clone()).unwrap();
        store.save_task(input("Water plants", "2026-12-27", "09:00")).unwrap();
        store.set_theme(Theme::Dark).unwrap();
        drop(store);

        let view = Store::open(path).unwrap().view(&on("2026-12-27"));
        assert_eq!(view.day[0].title, "Water plants");
        assert_eq!(view.theme, Theme::Dark);
    }

    #[test]
    fn add_edit_complete_delete() {
        let mut store = Store::open(temp_path("crud")).unwrap();
        let task = store.save_task(input("Draft", "2026-12-27", "")).unwrap();

        let mut edit = input("  Final  ", "2026-12-28", "18:30");
        edit.id = Some(task.id);
        assert_eq!(store.save_task(edit).unwrap().title, "Final");

        store.set_done(task.id, true).unwrap();
        assert_eq!(store.view(&on("2026-12-28")).done_count, 1);
        store.set_done(task.id, false).unwrap();
        assert_eq!(store.view(&on("2026-12-28")).active_count, 1);

        store.delete_task(task.id).unwrap();
        assert_eq!(store.view(&on("2026-12-28")).active_count, 0);
        assert!(store.delete_task(task.id).is_err());
    }

    #[test]
    fn rejects_bad_input() {
        let mut store = Store::open(temp_path("bad")).unwrap();
        assert!(store.save_task(input("   ", "2026-12-27", "")).is_err());
        assert!(store.save_task(input("x", "2026-02-29", "")).is_err());
        assert!(store.save_task(input("x", "", "")).is_err());
        assert!(store.save_task(input("x", "2026-12-27", "24:00")).is_err());
        assert!(store.save_task(input(&"a".repeat(121), "2026-12-27", "")).is_err());
        assert!(store.save_task(input("leap", "2028-02-29", "23:59")).is_ok());
    }

    #[test]
    fn sorting_search_and_clear() {
        let mut store = Store::open(temp_path("sort")).unwrap();
        store.save_task(input("No time", "2026-12-27", "")).unwrap();
        store.save_task(input("Late", "2026-12-27", "20:00")).unwrap();
        let early = store.save_task(input("Early", "2026-12-27", "07:00")).unwrap();

        let titles = |v: &[Task]| v.iter().map(|t| t.title.clone()).collect::<Vec<_>>();
        assert_eq!(titles(&store.view(&on("2026-12-27")).day), ["Early", "Late", "No time"]);

        store.set_done(early.id, true).unwrap();
        assert_eq!(titles(&store.view(&on("2026-12-27")).day), ["Late", "No time", "Early"]);

        let mut query = on("2026-12-27");
        query.search = "LAT".into();
        assert_eq!(titles(&store.view(&query).list), ["Late"]);

        assert_eq!(store.clear_completed().unwrap(), 1);
        assert_eq!(store.view(&on("2026-12-27")).day.len(), 2);
    }

    #[test]
    fn reminders_skip_done_tasks_and_default_to_nine() {
        let mut store = Store::open(temp_path("remind")).unwrap();
        store.save_task(input("Untimed", "2026-12-28", "")).unwrap();
        let done = store.save_task(input("Done", "2026-12-28", "10:00")).unwrap();
        store.set_done(done.id, true).unwrap();

        let plan = store.plan();
        assert_eq!(plan.reminders.len(), 1);
        assert_eq!(plan.reminders[0].time, "09:00");
    }

    #[test]
    fn sounds_are_saved_and_checked() {
        let path = temp_path("sounds");
        let mut store = Store::open(path.clone()).unwrap();
        assert_eq!(store.plan().sounds.high.key, "urgent");
        assert!(store.set_sound(Priority::Low, Sound::built_in("custom")).is_err());
        assert!(store.set_sound(Priority::Low, Sound::built_in("nope")).is_err());
        store.set_sound(Priority::Low, Sound::built_in("urgent")).unwrap();
        store.set_ring_on_silent(true).unwrap();
        let saved = Store::open(path).unwrap().plan().sounds;
        assert_eq!(saved.low.key, "urgent");
        assert!(saved.ring_on_silent);
    }

    #[test]
    fn data_from_version_1_still_loads() {
        let path = temp_path("v1");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, br#"{"nextId":1,"theme":"dark","tasks":[{"id":1,"title":"Old","dueDate":"2026-12-27"}]}"#).unwrap();

        let store = Store::open(path).unwrap();
        assert_eq!(store.plan().reminders.len(), 1);
        assert_eq!(store.plan().sounds.medium.key, "bright");
    }

    #[test]
    fn damaged_file_is_kept_aside() {
        let path = temp_path("corrupt");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"{ not json").unwrap();

        let store = Store::open(path.clone()).unwrap();
        assert_eq!(store.view(&Query::default()).active_count, 0);
        assert!(path.with_extension("corrupt.json").exists());
    }
}
