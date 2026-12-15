use serde_json::{json, Value};
use std::{
    env,
    io::{BufRead, BufReader, Read},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, WebviewWindow};

static SEQUENCE: AtomicU64 = AtomicU64::new(0);
const OUTPUT_LIMIT: u64 = 64 * 1024;
static CONTROL: Mutex<()> = Mutex::new(());

fn control_args(action: &str, value: Option<f64>, duration: f64) -> Result<Vec<String>, ()> {
    match action {
        "play" => Ok(vec!["send".into(), "0".into()]),
        "pause" => Ok(vec!["send".into(), "1".into()]),
        "seek" if value.is_some_and(|v| v.is_finite() && v >= 0.0 && v <= duration) => Ok(vec![
            "seek".into(),
            ((value.unwrap() * 1e6).round() as u64).to_string(),
        ]),
        "rate" if value.is_some_and(|v| v.is_finite() && (1.0 / 3.0..=3.0).contains(&v)) => {
            let rate = value.unwrap();
            let command = if rate.fract() == 0.0 { "speed" } else { "rate" };
            Ok(vec![command.into(), rate.to_string()])
        }
        _ => Err(()),
    }
}

#[derive(Default)]
pub struct Listener(Mutex<Option<(u32, Child)>>);

impl Listener {
    pub fn stop(&self, generation: Option<u32>) {
        let Ok(mut active) = self.0.lock() else {
            return;
        };
        if active
            .as_ref()
            .is_some_and(|(current, _)| generation.is_none_or(|value| value == *current))
        {
            if let Some((_, mut child)) = active.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

fn adapter(window: &WebviewWindow) -> Option<Command> {
    if env::var("ROLLINGPEBBLE_EXTERNAL_PLAYER").as_deref() == Ok("0") {
        return None;
    }
    let resources = window.path().resource_dir().ok()?;
    let script = resources.join("mediaremote/mediaremote-adapter.pl");
    let framework = resources
        .parent()?
        .join("Frameworks/MediaRemoteAdapter.framework");
    if !script.is_file() || !framework.is_dir() {
        return None;
    }
    let mut command = Command::new("/usr/bin/perl");
    command
        .env_clear()
        .arg(script)
        .arg(framework)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    Some(command)
}

fn snapshot(data: &Value, now: f64) -> Option<Value> {
    let player = data["bundleIdentifier"].as_str()?.trim();
    let title = data["title"].as_str()?.trim();
    let artist = data["artist"].as_str().unwrap_or("");
    let album = data["album"].as_str().unwrap_or("");
    let duration = data["durationMicros"].as_f64()? / 1e6;
    let elapsed = data["elapsedTimeMicros"].as_f64()? / 1e6;
    let timestamp = data["timestampEpochMicros"].as_f64()? / 1e6;
    let playing = data["playing"].as_bool()?;
    let rate = data["playbackRate"].as_f64()?;
    let age = now - timestamp;
    let netease = player == "com.netease.163music";
    if player.is_empty()
        || title.is_empty()
        || duration <= 0.0
        || !(0.0..=duration).contains(&elapsed)
        || timestamp <= 0.0
        || age < -0.5
        || rate < 0.0
        || (playing && rate == 0.0)
        || (netease && !playing && rate != 0.0)
    {
        return None;
    }
    let identity = if netease {
        duration.to_string()
    } else {
        ["uniqueIdentifier", "contentItemIdentifier"]
            .iter()
            .find_map(|key| data[key].as_str().filter(|value| !value.is_empty()))?
            .to_owned()
    };
    let position = elapsed + if playing { age.max(0.0) * rate } else { 0.0 };
    // NetEase may retain a 1x system anchor while its own UI plays more slowly.
    // Preserve valid raw anchors so the host's manual calibration can still work.
    if position > duration + 1.0 && !netease {
        return None;
    }
    Some(
        json!({"player": player, "title": title, "artist": artist, "album": album, "track": [identity.as_str(), title, artist, album],
        "duration": duration, "position": position.min(duration), "playing": playing, "rate": rate,
        "sourcePosition": elapsed, "sourceTimestamp": timestamp * 1000.0}),
    )
}

fn envelope(data: &Value, generation: u32) -> Value {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64();
    json!({"generation": generation, "sequence": SEQUENCE.fetch_add(1, Ordering::Relaxed),
        "sampledAt": now * 1000.0, "snapshot": snapshot(data, now)})
}

fn query(mut command: Command) -> Option<Value> {
    let mut child = command
        .args(["get", "--micros", "--no-artwork"])
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.take(OUTPUT_LIMIT).read_to_end(&mut bytes).ok()?;
        serde_json::from_slice(&bytes).ok()
    });
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return reader.join().ok().flatten(),
            Ok(Some(_)) => return None,
            Ok(None) if started.elapsed() < Duration::from_millis(800) => {
                thread::sleep(Duration::from_millis(10))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

#[tauri::command]
pub async fn external_player(
    window: WebviewWindow,
    action: String,
    generation: u32,
    value: Option<f64>,
    expected: Option<Value>,
) -> Result<Value, ()> {
    if window.label() != "main" {
        return Err(());
    }
    let command = adapter(&window);
    match action.as_str() {
        "play" | "pause" | "seek" | "rate" => tauri::async_runtime::spawn_blocking(move || {
            let _guard = CONTROL.lock().map_err(|_| ())?;
            let listener = window.state::<Listener>();
            if !listener
                .0
                .lock()
                .map_err(|_| ())?
                .as_ref()
                .is_some_and(|(g, _)| *g == generation)
            {
                return Err(());
            }
            let sample = query(adapter(&window).ok_or(())?).ok_or(())?;
            let sample = envelope(&sample, generation);
            let track = &sample["snapshot"];
            if track.is_null()
                || expected.as_ref() != Some(&json!([track["player"], track["track"]]))
            {
                return Err(());
            }
            let args = control_args(&action, value, track["duration"].as_f64().ok_or(())?)?;
            if action == "rate" && track["player"] == "com.netease.163music" {
                return Err(());
            }
            let active = listener.0.lock().map_err(|_| ())?;
            if !active.as_ref().is_some_and(|(g, _)| *g == generation) {
                return Err(());
            }
            let mut child = adapter(&window)
                .ok_or(())?
                .args(args)
                .spawn()
                .map_err(|_| ())?;
            drop(active);
            let start = Instant::now();
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        return if status.success() {
                            Ok(Value::Null)
                        } else {
                            Err(())
                        }
                    }
                    Ok(None) if start.elapsed() < Duration::from_millis(800) => {
                        thread::sleep(Duration::from_millis(10))
                    }
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err(());
                    }
                }
            }
        })
        .await
        .map_err(|_| ())?,
        "available" => Ok(json!(command.is_some())),
        "stop" => {
            window.state::<Listener>().stop(Some(generation));
            Ok(Value::Null)
        }
        "sample" => {
            let command = command.ok_or(())?;
            tauri::async_runtime::spawn_blocking(move || {
                query(command)
                    .map(|data| envelope(&data, generation))
                    .ok_or(())
            })
            .await
            .map_err(|_| ())?
        }
        "start" => {
            let mut command = command.ok_or(())?;
            let listener = window.state::<Listener>();
            let mut active = listener.0.lock().map_err(|_| ())?;
            if let Some((current, _)) = active.as_ref() {
                if *current >= generation {
                    return Err(());
                }
                if let Some((_, mut child)) = active.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
            let mut child = command
                .args(["stream", "--micros", "--no-artwork", "--no-diff"])
                .spawn()
                .map_err(|_| ())?;
            let stdout = child.stdout.take().ok_or(())?;
            *active = Some((generation, child));
            drop(active);
            thread::spawn(move || {
                let mut reader = BufReader::new(stdout);
                loop {
                    let mut line = String::new();
                    if reader
                        .by_ref()
                        .take(OUTPUT_LIMIT)
                        .read_line(&mut line)
                        .unwrap_or(0)
                        == 0
                        || !line.ends_with('\n')
                    {
                        break;
                    }
                    if let Ok(data) = serde_json::from_str::<Value>(&line) {
                        let message = envelope(&data["payload"], generation);
                        if window.eval(format!("window.dispatchEvent(new CustomEvent('rollingpebble:external-player',{{detail:{message}}}))")).is_err() {
                            break;
                        }
                    }
                }
                window.state::<Listener>().stop(Some(generation));
            });
            Ok(Value::Null)
        }
        _ => Err(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn control_parameters_are_bounded() {
        assert_eq!(
            control_args("seek", Some(1.234), 10.0).unwrap(),
            ["seek", "1234000"]
        );
        for value in [f64::NAN, f64::INFINITY, -1.0, 11.0] {
            assert!(control_args("seek", Some(value), 10.0).is_err());
        }
        assert!(control_args("rate", Some(4.0), 10.0).is_err());
        assert!(control_args("arbitrary", None, 10.0).is_err());
    }

    #[test]
    fn fractional_rates_use_the_parameterized_command() {
        for rate in [0.5, 0.75, 1.25, 1.5, 2.75, 1.0 / 3.0] {
            assert_eq!(
                control_args("rate", Some(rate), 10.0).unwrap(),
                ["rate".to_owned(), rate.to_string()]
            );
        }
        for rate in [1.0, 2.0, 3.0] {
            assert_eq!(
                control_args("rate", Some(rate), 10.0).unwrap(),
                ["speed".to_owned(), rate.to_string()]
            );
        }
        for rate in [
            f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
            0.0,
            -1.0,
            0.3,
            3.1,
        ] {
            assert!(control_args("rate", Some(rate), 10.0).is_err());
        }
    }

    #[test]
    fn netease_uses_metadata_identity_after_seek_and_freezes_on_pause() {
        let mut sample = json!({
            "bundleIdentifier": "com.netease.163music", "title": "Song", "artist": "Artist",
            "durationMicros": 200000000, "elapsedTimeMicros": 10000000, "timestampEpochMicros": 100000000,
            "playing": true, "playbackRate": 1, "contentItemIdentifier": "before"
        });
        let playing = snapshot(&sample, 102.0).unwrap();
        assert_eq!(playing["position"], 12.0);
        assert_eq!(playing["sourcePosition"], 10.0);
        assert_eq!(playing["sourceTimestamp"], 100000.0);
        sample["playbackRate"] = json!(1.5);
        let faster = snapshot(&sample, 102.0).unwrap();
        assert_eq!(faster["rate"], 1.5);
        assert_eq!(faster["position"], 13.0);
        let old_anchor = snapshot(&sample, 300.0).unwrap();
        assert_eq!(old_anchor["sourcePosition"], 10.0);
        assert_eq!(old_anchor["position"], 200.0);
        sample["contentItemIdentifier"] = json!("after");
        sample["elapsedTimeMicros"] = json!(70000000);
        sample["playing"] = json!(false);
        assert!(snapshot(&sample, 102.0).is_none());
        sample["playbackRate"] = json!(0);
        let paused = snapshot(&sample, 110.0).unwrap();
        assert_eq!(paused["track"], playing["track"]);
        assert_eq!(paused["position"], 70.0);
        sample["title"] = json!("New song");
        assert_ne!(snapshot(&sample, 110.0).unwrap()["track"], playing["track"]);
        sample["timestampEpochMicros"] = Value::Null;
        assert!(snapshot(&sample, 110.0).is_none());
    }
}
