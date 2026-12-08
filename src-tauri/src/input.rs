use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct HoverState {
    hovered: AtomicBool,
    pet_powered_off: AtomicBool,
    geometry_revision: AtomicUsize,
}

pub fn invalidate_hover(app: &AppHandle) {
    if let Some(hover) = app.try_state::<HoverState>() {
        hover.geometry_revision.fetch_add(1, Ordering::Relaxed);
    }
}

#[tauri::command]
pub fn pet_hovered(state: State<'_, HoverState>) -> bool {
    state.hovered.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn set_pet_power(window: tauri::WebviewWindow, state: State<'_, HoverState>, powered: bool) {
    if window.label() == "pet" {
        state.pet_powered_off.store(!powered, Ordering::Release);
    }
}

#[cfg(target_os = "macos")]
static FOLLOW_HOTKEY_APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
pub fn register_follow_hotkey(app: &AppHandle) {
    extern "C" {
        fn deskpet_register_follow_hotkey() -> i32;
    }
    let _ = FOLLOW_HOTKEY_APP.set(app.clone());
    let status = unsafe { deskpet_register_follow_hotkey() };
    if status != 0 {
        crate::log(app, "warn", "input", format!("无法注册 F10 全局快捷键（macOS 错误 {status}）"));
    }
}

#[cfg(target_os = "macos")]
#[no_mangle]
extern "C" fn deskpet_toggle_follow_hotkey() {
    if let Some(app) = FOLLOW_HOTKEY_APP.get() {
        if let Err(error) = crate::toggle_follow_pointer(app.clone()) {
            crate::log(app, "warn", "input", error);
        }
    }
}

#[tauri::command]
pub fn keyboard_input_allowed() -> bool {
    #[cfg(target_os = "macos")]
    return macos::keyboard_allowed();
    #[cfg(not(target_os = "macos"))]
    false
}

#[tauri::command]
pub fn request_keyboard_input() -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    return macos::request_keyboard();
    #[cfg(not(target_os = "macos"))]
    Err("此版本仅支持 macOS 的全局键盘输入".into())
}

pub fn start(app: AppHandle) {
    #[cfg(target_os = "macos")]
    std::thread::spawn(move || macos::monitor(app));
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(target_os = "macos")]
mod macos {
    use std::time::{Duration, Instant};

    use core_foundation::base::TCFType;
    use core_foundation::mach_port::CFMachPortRef;
    use core_foundation::runloop::{kCFRunLoopDefaultMode, CFRunLoop, CFRunLoopSource};
    use core_graphics::display::{CGDisplay, CGPoint, CGRect};
    use core_graphics::event::{
        CallbackResult, CGEvent, CGEventTap, CGEventTapLocation, CGEventTapOptions,
        CGEventTapPlacement, CGEventType, EventField,
    };
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
    use serde::Serialize;
    use tauri::{AppHandle, Emitter, LogicalPosition, Manager, WebviewWindow};

    use super::{HoverState, Ordering};
    use crate::AppState;

