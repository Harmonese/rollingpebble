#[tauri::command]
pub async fn save_lrc_file(
    window: tauri::WebviewWindow,
    text: String,
    filename: String,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("Unexpected window".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let selected = rfd::FileDialog::new()
            .set_parent(&window)
            .set_file_name(&filename)
            .add_filter("LRC", &["lrc"])
            .save_file();
        write_selected_file(selected.as_deref(), &text)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn write_selected_file(path: Option<&std::path::Path>, text: &str) -> Result<bool, String> {
    let Some(path) = path else {
        return Ok(false);
    };
    std::fs::write(path, text.as_bytes()).map_err(|error| error.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_does_not_save() {
        assert_eq!(write_selected_file(None, "lyrics"), Ok(false));
    }

    #[test]
    fn saves_exact_utf8_to_selected_path_and_reports_write_errors() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("rollingpebble-export-{unique}"));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("歌词.lrc");
        let text = "[ar:测试]\n[00:01.234]你好\n";
        assert_eq!(write_selected_file(Some(&path), text), Ok(true));
        assert_eq!(std::fs::read(&path).unwrap(), text.as_bytes());
        assert_eq!(write_selected_file(Some(&path), "replacement"), Ok(true));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "replacement");
        assert!(write_selected_file(Some(&root), text).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
