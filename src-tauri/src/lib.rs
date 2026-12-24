mod trust;
use futures_util::{SinkExt, StreamExt};
use rustls::{ClientConfig, RootCertStore};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{sync::Arc, time::Duration};
use tauri::{ipc::Channel, State};
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::{connect_async_tls_with_config, tungstenite::Message, Connector};

const CA: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/ca.pem"));
type Result<T> = std::result::Result<T, String>;
type Socket = Mutex<Option<mpsc::Sender<Message>>>;

fn roots() -> Result<RootCertStore> {
    let mut roots = RootCertStore::empty();
    for cert in rustls_pemfile::certs(&mut CA.as_ref()) {
        roots
            .add(cert.map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    }
    if roots.is_empty() {
        return Err("请在构建时提供私有 CA 证书".into());
    }
    Ok(roots)
}
fn endpoint(server: &str, path: &str) -> Result<reqwest::Url> {
    let base = reqwest::Url::parse(server).map_err(|_| "服务器地址无效")?;
    if base.scheme() != "https"
        || base.path() != "/"
        || base.username() != ""
        || base.password().is_some()
        || base.query().is_some()
        || base.fragment().is_some()
        || !path.starts_with("/api/")
    {
        return Err("请使用 HTTPS 服务器地址".into());
    }
    base.join(path).map_err(|e| e.to_string())
}

#[tauri::command]
fn certificate() -> Vec<String> {
    rustls_pemfile::certs(&mut CA.as_ref())
        .flatten()
        .map(|cert| format!("{:X}", Sha256::digest(cert.as_ref())))
        .collect()
}

#[tauri::command]
async fn request(
    server: String,
    path: String,
    method: String,
    body: Option<Value>,
    session: Option<String>,
) -> Result<tauri::ipc::Response> {
    let url = endpoint(&server, &path)?;
    let mut client = reqwest::Client::builder()
        .tls_built_in_root_certs(false)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(90));
    roots()?;
    for cert in rustls_pemfile::certs(&mut CA.as_ref()).flatten() {
        client = client.add_root_certificate(
            reqwest::Certificate::from_der(cert.as_ref()).map_err(|e| e.to_string())?,
        );
    }
    let mut request = client
        .build()
        .map_err(|e| e.to_string())?
        .request(method.parse().map_err(|_| "Invalid method")?, url)
        .header("X-Shell-Version", env!("CARGO_PKG_VERSION"))
        .header("X-Api-Version", "1.0");
    if let Some(session) = session {
        request = request.header("X-App-Session", session);
    }
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().await.map_err(|e| format!("{e:?}"))?;
    let status = response.status().as_u16();
    let mut data = status.to_le_bytes().to_vec();
    data.extend_from_slice(&response.bytes().await.map_err(|e| e.to_string())?);
    Ok(tauri::ipc::Response::new(data))
}

#[tauri::command]
async fn connect(server: String, events: Channel<Value>, state: State<'_, Socket>) -> Result<()> {
    let mut url = endpoint(&server, "/api/")?;
    url.set_scheme("wss").map_err(|_| "Invalid WSS URL")?;
    url.set_path("/ws");
    url.query_pairs_mut()
        .append_pair("shellVersion", env!("CARGO_PKG_VERSION"))
        .append_pair("apiVersion", "1.0");
    let tls =
        ClientConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(|e| e.to_string())?
            .with_root_certificates(roots()?)
            .with_no_client_auth();
    let (socket, _) = connect_async_tls_with_config(
        url.as_str(),
        None,
        false,
        Some(Connector::Rustls(Arc::new(tls))),
    )
    .await
    .map_err(|e| e.to_string())?;
    let (mut tx, mut rx) = socket.split();
    let (send, mut queue) = mpsc::channel::<Message>(64);
    *state.lock().await = Some(send);
    tauri::async_runtime::spawn(async move {
        let mut code = 1006;
        loop {
            tokio::select! {
                outgoing=queue.recv()=>match outgoing {
                    Some(data)=>if tx.send(data).await.is_err(){break},
                    None=>{let _=tx.close().await;break}
                },
                incoming=rx.next()=>match incoming {
                    Some(Ok(Message::Text(data)))=>{let _=events.send(json!({"text":data}));},
                    Some(Ok(Message::Binary(data)))=>{let _=events.send(json!({"bytes":data}));},
                    Some(Ok(Message::Close(frame)))=>{code=frame.map(|f|u16::from(f.code)).unwrap_or(1000);break},
                    Some(Ok(_))=>{},
                    _=>break
                }
            }
        }
        let _ = events.send(json!({"close":code}));
    });
    Ok(())
}

#[tauri::command]
async fn send(
    state: State<'_, Socket>,
    text: Option<String>,
    bytes: Option<Vec<u8>>,
) -> Result<()> {
    let message = match (text, bytes) {
        (Some(data), _) => Message::Text(data),
        (_, Some(data)) => Message::Binary(data),
        _ => {
            state.lock().await.take();
            return Ok(());
        }
    };
    let sender = state.lock().await.clone().ok_or("Disconnected")?;
    sender.send(message).await.map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry>::new("certificate")
            .setup(|app, api| {
                use tauri::Manager;
                app.manage(
                    api.register_android_plugin("com.languageguru.speakmate", "CertificatePlugin")?,
                );
                Ok(())
            })
            .build(),
    );
    builder
        .plugin(tauri_plugin_opener::init())
        .manage(Socket::default())
        .invoke_handler(tauri::generate_handler![
            certificate,
            request,
            connect,
            send,
            trust::install_ca
        ])
        .run(tauri::generate_context!())
        .expect("Unable to start SpeakMate")
}
