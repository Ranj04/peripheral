use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::imageops::{self, FilterType};
use image::{ColorType, GenericImageView, ImageEncoder, RgbaImage};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::{thread, time::Duration};
use tauri::Emitter;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use xcap::Monitor;

#[derive(Debug, Serialize, Deserialize)]
pub struct SelectionCoords {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone)]
pub struct MonitorInfo {
    pub image: image::RgbaImage,
}

// Store captured images from all monitors temporarily for cropping
pub struct CaptureState {
    pub captured_monitors: Arc<Mutex<HashMap<usize, MonitorInfo>>>,
    pub overlay_active: Arc<AtomicBool>,
}

impl Default for CaptureState {
    fn default() -> Self {
        Self {
            captured_monitors: Arc::default(),
            overlay_active: Arc::new(AtomicBool::new(false)),
        }
    }
}

// Screenshot payloads are base64'd into vision requests and billed per byte.
// A full-resolution 5K Retina PNG is ~10x more pixels than any current vision
// API even looks at (Anthropic downscales past a 1568px long edge, OpenAI past
// 2048), so everything the capture commands emit goes through this pipeline:
// downscale to a long-edge cap, then encode. The cap resolves as per-call
// argument > environment variable > default.
//
// JPEG output is implemented but deliberately unreachable from the command
// surface: no environment override (C1-001) and no IPC parameter (C2-001).
// The built-in Claude provider template declares `"media_type": "image/png"`
// and Anthropic's API rejects payloads whose bytes don't match the declared
// type, so any path that hands JPEG bytes to consumers that hard-code
// image/png turns every screenshot request into a 400. The encoder and
// `ScreenshotFormat` stay because C6 exposes the format parameter in the same
// change that teaches the consumers to read `EncodedScreenshot.media_type` —
// see OBS-003 in docs/05-decisions.md.
pub const DEFAULT_MAX_LONG_EDGE: u32 = 2048;
pub const DEFAULT_JPEG_QUALITY: u8 = 85;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScreenshotFormat {
    Png,
    Jpeg,
}

impl ScreenshotFormat {
    pub fn media_type(self) -> &'static str {
        match self {
            ScreenshotFormat::Png => "image/png",
            ScreenshotFormat::Jpeg => "image/jpeg",
        }
    }
}

// A screenshot ready for a vision request: the base64 payload plus the media
// type those bytes actually are. The two must travel together — declaring any
// other media type over these bytes is exactly the mismatch C1-001 flagged.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodedScreenshot {
    pub base64: String,
    pub media_type: &'static str,
}

