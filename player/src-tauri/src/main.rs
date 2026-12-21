// No console window behind the app on Windows release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! SurfArr Player: the window. Everything that talks to the network is in
//! `surfarr-player-core`; this file hands it to the interface in `../ui`.

use serde::Serialize;
use std::time::Duration;
use surfarr_player_core::{addr, hdhr, relay::Relay};
use tauri::State;

struct AppState {
    relay: Relay,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TunerInfo {
    device_id: String,
    base_url: String,
    tuner_count: u8,
    address: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Connection {
    /// The tuner's own address, for showing.
    base_url: String,
    /// What the window puts in front of tuner paths to reach it.
    relay_url: String,
}

/// Looks for tuners on the network. Takes a couple of seconds.
#[tauri::command]
async fn discover() -> Vec<TunerInfo> {
    let found = tauri::async_runtime::spawn_blocking(|| hdhr::discover(Duration::from_millis(1800), &[]))
        .await
        .unwrap_or_default();
    found
        .into_iter()
        .map(|t| TunerInfo { device_id: t.device_id, base_url: t.base_url, tuner_count: t.tuner_count, address: t.address })
        .collect()
}

/// Points the relay at a tuner. `address` is what was found or typed.
#[tauri::command]
fn connect(state: State<'_, AppState>, address: String) -> Result<Connection, String> {
    let base = addr::parse_base(&address)
        .ok_or_else(|| "That doesn't look like a tuner address. Try something like 192.168.1.50:5004".to_string())?;
    let base_url = base.url();
    state.relay.set_target(base);
    Ok(Connection { base_url, relay_url: state.relay.base_url() })
}

#[tauri::command]
fn set_fullscreen(window: tauri::WebviewWindow, on: bool) -> Result<(), String> {
    window.set_fullscreen(on).map_err(|e| e.to_string())
}

#[tauri::command]
fn is_fullscreen(window: tauri::WebviewWindow) -> bool {
    window.is_fullscreen().unwrap_or(false)
}

fn main() {
    let relay = Relay::start().expect("could not start the local relay");
    tauri::Builder::default()
        .manage(AppState { relay })
        .invoke_handler(tauri::generate_handler![discover, connect, set_fullscreen, is_fullscreen])
        .run(tauri::generate_context!())
        .expect("error while running SurfArr Player");
}
