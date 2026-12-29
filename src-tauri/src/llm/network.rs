use crate::error::{AppError, AppResult};
use crate::llm::types::ProxyConfig;
use reqwest::{Client, Proxy, Url};
use std::net::IpAddr;
use std::time::Duration;

/// 识别本机 / 局域网模型服务地址（自动绕过代理并放宽超时）。
pub fn is_local_or_lan_url(raw_url: &str) -> bool {
    let Ok(parsed) = Url::parse(raw_url) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let lower = host.trim_matches(['[', ']']).to_lowercase();
    if lower == "localhost" || lower.ends_with(".local") {
        return true;
    }
    if let Ok(ip) = lower.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback()
                    || v4.is_private()
                    || v4.octets()[0] == 10
                    || (v4.octets()[0] == 172 && (16..=31).contains(&v4.octets()[1]))
                    || (v4.octets()[0] == 192 && v4.octets()[1] == 168)
            }
            IpAddr::V6(v6) => v6.is_loopback(),
        };
    }
    false
}

/// 构造 HTTP 客户端：对本机 / 局域网端点自动直连，对公网按用户代理配置走 HTTP / SOCKS5。
/// `timeout_secs == 0` 表示流式模式不设总时长硬上限，仅保留连接超时并由调用方控制单包空闲超时。
pub fn build_http_client(
    target_url: &str,
    proxy: &ProxyConfig,
    timeout_secs: u64,
) -> AppResult<Client> {
    let mut builder = Client::builder().connect_timeout(Duration::from_secs(30));
    if timeout_secs > 0 {
        builder = builder.timeout(Duration::from_secs(timeout_secs));
    }

    if proxy.enabled && !is_local_or_lan_url(target_url) {
        let host = proxy.host.trim();
        if !host.is_empty() && proxy.port > 0 {
            let scheme = if proxy.proxy_type.eq_ignore_ascii_case("socks5") {
                "socks5h"
            } else {
                "http"
            };
            let proxy_url = format!("{scheme}://{host}:{port}", port = proxy.port);
            let reqwest_proxy =
                Proxy::all(&proxy_url).map_err(|e| AppError::LlmInvalidUrl(e.to_string()))?;
            builder = builder.proxy(reqwest_proxy);
        }
    } else {
        builder = builder.no_proxy();
    }

    builder
        .build()
        .map_err(|e| AppError::LlmNetworkError(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_local_and_lan_hosts_accurately() {
        assert!(is_local_or_lan_url("http://127.0.0.1:11434/v1"));
        assert!(is_local_or_lan_url("http://localhost:1234/v1"));
        assert!(is_local_or_lan_url("http://192.168.1.20:11434/v1"));
        assert!(is_local_or_lan_url("http://10.0.0.5:8080/v1"));
        assert!(is_local_or_lan_url("http://mac-studio.local:11434/v1"));
        assert!(!is_local_or_lan_url("https://api.deepseek.com"));
        assert!(!is_local_or_lan_url("https://api.openai.com/v1"));
    }
}
