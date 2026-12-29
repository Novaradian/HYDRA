// Address of an OpenAI-compatible AI server (Ollama, LM Studio, llama.cpp, vLLM, OpenRouter, Groq …).
// The user types the base address, e.g. http://localhost:11434/v1. Plain http:// is allowed only for this PC or the
// user's own network, so an API key never crosses the internet unencrypted. No user name or password in the address.

/// full address for `path` ("chat/completions" or "models") under the user's base address
pub fn compat_endpoint(base: &str, path: &str) -> Result<String, String> {
    let b = base.trim();
    if b.is_empty() { return Err("Enter the server address, e.g. http://localhost:11434/v1".into()); }
    if b.len() > 300 || b.chars().any(|c| c.is_whitespace() || c.is_control()) { return Err("That does not look like a server address".into()); }
    let lower = b.to_ascii_lowercase();
    let (secure, rest) = if lower.starts_with("https://") { (true, &b[8..]) } else if lower.starts_with("http://") { (false, &b[7..]) } else {
        return Err("The address must start with http:// or https://".into());
    };
    if rest.contains('?') || rest.contains('#') { return Err("Leave out anything after ? or # in the address".into()); }
    let host_port = rest.split('/').next().unwrap_or("");
    if host_port.is_empty() { return Err("The address has no server name".into()); }
    if host_port.contains('@') { return Err("Put the key in the key field, not in the address".into()); }
    let host = host_of(host_port);
    if host.is_empty() { return Err("The address has no server name".into()); }
    if !secure && !is_local(&host) { return Err("Use https:// for a server on the internet. http:// is only for this PC or your own network.".into()); }
    let mut root = b.trim_end_matches('/').to_string();
    for tail in ["/chat/completions", "/models"] { if root.to_ascii_lowercase().ends_with(tail) { root.truncate(root.len() - tail.len()); } }
    let root = root.trim_end_matches('/');
    Ok(format!("{}/{}", root, path.trim_start_matches('/')))
}

fn host_of(host_port: &str) -> String {
    let h = host_port.to_ascii_lowercase();
    if let Some(r) = h.strip_prefix('[') { return r.split(']').next().unwrap_or("").to_string(); } // [::1]:8080
    h.rsplit_once(':').map(|(a, p)| if p.chars().all(|c| c.is_ascii_digit()) { a.to_string() } else { h.clone() }).unwrap_or(h.clone())
}

/// this PC or a private network address (RFC 1918, loopback, link-local, .local / .lan names)
pub fn is_local(host: &str) -> bool {
    let h = host.trim_end_matches('.');
    if h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local") || h.ends_with(".lan") || h.ends_with(".home.arpa") { return true; }
    if let Ok(ip) = h.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v) => v.is_loopback() || v.is_private() || v.is_link_local(),
            std::net::IpAddr::V6(v) => v.is_loopback() || (v.segments()[0] & 0xfe00) == 0xfc00 || (v.segments()[0] & 0xffc0) == 0xfe80,
        };
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn local_servers() {
        assert_eq!(compat_endpoint("http://localhost:11434/v1", "chat/completions").unwrap(), "http://localhost:11434/v1/chat/completions");
        assert_eq!(compat_endpoint("http://127.0.0.1:1234/v1/", "models").unwrap(), "http://127.0.0.1:1234/v1/models");
        assert_eq!(compat_endpoint("http://192.168.1.20:8080/v1", "chat/completions").unwrap(), "http://192.168.1.20:8080/v1/chat/completions");
        assert_eq!(compat_endpoint("http://[::1]:8000/v1", "models").unwrap(), "http://[::1]:8000/v1/models");
        assert_eq!(compat_endpoint("http://gpu-box.local:8000", "models").unwrap(), "http://gpu-box.local:8000/models");
        assert!(compat_endpoint("http://10.0.0.5/v1", "models").is_ok());
        assert!(compat_endpoint("http://172.20.1.1/v1", "models").is_ok());
    }
    #[test] fn internet_needs_https() {
        assert_eq!(compat_endpoint("https://openrouter.ai/api/v1", "chat/completions").unwrap(), "https://openrouter.ai/api/v1/chat/completions");
        assert!(compat_endpoint("http://openrouter.ai/api/v1", "models").is_err());
        assert!(compat_endpoint("http://8.8.8.8/v1", "models").is_err());
        assert!(compat_endpoint("http://172.32.0.1/v1", "models").is_err());
        assert!(compat_endpoint("http://localhost.evil.com/v1", "models").is_err());
    }
    #[test] fn pasted_full_address_is_trimmed() {
        assert_eq!(compat_endpoint("https://api.example.com/v1/chat/completions", "chat/completions").unwrap(), "https://api.example.com/v1/chat/completions");
        assert_eq!(compat_endpoint("HTTPS://Api.Example.com/v1/models/", "models").unwrap(), "HTTPS://Api.Example.com/v1/models");
    }
    #[test] fn bad_addresses() {
        for b in ["", "   ", "localhost:11434", "ftp://x/v1", "file:///etc/passwd", "https://user:pw@api.example.com/v1", "https://api.example.com/v1?key=1", "https://api.example.com/v1#x", "https://exa mple.com", "https:///v1", "http://"] {
            assert!(compat_endpoint(b, "models").is_err(), "should refuse {}", b);
        }
    }
}
