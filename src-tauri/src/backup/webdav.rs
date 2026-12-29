use crate::error::{AppError, AppResult};
use crate::llm::network::build_http_client;
use crate::llm::types::ProxyConfig;
use crate::security::keyring_store;
use reqwest::Method;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavConfig {
    pub url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub remote_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavResult {
    pub ok: bool,
    pub status: u16,
    pub message: String,
}

fn load_webdav_password() -> Option<String> {
    keyring_store::get_secret("webdav:password")
        .ok()
        .flatten()
        .filter(|s| !s.is_empty())
}

fn join_dav_url(base: &str, remote_dir: &str, file_name: Option<&str>) -> AppResult<String> {
    let b = base.trim().trim_end_matches('/');
    if !b.starts_with("http://") && !b.starts_with("https://") {
        return Err(AppError::WebDavError("WebDAV URL must start with http:// or https://".into()));
    }
    let dir = remote_dir.trim().trim_matches('/');
    let mut full = if dir.is_empty() {
        b.to_string()
    } else {
        format!("{b}/{dir}")
    };
    if let Some(name) = file_name {
        let safe_name = name.trim_matches('/');
        full = format!("{full}/{safe_name}");
    }
    Ok(full)
}

/// 测试 WebDAV 连通性（PROPFIND Depth: 0）。
pub async fn test_webdav(cfg: &WebDavConfig, proxy: &ProxyConfig) -> AppResult<WebDavResult> {
    let url = join_dav_url(&cfg.url, &cfg.remote_dir, None)?;
    let client = build_http_client(&url, proxy, 25)?;
    let method = Method::from_bytes(b"PROPFIND")
        .map_err(|e| AppError::WebDavError(e.to_string()))?;

    let mut req = client.request(method, &url).header("Depth", "0");
    if !cfg.username.trim().is_empty() {
        req = req.basic_auth(cfg.username.trim(), load_webdav_password());
    }

    let resp = req
        .send()
        .await
        .map_err(|e| AppError::WebDavError(e.to_string()))?;
    let status = resp.status().as_u16();
    if status == 207 || (200..300).contains(&status) {
        Ok(WebDavResult {
            ok: true,
            status,
            message: format!("PROPFIND HTTP {status}"),
        })
    } else {
        Err(AppError::WebDavError(format!("HTTP {status}")))
    }
}

/// 上传归档文件至 WebDAV（PUT，不做多端数据库同步）。
pub async fn upload_archive(
    cfg: &WebDavConfig,
    proxy: &ProxyConfig,
    file_name: &str,
    bytes: Vec<u8>,
) -> AppResult<WebDavResult> {
    let url = join_dav_url(&cfg.url, &cfg.remote_dir, Some(file_name))?;
    let client = build_http_client(&url, proxy, 120)?;

    let mut req = client
        .put(&url)
        .header("Content-Type", "application/zip")
        .body(bytes);
    if !cfg.username.trim().is_empty() {
        req = req.basic_auth(cfg.username.trim(), load_webdav_password());
    }

    let resp = req
        .send()
        .await
        .map_err(|e| AppError::WebDavError(e.to_string()))?;
    let status = resp.status().as_u16();
    if (200..300).contains(&status) {
        Ok(WebDavResult {
            ok: true,
            status,
            message: format!("PUT {file_name} HTTP {status}"),
        })
    } else {
        Err(AppError::WebDavError(format!("PUT failed: HTTP {status}")))
    }
}