    const SAMPLE_INTERVAL: Duration = Duration::from_millis(32);
    const FOLLOW_INTERVAL: Duration = Duration::from_millis(16);
    const LANDING_DELAY: Duration = Duration::from_millis(500);
    const FOLLOW_REST: Duration = Duration::from_millis(1_300);
    const CURSOR_JITTER: f64 = 3.0;
    const MIN_LANDING_DISTANCE: f64 = 100.0;
    const NEAR_PET_DISTANCE: f64 = 48.0;
    const SESSION: CGEventSourceStateID = CGEventSourceStateID::CombinedSessionState;
    const MOUSE_EVENTS: [CGEventType; 2] = [
        CGEventType::LeftMouseDown,
        CGEventType::RightMouseDown,
    ];

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightListenEventAccess() -> bool;
        fn CGRequestListenEventAccess() -> bool;
        fn CGEventSourceButtonState(state: CGEventSourceStateID, button: u32) -> bool;
        fn CGEventSourceCounterForEventType(state: CGEventSourceStateID, event: CGEventType) -> u32;
        fn CGEventSourceKeyState(state: CGEventSourceStateID, key: u16) -> bool;
        fn CGEventTapIsEnabled(tap: CFMachPortRef) -> bool;
    }
    extern "C" {
        fn deskpet_is_pinching() -> bool;
        fn deskpet_fn_is_held() -> bool;
        fn deskpet_evade_pointer(view: *mut std::ffi::c_void) -> bool;
    }

    pub(super) fn keyboard_allowed() -> bool {
        unsafe { CGPreflightListenEventAccess() }
    }

    pub(super) fn request_keyboard() -> Result<bool, String> {
        if keyboard_allowed() || unsafe { CGRequestListenEventAccess() } {
            return Ok(true);
        }
        std::process::Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent")
            .status()
            .map_err(|err| err.to_string())?;
        Ok(false)
    }

    fn keyboard_tap(app: AppHandle) -> Option<(CGEventTap<'static>, CFRunLoopSource)> {
        let tap = CGEventTap::new(
            CGEventTapLocation::Session,
            CGEventTapPlacement::TailAppendEventTap,
            CGEventTapOptions::ListenOnly,
            vec![CGEventType::KeyDown, CGEventType::FlagsChanged],
            move |_, kind, event| {
                if matches!(kind, CGEventType::KeyDown | CGEventType::FlagsChanged) {
                    let code = event.get_integer_value_field(EventField::KEYBOARD_EVENT_KEYCODE);
                    let repeat = event.get_integer_value_field(EventField::KEYBOARD_EVENT_AUTOREPEAT);
                    if (0..=127).contains(&code)
                        && repeat == 0
                        && (!matches!(kind, CGEventType::FlagsChanged)
                            || unsafe { CGEventSourceKeyState(SESSION, code as u16) })
                    {
                        let _ = app.emit_to("pet", "pet://key", code as u16);
                    }
                }
                CallbackResult::Keep
            },
        ).ok()?;
        let source = tap.mach_port().create_runloop_source(0).ok()?;
        Some((tap, source))
    }

    fn mouse_tap(app: AppHandle) -> Option<(CGEventTap<'static>, CFRunLoopSource)> {
        use CGEventType::{OtherMouseDown, ScrollWheel};
        let tap = CGEventTap::new(
            CGEventTapLocation::Session,
            CGEventTapPlacement::TailAppendEventTap,
            CGEventTapOptions::ListenOnly,
            vec![OtherMouseDown, ScrollWheel],
            move |_, kind, event| {
                let buttons = match kind {
                    OtherMouseDown if event.get_integer_value_field(EventField::MOUSE_EVENT_BUTTON_NUMBER) == 2 => 4,
                    _ => 0,
                };
                let scroll = if matches!(kind, ScrollWheel) {
                    let delta = event.get_integer_value_field(EventField::SCROLL_WHEEL_EVENT_POINT_DELTA_AXIS_1);
                    let fallback = event.get_integer_value_field(EventField::SCROLL_WHEEL_EVENT_DELTA_AXIS_1);
                    (if delta != 0 { delta } else { fallback }).signum() as i8
                } else { 0 };
                if buttons != 0 || scroll != 0 {
                    let _ = app.emit_to("pet", "pet://pointer", PointerFeedback { dx: 0.0, dy: 0.0, speed: 0.0, buttons, scroll });
                }
                CallbackResult::Keep
            },
        ).ok()?;
        let source = tap.mach_port().create_runloop_source(0).ok()?;
        Some((tap, source))
    }

    #[derive(Clone, Serialize)]
    struct PointerFeedback {
        dx: f64,
        dy: f64,
        speed: f64,
        buttons: u8,
        scroll: i8,
    }

    fn button_counts() -> [u32; 2] {
        MOUSE_EVENTS.map(|event| unsafe { CGEventSourceCounterForEventType(SESSION, event) })
    }

    fn cursor_distance(a: CGPoint, b: CGPoint) -> f64 {
        (b.x - a.x).hypot(b.y - a.y)
    }

    #[derive(Default)]
    struct Landing {
        observed: Option<(CGPoint, Instant)>,
        handled: Option<CGPoint>,
        rest_until: Option<Instant>,
    }

    impl Landing {
        fn reset(&mut self, cursor: CGPoint, now: Instant) {
            self.observed = Some((cursor, now));
            self.handled = Some(cursor);
        }

        fn observe(&mut self, cursor: CGPoint, now: Instant, busy: bool) {
            match self.observed {
                None => self.reset(cursor, now),
                Some((last, _)) if busy || cursor_distance(last, cursor) >= CURSOR_JITTER => {
                    self.observed = Some((cursor, now));
                }
                _ => {}
            }
        }

        fn take(&mut self, cursor: CGPoint, now: Instant) -> bool {
            let (Some((_, since)), Some(handled)) = (self.observed, self.handled) else {
                return false;
            };
            if self.rest_until.is_some_and(|until| now < until)
                || now.duration_since(since) < LANDING_DELAY
                || cursor_distance(handled, cursor) < MIN_LANDING_DISTANCE
            {
                return false;
            }
            self.handled = Some(cursor);
            true
        }
    }

    #[derive(Clone, Serialize)]
    struct FollowMotion {
        left: bool,
        speed: f64,
    }

    struct Trip {
        origin: LogicalPosition<f64>,
        target: LogicalPosition<f64>,
        started: Instant,
        duration: Duration,
        sent: LogicalPosition<i32>,
    }

    impl Trip {
        fn new(origin: LogicalPosition<f64>, target: LogicalPosition<f64>, now: Instant) -> Self {
            let distance = (target.x - origin.x).hypot(target.y - origin.y);
            Self {
                origin,
                target,
                started: now,
                duration: Duration::from_secs_f64((0.36 + distance / 1_350.0).clamp(0.48, 1.05)),
                sent: LogicalPosition::new(origin.x.round() as i32, origin.y.round() as i32),
            }
        }

        fn motion(&self) -> FollowMotion {
            let dx = self.target.x - self.origin.x;
            let dy = self.target.y - self.origin.y;
            FollowMotion {
                left: dx < 0.0,
                speed: dx.hypot(dy) / self.duration.as_secs_f64(),
            }
        }

        fn position(&self, now: Instant) -> (LogicalPosition<i32>, bool) {
            let t = (now.duration_since(self.started).as_secs_f64() / self.duration.as_secs_f64()).min(1.0);
            let eased = t * t * (3.0 - 2.0 * t);
            let x = self.origin.x + (self.target.x - self.origin.x) * eased;
            let y = self.origin.y + (self.target.y - self.origin.y) * eased;
            (LogicalPosition::new(x.round() as i32, y.round() as i32), t == 1.0)
        }
    }

    #[derive(Default)]
    struct Follow {
        landing: Landing,
        trip: Option<Trip>,
        display: Option<u32>,
        left: bool,
        above: bool,
    }

    // Keep the same side unless there is too little room for the pet at the landing.
    fn follow_axis(cursor: f64, size: f64, min: f64, max: f64, gap: f64, before: &mut bool) -> f64 {
        let after_room = max - cursor - gap;
        let before_room = cursor - gap - min;
        if *before {
            if after_room >= size && (before_room < size || after_room >= size + 24.0) {
                *before = false;
            }
        } else if after_room < size && before_room - after_room > 24.0 {
            *before = true;
        }
        let target = if *before { cursor - size - gap } else { cursor + gap };
        target.clamp(min, (max - size).max(min))
    }

    impl Follow {
        fn interval(&self) -> Duration {
            if self.trip.is_some() { FOLLOW_INTERVAL } else { SAMPLE_INTERVAL }
        }

        fn finish(&mut self, app: &AppHandle, now: Instant) {
            if self.trip.take().is_some() {
                self.landing.rest_until = Some(now + FOLLOW_REST);
                let _ = app.emit_to("pet", "pet://following", None::<FollowMotion>);
            }
        }

        fn update(&mut self, app: &AppHandle, window: &WebviewWindow, cursor: CGPoint, now: Instant) {
            self.landing.observe(cursor, now, false);

            if let Some(trip) = &mut self.trip {
                let (next, arrived) = trip.position(now);
                if !window.is_visible().unwrap_or(false)
                    || (next != trip.sent && window.set_position(next).is_err())
                {
                    self.finish(app, now);
                    return;
                }
                trip.sent = next;
                if arrived {
                    self.finish(app, now);
                }
                return;
            }

            if !self.landing.take(cursor, now) {
                return;
            }
            if !window.is_visible().unwrap_or(false) {
                return;
            }
            let (Ok(dpi), Ok(physical_position), Ok(physical_size)) =
                (window.scale_factor(), window.outer_position(), window.outer_size())
            else { return };
            let origin = physical_position.to_logical::<f64>(dpi);
            let size = physical_size.to_logical::<f64>(dpi);

            let gap_x = (origin.x - cursor.x).max(cursor.x - origin.x - size.width).max(0.0);
            let gap_y = (origin.y - cursor.y).max(cursor.y - origin.y - size.height).max(0.0);
            if gap_x.hypot(gap_y) <= NEAR_PET_DISTANCE {
                return;
            }

            let Some((display, bounds)) = CGDisplay::active_displays().ok().and_then(|displays| {
                displays.into_iter().find_map(|id| {
                    let bounds = CGDisplay::new(id).bounds();
                    contains(&bounds, cursor).then_some((id, bounds))
                })
            }) else { return };
            if self.display != Some(display) {
                self.display = Some(display);
                self.left = false;
                self.above = false;
            }
            let x = follow_axis(cursor.x, size.width, bounds.origin.x + 8.0,
                bounds.origin.x + bounds.size.width - 8.0, 34.0, &mut self.left);
            let y = follow_axis(cursor.y, size.height, bounds.origin.y + 26.0,
                bounds.origin.y + bounds.size.height - 8.0, 30.0, &mut self.above);
            let target = LogicalPosition::new(x, y);
            if (target.x - origin.x).hypot(target.y - origin.y) < NEAR_PET_DISTANCE {
                return;
            }
            let trip = Trip::new(origin, target, now);
            let _ = app.emit_to("pet", "pet://following", trip.motion());
            self.trip = Some(trip);
        }
    }

    fn contains(bounds: &CGRect, point: CGPoint) -> bool {
        point.x >= bounds.origin.x && point.x < bounds.origin.x + bounds.size.width
            && point.y >= bounds.origin.y && point.y < bounds.origin.y + bounds.size.height
    }

    fn evade_pointer(window: &WebviewWindow) -> bool {
        let (send, receive) = std::sync::mpsc::channel();
        let scheduled = window.with_webview(move |view| {
            let _ = send.send(unsafe { deskpet_evade_pointer(view.inner()) });
        });
        scheduled.is_ok() && receive.recv().unwrap_or(false)
    }

    fn visible_bounds(window: &WebviewWindow) -> Option<CGRect> {
        if !window.is_visible().ok()? {
            return None;
        }
        let dpi = window.scale_factor().ok()?;
        let origin = window.outer_position().ok()?.to_logical::<f64>(dpi);
        let size = window.outer_size().ok()?.to_logical::<f64>(dpi);
        Some(CGRect::new(
            &CGPoint::new(origin.x, origin.y),
            &core_graphics::display::CGSize::new(size.width, size.height),
        ))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn ignores_mouse_motion_until_a_landing_stays_still() {
            let start = Instant::now();
            let mut landing = Landing::default();
            landing.observe(CGPoint::new(0.0, 0.0), start, false);
            let middle = CGPoint::new(150.0, 40.0);
            landing.observe(middle, start + Duration::from_millis(240), false);
            assert!(!landing.take(middle, start + Duration::from_millis(650)));

            let settled_at = start + Duration::from_millis(660);
            let destination = CGPoint::new(240.0, 70.0);
            landing.observe(destination, settled_at, false);
            let jittered = CGPoint::new(241.0, 71.0);
            landing.observe(jittered, settled_at + Duration::from_millis(490), false);
            assert!(landing.take(jittered, settled_at + LANDING_DELAY));
            assert!(!landing.take(jittered, settled_at + LANDING_DELAY * 2));
        }

        #[test]
        fn small_moves_and_the_post_arrival_rest_do_not_start_trips() {
            let start = Instant::now();
            let mut landing = Landing::default();
            landing.reset(CGPoint::new(0.0, 0.0), start);
            let nearby = CGPoint::new(50.0, 50.0);
            landing.observe(nearby, start, false);
            assert!(!landing.take(nearby, start + LANDING_DELAY));

            let destination = CGPoint::new(270.0, 100.0);
            let arrival = start + LANDING_DELAY;
            landing.rest_until = Some(arrival + FOLLOW_REST);
            landing.observe(destination, arrival, false);
            assert!(!landing.take(destination, arrival + LANDING_DELAY));
            assert!(landing.take(destination, arrival + FOLLOW_REST));
        }

        #[test]
        fn lets_a_landing_settle_after_mouse_buttons_or_pinch_release() {
            let start = Instant::now();
            let mut landing = Landing::default();
            landing.reset(CGPoint::new(0.0, 0.0), start);
            let destination = CGPoint::new(180.0, 120.0);
            let release = start + Duration::from_millis(700);
            landing.observe(destination, start, true);
            landing.observe(destination, release, true);
            assert!(!landing.take(destination, release));
            assert!(landing.take(destination, release + LANDING_DELAY));
        }

        #[test]
        fn returns_the_fixed_destination_and_facing_at_the_end_of_a_trip() {
            let start = Instant::now();
            let origin = LogicalPosition::new(400.0, 100.0);
            let target = LogicalPosition::new(50.0, 200.0);
            let trip = Trip::new(origin, target, start);
            assert!(trip.motion().left);
            assert_eq!(trip.position(start), (LogicalPosition::new(400, 100), false));
            assert_eq!(
                trip.position(start + trip.duration / 2),
                (LogicalPosition::new(225, 150), false)
            );
            assert_eq!(
                trip.position(start + trip.duration + Duration::from_millis(8)),
                (LogicalPosition::new(50, 200), true)
            );
        }
    }

    pub(super) fn monitor(app: AppHandle) {
        let Some(window) = app.get_webview_window("pet") else { return };
        let Ok(mouse_source) = CGEventSource::new(SESSION) else { return };
        let run_loop = CFRunLoop::get_current();
        let mode = unsafe { kCFRunLoopDefaultMode };
        let mut keyboard = None;
        let mut mouse = None;
        let mut last_access_check = None;
        let mut previous = None::<(CGPoint, Instant)>;
        let mut counts = button_counts();
        let mut middle_down = false;
        let mut follow = Follow::default();
        let mut feedback_at = Instant::now();
        let mut smoothed_speed = 0.0;
        let state = app.state::<AppState>();
        let hover = app.state::<HoverState>();
        let mut hover_bounds = None;
        let mut bounds_revision = None;

        loop {
            let powered = !hover.pet_powered_off.load(Ordering::Acquire);
            let interacting = unsafe { deskpet_fn_is_held() };
            let (follow_enabled, dim_enabled) = {
                let cfg = state.cfg.lock().unwrap();
                (powered && cfg.pet.follow_pointer, powered && cfg.pet.dim_on_hover)
            };
            if last_access_check.map_or(true, |last: Instant| last.elapsed() >= Duration::from_secs(1)) {
                last_access_check = Some(Instant::now());
                if mouse.is_none() {
                    mouse = mouse_tap(app.clone());
                    if let Some((_, source)) = &mouse {
                        run_loop.add_source(source, mode);
                    }
                }
                if let Some((tap, _)) = &mouse {
                    tap.enable();
                }
                if keyboard_allowed() {
                    if keyboard.is_none() {
                        keyboard = keyboard_tap(app.clone());
                        if let Some((_, source)) = &keyboard {
                            run_loop.add_source(source, mode);
                        }
                    }
                    if let Some((tap, _)) = &keyboard {
                        tap.enable();
                    }
                } else if let Some((_, source)) = keyboard.take() {
                    run_loop.remove_source(&source, mode);
                }
            }

            if let Ok(event) = CGEvent::new(mouse_source.clone()) {
                let point = event.location();
                let now = Instant::now();
                let next_counts = button_counts();
                let mut buttons = 0;
                for (index, (old, new)) in counts.iter().zip(next_counts).enumerate() {
                    if *old != new {
                        buttons |= 1 << index;
                    }
                }
                let next_middle = unsafe { CGEventSourceButtonState(SESSION, 2) };
                let mouse_tap_active = mouse.as_ref().is_some_and(|(tap, _)| unsafe {
                    CGEventTapIsEnabled(tap.mach_port().as_concrete_TypeRef())
                });
                if next_middle && !middle_down && !mouse_tap_active {
                    buttons |= 4;
                }
                middle_down = next_middle;
                counts = next_counts;
                if let Some((prior, at)) = previous {
                    let dx = point.x - prior.x;
                    let dy = point.y - prior.y;
                    let distance = dx.hypot(dy);
                    let dt = now.duration_since(at).as_secs_f64();
                    let speed = distance / dt.max(0.01);
                    smoothed_speed = 0.5 * speed + 0.5 * smoothed_speed;
                    if buttons != 0 || (distance >= 1.0 && now.duration_since(feedback_at) >= SAMPLE_INTERVAL) {
                        let _ = app.emit_to("pet", "pet://pointer", PointerFeedback { dx, dy, speed: smoothed_speed, buttons, scroll: 0 });
                        feedback_at = now;
                    }
                    let busy = next_middle || unsafe {
                        deskpet_is_pinching()
                            || CGEventSourceButtonState(SESSION, 0)
                            || CGEventSourceButtonState(SESSION, 1)
                    };
                    if !powered || interacting {
                        follow.finish(&app, now);
                        follow.landing.reset(point, now);
                    } else if busy {
                        follow.finish(&app, now);
                        follow.landing.observe(point, now, true);
                    } else if follow.trip.is_none() && distance > 0.0 && evade_pointer(&window) {
                        // A stationary cursor must not trigger a return trip after evasion.
                        follow.landing.reset(point, now);
                        bounds_revision = None;
                    } else if follow_enabled {
                        follow.update(&app, &window, point, now);
                    } else {
                        follow.finish(&app, now);
                        follow.landing.reset(point, now);
                    }
                }
                previous = Some((point, now));

                let hovered = if dim_enabled && !interacting && follow.trip.is_none() && !unsafe { deskpet_is_pinching() } {
                    let revision = hover.geometry_revision.load(Ordering::Relaxed);
                    if bounds_revision != Some(revision) {
                        hover_bounds = visible_bounds(&window);
                        bounds_revision = Some(revision);
                    }
                    hover_bounds.as_ref().is_some_and(|bounds| contains(bounds, point))
                } else {
                    bounds_revision = None;
                    false
                };
                if hover.hovered.swap(hovered, Ordering::Relaxed) != hovered {
                    let _ = app.emit_to("pet", "pet://hover", hovered);
                }
            }

            let interval = follow.interval();
            if keyboard.is_some() || mouse.is_some() {
                CFRunLoop::run_in_mode(mode, interval, false);
            } else {
                std::thread::sleep(interval);
            }
        }
    }
}
