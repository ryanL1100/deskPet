//! macOS 菜单栏入口。

use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Wry};

use crate::config::{PetConfig, PetModel};

struct TrayControls {
    visibility: CheckMenuItem<Wry>,
    models: Vec<(PetModel, CheckMenuItem<Wry>)>,
}

pub fn sync_visibility(app: &AppHandle, visible: bool) {
    if let Some(controls) = app.try_state::<TrayControls>() {
        let _ = controls.visibility.set_checked(visible);
    }
}

pub fn sync_model(app: &AppHandle, selected: PetModel) {
    if let Some(controls) = app.try_state::<TrayControls>() {
        for (model, item) in &controls.models {
            let _ = item.set_checked(*model == selected);
        }
    }
}

pub fn build(app: &AppHandle, pet: &PetConfig) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "打开设置…", true, None::<&str>)?;
    let visibility = CheckMenuItem::with_id(app, "toggle", "显示桌面宠物", true, false, None::<&str>)?;
    let models: Vec<_> = PetModel::ALL.into_iter().map(|model| {
        let item = CheckMenuItem::with_id(app, model.id(), model.label(), true, model == pet.model, None::<&str>)?;
        Ok::<_, tauri::Error>((model, item))
    }).collect::<tauri::Result<_>>()?;
    let choices: Vec<&dyn IsMenuItem<Wry>> = models.iter().map(|(_, item)| item as &dyn IsMenuItem<Wry>).collect();
    let appearance = Submenu::with_items(app, "切换宠物", true, &choices)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出 DeskPet", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &appearance, &visibility, &separator, &quit])?;
    app.manage(TrayControls { visibility, models });

    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    TrayIconBuilder::with_id("main")
        .icon(icon)
        .icon_as_template(true)
        .tooltip("DeskPet")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => crate::open_settings(app.clone()),
            "toggle" => {
                if let Some(win) = app.get_webview_window("pet") {
                    let visible = win.is_visible().unwrap_or(false);
                    if let Err(error) = crate::set_pet_visible(app.clone(), !visible) {
                        sync_visibility(app, visible);
                        crate::log(app, "warn", "appearance", error);
                    }
                }
            }
            "quit" => {
                app.state::<crate::AppState>().bt.stop();
                app.exit(0);
            }
            id => {
                if let Some(model) = PetModel::ALL.into_iter().find(|model| model.id() == id) {
                    if let Err(error) = crate::set_pet_model(app.clone(), model) {
                        crate::log(app, "warn", "appearance", error);
                        let selected = app.state::<crate::AppState>().cfg.lock().unwrap().pet.model;
                        sync_model(app, selected);
                    }
                }
            }
        })
        .build(app)?;
    Ok(())
}
