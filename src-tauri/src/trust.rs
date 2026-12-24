use super::{Result, CA};
use tauri::AppHandle;

#[tauri::command]
pub async fn install_ca(app: AppHandle, server: String) -> Result<()> {
    let cert = rustls_pemfile::certs(&mut CA.as_ref())
        .next()
        .ok_or("缺少 CA 证书")?
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        use tauri_plugin_opener::OpenerExt;
        let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join("SpeakMate.cer");
        std::fs::write(&path, cert.as_ref()).map_err(|e| e.to_string())?;
        app.opener()
            .open_path(path.to_string_lossy(), None::<&str>)
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let plugin = app.state::<tauri::plugin::PluginHandle<tauri::Wry>>();
        plugin
            .run_mobile_plugin_async::<()>("install", serde_json::json!({"der":cert.as_ref()}))
            .await
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "ios")]
    {
        use tauri_plugin_opener::OpenerExt;
        let url = super::endpoint(&server, "/api/ca.mobileconfig")?;
        app.opener()
            .open_url(url.as_str(), None::<&str>)
            .map_err(|e| e.to_string())?;
    }
    let _ = (app, server, cert);
    Ok(())
}