fn env_setting(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn resolved_max_long_edge(arg: Option<u32>) -> u32 {
    arg.filter(|v| *v > 0)
        .or_else(|| env_setting("ASIDE_SCREENSHOT_MAX_LONG_EDGE")?.parse().ok())
        .filter(|v| *v > 0)
        .unwrap_or(DEFAULT_MAX_LONG_EDGE)
}

fn resolved_format(arg: Option<ScreenshotFormat>) -> ScreenshotFormat {
    arg.unwrap_or(ScreenshotFormat::Png)
}

fn resolved_jpeg_quality(arg: Option<u8>) -> u8 {
    arg.or_else(|| env_setting("ASIDE_SCREENSHOT_JPEG_QUALITY")?.parse().ok())
        .map(|q: u8| q.clamp(1, 100))
        .unwrap_or(DEFAULT_JPEG_QUALITY)
}

fn downscale_to_long_edge(image: RgbaImage, max_long_edge: u32) -> RgbaImage {
    let (width, height) = image.dimensions();
    let long_edge = width.max(height);
    if long_edge <= max_long_edge {
        return image;
    }
    let scale = max_long_edge as f64 / long_edge as f64;
    let new_width = ((width as f64 * scale).round() as u32).max(1);
    let new_height = ((height as f64 * scale).round() as u32).max(1);
    imageops::resize(&image, new_width, new_height, FilterType::CatmullRom)
}

fn encode_screenshot(
    image: RgbaImage,
    max_long_edge: Option<u32>,
    format: Option<ScreenshotFormat>,
    jpeg_quality: Option<u8>,
) -> Result<EncodedScreenshot, String> {
    let format = resolved_format(format);
    let image = downscale_to_long_edge(image, resolved_max_long_edge(max_long_edge));
    let bytes = match format {
        ScreenshotFormat::Png => {
            let mut buffer = Vec::new();
            PngEncoder::new(&mut buffer)
                .write_image(
                    image.as_raw(),
                    image.width(),
                    image.height(),
                    ColorType::Rgba8.into(),
                )
                .map_err(|e| format!("Failed to encode to PNG: {}", e))?;
            buffer
        }
        ScreenshotFormat::Jpeg => {
            // JPEG carries no alpha channel; screen captures are opaque.
            let rgb = image::DynamicImage::ImageRgba8(image).to_rgb8();
            let mut buffer = Vec::new();
            JpegEncoder::new_with_quality(&mut buffer, resolved_jpeg_quality(jpeg_quality))
                .write_image(
                    rgb.as_raw(),
                    rgb.width(),
                    rgb.height(),
                    ColorType::Rgb8.into(),
                )
                .map_err(|e| format!("Failed to encode to JPEG: {}", e))?;
            buffer
        }
    };
    Ok(EncodedScreenshot {
        base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        media_type: format.media_type(),
    })
}

// The one encoding path behind the #[tauri::command] surface. It takes no
// format or quality input on purpose: the shipped consumers hard-code
// image/png over the bare base64 they receive (`useCompletion.ts`,
// `useChatCompletion.ts` — both the invoke result and the captured-selection
// event payload), so a JPEG selected across IPC ships mislabeled bytes
// (finding C2-001, C1-001 through a second door). C6 reintroduces the
// parameters in the same change that teaches those consumers to read
// `EncodedScreenshot.media_type`.
fn encode_screenshot_for_ipc(
    image: RgbaImage,
    max_long_edge: Option<u32>,
) -> Result<EncodedScreenshot, String> {
    encode_screenshot(image, max_long_edge, None, None)
}

#[tauri::command]
pub async fn start_screen_capture(app: tauri::AppHandle) -> Result<(), String> {
    // Get all monitors
    let capture_monitors = Monitor::all().map_err(|e| format!("Failed to get monitors: {}", e))?;

    if capture_monitors.is_empty() {
        return Err("No monitors found".to_string());
    }

    // Get monitor layout info from Tauri for accurate sizing/positioning
    let tauri_monitors = app
        .available_monitors()
        .map_err(|e| format!("Failed to get monitor layout: {}", e))?;

    if tauri_monitors.len() != capture_monitors.len() {
        eprintln!(
            "Monitor count mismatch between capture ({}) and layout ({}); falling back to capture dimensions",
            capture_monitors.len(),
            tauri_monitors.len()
        );
    }

    let state = app.state::<CaptureState>();
    if state.overlay_active.load(Ordering::SeqCst) {
        // Attempt to clean up any stale overlays before proceeding
        let _ = close_overlay_window(app.clone());
    }
    state.overlay_active.store(true, Ordering::SeqCst);
    let mut captured_monitors = HashMap::new();

    // Capture all monitors and store their info
    for (idx, monitor) in capture_monitors.iter().enumerate() {
        let captured_image = monitor.capture_image().map_err(|e| {
            state.overlay_active.store(false, Ordering::SeqCst);
            format!("Failed to capture monitor {}: {}", idx, e)
        })?;

        let monitor_info = MonitorInfo {
            image: captured_image,
        };

        captured_monitors.insert(idx, monitor_info);
    }

    // Store all captured monitors
    *state.captured_monitors.lock().unwrap() = captured_monitors;

    // Clean up any existing overlay windows before creating new ones
    for (label, window) in app.webview_windows() {
        if label.starts_with("capture-overlay-") {
            window.destroy().ok();
        }
    }

    // Create overlay windows for all monitors
    for (idx, monitor) in capture_monitors.iter().enumerate() {
        let (logical_width, logical_height, logical_x, logical_y) =
            if let Some(display) = tauri_monitors.get(idx) {
                let scale_factor = display.scale_factor();
                let size = display.size();
                let position = display.position();

                // Size values are in physical pixels; convert to logical units for window placement
                let width = size.width as f64 / scale_factor;
                let height = size.height as f64 / scale_factor;
                let x = position.x as f64 / scale_factor;
                let y = position.y as f64 / scale_factor;

                (width, height, x, y)
            } else {
                // Fallback to xcap monitor info if Tauri monitor data is unavailable/mismatched
                (
                    monitor.width() as f64,
                    monitor.height() as f64,
                    monitor.x() as f64,
                    monitor.y() as f64,
                )
            };

        let window_label = format!("capture-overlay-{}", idx);

        let overlay =
            WebviewWindowBuilder::new(&app, &window_label, WebviewUrl::App("index.html".into()))
                .title("Screen Capture")
                .inner_size(logical_width, logical_height)
                .position(logical_x, logical_y)
                .transparent(true)
                .always_on_top(true)
                .decorations(false)
                .skip_taskbar(true)
                .resizable(false)
                .closable(false)
                .minimizable(false)
                .maximizable(false)
                .visible(false)
                .focused(true)
                .accept_first_mouse(true)
                .build()
                .map_err(|e| {
                    state.overlay_active.store(false, Ordering::SeqCst);
                    format!("Failed to create overlay window {}: {}", idx, e)
                })?;

        // Wait a short moment for content to load before showing
        thread::sleep(Duration::from_millis(100));

        overlay.show().ok();
        overlay.set_always_on_top(true).ok();

        if monitor.is_primary() {
            overlay.set_focus().ok();
            overlay
                .request_user_attention(Some(tauri::UserAttentionType::Critical))
                .ok();
        }
    }

    // Give a moment for all windows to settle, then focus primary again
    std::thread::sleep(std::time::Duration::from_millis(100));

    for (idx, monitor) in capture_monitors.iter().enumerate() {
        if monitor.is_primary() {
            let window_label = format!("capture-overlay-{}", idx);
            if let Some(window) = app.get_webview_window(&window_label) {
                window.set_focus().ok();
            }
            break;
        }
    }

    Ok(())
}

// close overlay window
#[tauri::command]
pub fn close_overlay_window(app: tauri::AppHandle) -> Result<(), String> {
    // Get all webview windows and close those that are capture overlays
    let webview_windows = app.webview_windows();

    for (label, window) in webview_windows.iter() {
        if label.starts_with("capture-overlay-") {
            window.destroy().ok();
        }
    }

    // Clear captured monitors from state
    let state = app.state::<CaptureState>();
    state.captured_monitors.lock().unwrap().clear();
    state.overlay_active.store(false, Ordering::SeqCst);

    // Emit an event to the main window to signal that the overlay has been closed
    if let Some(main_window) = app.get_webview_window("main") {
        main_window.emit("capture-closed", ()).unwrap();
    }

    Ok(())
}

#[tauri::command]
pub async fn capture_selected_area(
    app: tauri::AppHandle,
    coords: SelectionCoords,
    monitor_index: usize,
    max_long_edge: Option<u32>,
) -> Result<EncodedScreenshot, String> {
    // Get the stored captured monitors
    let state = app.state::<CaptureState>();
    let mut captured_monitors = state.captured_monitors.lock().unwrap();

    let monitor_info = captured_monitors.remove(&monitor_index).ok_or({
        state.overlay_active.store(false, Ordering::SeqCst);
        format!("No captured image found for monitor {}", monitor_index)
    })?;

    // Validate coordinates
    if coords.width == 0 || coords.height == 0 {
        return Err("Invalid selection dimensions".to_string());
    }

    let img_width = monitor_info.image.width();
    let img_height = monitor_info.image.height();

    // Ensure coordinates are within bounds
    let x = coords.x.min(img_width.saturating_sub(1));
    let y = coords.y.min(img_height.saturating_sub(1));
    let width = coords.width.min(img_width - x);
    let height = coords.height.min(img_height - y);

    // Crop the image to the selected area, then downscale and encode
    let cropped = monitor_info.image.view(x, y, width, height).to_image();

    let screenshot = encode_screenshot_for_ipc(cropped, max_long_edge)?;

    captured_monitors.clear();
    drop(captured_monitors);

    // Close all overlay windows
    let webview_windows = app.webview_windows();
    for (label, window) in webview_windows.iter() {
        if label.starts_with("capture-overlay-") {
            window.destroy().ok();
        }
    }

    // The event payload stays a bare base64 string: the completion hooks'
    // listeners consume it as one. The media type travels on the return value.
    app.emit("captured-selection", &screenshot.base64)
        .map_err(|e| format!("Failed to emit captured-selection event: {}", e))?;

    state.overlay_active.store(false, Ordering::SeqCst);

    Ok(screenshot)
}

// Still returns the bare base64 string: the completion hooks consume the
// result as one (`useCompletion.ts`, `useChatCompletion.ts` — outside Track
// C). The encoder already reports the real media type; when those hooks learn
// to read it (C6), this becomes `Ok(screenshot)` like capture_selected_area.
#[tauri::command]
pub async fn capture_to_base64(
    window: tauri::WebviewWindow,
    max_long_edge: Option<u32>,
) -> Result<String, String> {
    let monitor_fallback = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());

    let geometry = match (window.outer_position(), window.outer_size()) {
        (Ok(position), Ok(size)) => {
            let width = size.width.min(i32::MAX as u32) as i32;
            let height = size.height.min(i32::MAX as u32) as i32;
            let left = position.x;
            let top = position.y;
            (
                left,
                top,
                left.saturating_add(width),
                top.saturating_add(height),
                left.saturating_add(width / 2),
                top.saturating_add(height / 2),
            )
        }
        _ => {
            if let Some(monitor) = &monitor_fallback {
                let position = monitor.position();
                let size = monitor.size();
                let width = size.width.min(i32::MAX as u32) as i32;
                let height = size.height.min(i32::MAX as u32) as i32;
                let left = position.x;
                let top = position.y;
                (
                    left,
                    top,
                    left.saturating_add(width),
                    top.saturating_add(height),
                    left.saturating_add(width / 2),
                    top.saturating_add(height / 2),
                )
            } else {
                (0, 0, 0, 0, 0, 0)
            }
        }
    };

    let (window_left, window_top, window_right, window_bottom, window_center_x, window_center_y) =
        geometry;

    tauri::async_runtime::spawn_blocking(move || {
        let monitors = Monitor::all().map_err(|e| format!("Failed to get monitors: {}", e))?;
        if monitors.is_empty() {
            return Err("No monitors found".to_string());
        }

        let mut best_idx: Option<usize> = None;
        let mut best_area: i64 = 0;

        for (idx, monitor) in monitors.iter().enumerate() {
            let monitor_left = monitor.x();
            let monitor_top = monitor.y();
            let monitor_right = monitor_left.saturating_add(monitor.width() as i32);
            let monitor_bottom = monitor_top.saturating_add(monitor.height() as i32);

            let overlap_width =
                (window_right.min(monitor_right) - window_left.max(monitor_left)).max(0);
            let overlap_height =
                (window_bottom.min(monitor_bottom) - window_top.max(monitor_top)).max(0);
            let area = (overlap_width as i64) * (overlap_height as i64);

            if area > best_area {
                best_area = area;
                best_idx = Some(idx);
            }
        }

        let target_idx = if let Some(idx) = best_idx {
            idx
        } else {
            let mut closest_idx = 0usize;
            let mut closest_distance = i128::MAX;

            for (idx, monitor) in monitors.iter().enumerate() {
                let monitor_center_x = monitor.x().saturating_add(monitor.width() as i32 / 2);
                let monitor_center_y = monitor.y().saturating_add(monitor.height() as i32 / 2);
                let dx = (window_center_x - monitor_center_x) as i128;
                let dy = (window_center_y - monitor_center_y) as i128;
                let distance = dx * dx + dy * dy;

                if distance < closest_distance {
                    closest_distance = distance;
                    closest_idx = idx;
                }
            }

            closest_idx
        };

        let monitor = monitors
            .into_iter()
            .enumerate()
            .find_map(|(idx, monitor)| {
                if idx == target_idx {
                    Some(monitor)
                } else {
                    None
                }
            })
            .ok_or_else(|| "Failed to determine target monitor".to_string())?;

        let image = monitor
            .capture_image()
            .map_err(|e| format!("Failed to capture image: {}", e))?;

        encode_screenshot_for_ipc(image, max_long_edge).map(|screenshot| screenshot.base64)
    })
    .await
    .map_err(|e| format!("Task panicked: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    // A screenshot-like image: panel backgrounds, text-like glyph rows, and a
    // gradient strip. Flat fills compress unrealistically well in PNG and
    // would overstate the size win, so the fixture carries high-frequency
    // detail comparable to a dense UI.
    fn synthetic_screenshot(width: u32, height: u32) -> RgbaImage {
        RgbaImage::from_fn(width, height, |x, y| {
            let panel = (x / 640 + y / 480) % 3;
            let base = 200u8.saturating_add((panel * 18) as u8);
            if y % 20 < 12 && (x * 31 + y * 17) % 7 < 3 {
                // "text" pixels
                image::Rgba([40, 42, 48, 255])
            } else if y % 480 > 440 {
                // gradient strip
                let g = (x % 256) as u8;
                image::Rgba([g, g / 2, 255 - g, 255])
            } else {
                image::Rgba([base, base, base.saturating_add(6), 255])
            }
        })
    }

    fn full_res_png_base64(image: &RgbaImage) -> String {
        let mut buffer = Vec::new();
        PngEncoder::new(&mut buffer)
            .write_image(
                image.as_raw(),
                image.width(),
                image.height(),
                ColorType::Rgba8.into(),
            )
            .unwrap();
        base64::engine::general_purpose::STANDARD.encode(buffer)
    }

    fn decoded_dimensions(base64_str: &str) -> (u32, u32) {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(base64_str)
            .unwrap();
        let img = image::load_from_memory(&bytes).unwrap();
        (img.width(), img.height())
    }

    // The C2 acceptance criterion: a 5K-display capture must shrink by >80%
    // with the default settings.
    #[test]
    fn five_k_payload_drops_more_than_80_percent() {
        let image = synthetic_screenshot(5120, 2880);
        let full = full_res_png_base64(&image);
        let processed = encode_screenshot(image, None, None, None).unwrap();
        let reduction = 1.0 - (processed.base64.len() as f64 / full.len() as f64);
        println!(
            "5K payload: {} -> {} base64 bytes ({:.1}% reduction)",
            full.len(),
            processed.base64.len(),
            reduction * 100.0
        );
        assert!(
            reduction > 0.8,
            "expected >80% reduction, got {:.1}% ({} -> {} bytes)",
            reduction * 100.0,
            full.len(),
            processed.base64.len()
        );
    }

    #[test]
    fn downscale_targets_long_edge_and_keeps_aspect() {
        let image = synthetic_screenshot(5120, 2880);
        let out = encode_screenshot(image, None, None, None).unwrap();
        assert_eq!(decoded_dimensions(&out.base64), (2048, 1152));

        // portrait orientation: the long edge is the height
        let image = synthetic_screenshot(1000, 4000);
        let out = encode_screenshot(image, Some(2000), None, None).unwrap();
        assert_eq!(decoded_dimensions(&out.base64), (500, 2000));
    }

    #[test]
    fn small_captures_are_never_upscaled() {
        let image = synthetic_screenshot(800, 600);
        let out = encode_screenshot(image, None, None, None).unwrap();
        assert_eq!(decoded_dimensions(&out.base64), (800, 600));
    }

    #[test]
    fn jpeg_output_is_valid_and_smaller_than_png() {
        let image = synthetic_screenshot(3000, 2000);
        let png = encode_screenshot(image.clone(), None, None, None).unwrap();
        let jpeg = encode_screenshot(image, None, Some(ScreenshotFormat::Jpeg), None).unwrap();

        let jpeg_bytes = base64::engine::general_purpose::STANDARD
            .decode(&jpeg.base64)
            .unwrap();
        assert_eq!(&jpeg_bytes[..2], &[0xFF, 0xD8], "missing JPEG SOI marker");
        assert_eq!(decoded_dimensions(&jpeg.base64), (2048, 1365));
        assert!(
            jpeg.base64.len() < png.base64.len(),
            "JPEG ({}) should be smaller than PNG ({})",
            jpeg.base64.len(),
            png.base64.len()
        );
    }

    // The reported media type must always match the bytes it accompanies.
    #[test]
    fn media_type_matches_the_encoded_bytes() {
        let png = encode_screenshot(synthetic_screenshot(64, 64), None, None, None).unwrap();
        assert_eq!(png.media_type, "image/png");
        let png_bytes = base64::engine::general_purpose::STANDARD
            .decode(&png.base64)
            .unwrap();
        assert_eq!(&png_bytes[..8], b"\x89PNG\r\n\x1a\n");

        let jpeg = encode_screenshot(
            synthetic_screenshot(64, 64),
            None,
            Some(ScreenshotFormat::Jpeg),
            None,
        )
        .unwrap();
        assert_eq!(jpeg.media_type, "image/jpeg");
        let jpeg_bytes = base64::engine::general_purpose::STANDARD
            .decode(&jpeg.base64)
            .unwrap();
        assert_eq!(&jpeg_bytes[..2], &[0xFF, 0xD8]);
    }

    // Regression guard for C1-001: ASIDE_SCREENSHOT_FORMAT used to flip the
    // encoder to JPEG under provider templates that declare image/png, turning
    // every screenshot request into a 400. The variable must stay inert.
    // (Safe to set process-wide: after the fix, nothing reads it.)
    #[test]
    fn format_env_var_is_inert() {
        std::env::set_var("ASIDE_SCREENSHOT_FORMAT", "jpeg");
        let out = encode_screenshot(synthetic_screenshot(64, 64), None, None, None).unwrap();
        std::env::remove_var("ASIDE_SCREENSHOT_FORMAT");

        assert_eq!(out.media_type, "image/png");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&out.base64)
            .unwrap();
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
    }

    // Regression guard for C2-001: `format` used to be an argument on the
    // capture commands, so `invoke(..., { format: "jpeg" })` returned JPEG
    // bytes that the completion hooks label image/png — C1-001 through a
    // second door. Both commands now encode through
    // `encode_screenshot_for_ipc`, which has no format input at all; whatever
    // a caller sends alongside it (unknown IPC arguments are dropped, env
    // vars are inert), the command surface yields PNG.
    #[test]
    fn command_surface_cannot_yield_jpeg() {
        std::env::set_var("ASIDE_SCREENSHOT_FORMAT", "jpeg");
        let out = encode_screenshot_for_ipc(synthetic_screenshot(64, 64), None).unwrap();
        std::env::remove_var("ASIDE_SCREENSHOT_FORMAT");

        assert_eq!(out.media_type, "image/png");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&out.base64)
            .unwrap();
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
    }

    #[test]
    fn settings_resolve_with_sane_fallbacks() {
        // zero and unset fall back to the default cap
        assert_eq!(resolved_max_long_edge(Some(0)), DEFAULT_MAX_LONG_EDGE);
        assert_eq!(resolved_max_long_edge(Some(1568)), 1568);
        // quality is clamped into JPEG's valid 1..=100 range
        assert_eq!(resolved_jpeg_quality(Some(0)), 1);
        assert_eq!(resolved_jpeg_quality(Some(100)), 100);
        assert_eq!(resolved_jpeg_quality(None), DEFAULT_JPEG_QUALITY);
        // explicit format argument wins; absent one, PNG — nothing else
        assert_eq!(
            resolved_format(Some(ScreenshotFormat::Jpeg)),
            ScreenshotFormat::Jpeg
        );
        assert_eq!(resolved_format(None), ScreenshotFormat::Png);
    }
}
