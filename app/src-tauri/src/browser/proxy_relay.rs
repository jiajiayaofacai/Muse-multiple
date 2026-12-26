//! Local loopback authenticating proxy relay (HTTP Basic CONNECT + SOCKS5 RFC 1929).
//! Pure standard library networking, zero unsafe code, zero credential logging.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream, ToSocketAddrs},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

const IO_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_CONCURRENT_CONNS: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum UpstreamScheme {
    Http,
    Socks5,
}

#[derive(Clone, Debug)]
pub(crate) struct UpstreamConfig {
    pub scheme: UpstreamScheme,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
}

impl UpstreamConfig {
    fn authority(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }

    fn connect(&self) -> io::Result<TcpStream> {
        let addr = self
            .authority()
            .to_socket_addrs()?
            .next()
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "代理地址无法解析"))?;
        let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(10))?;
        let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
        let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
        let _ = stream.set_nodelay(true);
        Ok(stream)
    }
}

pub(crate) struct RelayHandle {
    pub port: u16,
    shutdown: Arc<AtomicBool>,
}

impl RelayHandle {
    pub(crate) fn local_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub(crate) fn stop(&self) {
        self.shutdown.store(true, Ordering::Relaxed);
        let _ = TcpStream::connect(("127.0.0.1", self.port));
    }
}

impl Drop for RelayHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

pub(crate) fn basic_auth_header(username: &str, password: &str) -> String {
    let raw = format!("{username}:{password}");
    format!("Basic {}", STANDARD.encode(raw.as_bytes()))
}

pub(crate) fn start(config: UpstreamConfig) -> io::Result<RelayHandle> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    let shutdown = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&shutdown);
    let active = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    thread::Builder::new()
        .name(format!("muse-proxy-relay-{port}"))
        .spawn(move || {
            for incoming in listener.incoming() {
                if flag.load(Ordering::Relaxed) {
                    break;
                }
                let Ok(client) = incoming else {
                    continue;
                };
                if active.load(Ordering::Relaxed) >= MAX_CONCURRENT_CONNS {
                    continue;
                }
                let cfg = config.clone();
                let count = Arc::clone(&active);
                count.fetch_add(1, Ordering::Relaxed);
                let _ = thread::spawn(move || {
                    let _ = handle_client(client, &cfg);
                    count.fetch_sub(1, Ordering::Relaxed);
                });
            }
        })?;
    Ok(RelayHandle { port, shutdown })
}

fn handle_client(mut client: TcpStream, config: &UpstreamConfig) -> io::Result<()> {
    let _ = client.set_read_timeout(Some(IO_TIMEOUT));
    let _ = client.set_write_timeout(Some(IO_TIMEOUT));
    let _ = client.set_nodelay(true);

    let (request_line, headers) = read_http_head(&mut client)?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    let version = parts.next().unwrap_or("HTTP/1.1");
    if method.is_empty() || target.is_empty() {
        return Ok(());
    }

    let upstream = match config.scheme {
        UpstreamScheme::Http => {
            forward_via_http(&mut client, config, method, target, version, &headers)?
        }
        UpstreamScheme::Socks5 => {
            if !method.eq_ignore_ascii_case("CONNECT") {
                send_error(
                    &mut client,
                    "501 Not Implemented",
                    "SOCKS5 relay only supports CONNECT",
                )?;
                return Ok(());
            }
            let (host, port) = parse_host_port(target)?;
            let tunnel = open_socks5_tunnel(config, &host, port)?;
            client.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")?;
            client.flush()?;
            Some(tunnel)
        }
    };
    if let Some(upstream) = upstream {
        relay_bidirectional(client, upstream);
    }
    Ok(())
}

fn forward_via_http(
    client: &mut TcpStream,
    config: &UpstreamConfig,
    method: &str,
    target: &str,
    version: &str,
    headers: &[String],
) -> io::Result<Option<TcpStream>> {
    let mut upstream = config.connect()?;
    let auth = basic_auth_header(&config.username, &config.password);
    write!(upstream, "{method} {target} {version}\r\n")?;
    for line in headers {
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("proxy-authorization:") || lower.starts_with("proxy-connection:") {
            continue;
        }
        write!(upstream, "{line}\r\n")?;
    }
    write!(upstream, "Proxy-Authorization: {auth}\r\n\r\n")?;
    upstream.flush()?;

    if method.eq_ignore_ascii_case("CONNECT") {
        let (status_line, resp_headers) = read_http_head(&mut upstream)?;
        if status_line.contains(" 407 ") || status_line.ends_with(" 407") {
            send_error(
                client,
                "407 Proxy Authentication Required",
                "上游代理认证失败（407）",
            )?;
            return Ok(None);
        }
        if !status_line.contains(" 200 ") && !status_line.ends_with(" 200") {
            send_error(client, "502 Bad Gateway", "上游代理拒绝建立隧道")?;
            return Ok(None);
        }
        write!(client, "{status_line}\r\n")?;
        for h in resp_headers {
            write!(client, "{h}\r\n")?;
        }
        client.write_all(b"\r\n")?;
        client.flush()?;
    }
    Ok(Some(upstream))
}

fn open_socks5_tunnel(
    config: &UpstreamConfig,
    target_host: &str,
    target_port: u16,
) -> io::Result<TcpStream> {
    let mut upstream = config.connect()?;
    let use_auth = !config.username.is_empty() || !config.password.is_empty();
    if use_auth {
        upstream.write_all(&[0x05, 0x02, 0x00, 0x02])?;
    } else {
        upstream.write_all(&[0x05, 0x01, 0x00])?;
    }
    upstream.flush()?;
    let mut method_resp = [0u8; 2];
    upstream.read_exact(&mut method_resp)?;
    if method_resp[0] != 0x05 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "SOCKS5 版本不匹配",
        ));
    }
    if method_resp[1] == 0x02 {
        let user = config.username.as_bytes();
        let pass = config.password.as_bytes();
        if user.len() > 255 || pass.len() > 255 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "代理认证信息过长",
            ));
        }
        let mut req = Vec::with_capacity(3 + user.len() + pass.len());
        req.push(0x01);
        req.push(user.len() as u8);
        req.extend_from_slice(user);
        req.push(pass.len() as u8);
        req.extend_from_slice(pass);
        upstream.write_all(&req)?;
        upstream.flush()?;
        let mut auth_resp = [0u8; 2];
        upstream.read_exact(&mut auth_resp)?;
        if auth_resp[1] != 0x00 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "SOCKS5 代理认证失败（RFC 1929）",
            ));
        }
    } else if method_resp[1] != 0x00 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "SOCKS5 不支持协商的认证方式",
        ));
    }

    let host_bytes = target_host.as_bytes();
    if host_bytes.is_empty() || host_bytes.len() > 255 {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "目标主机无效"));
    }
    let mut req = Vec::with_capacity(7 + host_bytes.len());
    req.extend_from_slice(&[0x05, 0x01, 0x00, 0x03, host_bytes.len() as u8]);
    req.extend_from_slice(host_bytes);
    req.extend_from_slice(&target_port.to_be_bytes());
    upstream.write_all(&req)?;
    upstream.flush()?;

    let mut head = [0u8; 4];
    upstream.read_exact(&mut head)?;
    if head[0] != 0x05 || head[1] != 0x00 {
        return Err(io::Error::new(
            io::ErrorKind::ConnectionRefused,
            "SOCKS5 CONNECT 失败",
        ));
    }
    let discard = match head[3] {
        0x01 => 4 + 2,
        0x04 => 16 + 2,
        0x03 => {
            let mut len = [0u8; 1];
            upstream.read_exact(&mut len)?;
            usize::from(len[0]) + 2
        }
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "SOCKS5 响应地址无效",
            ));
        }
    };
    let mut sink = vec![0u8; discard];
    upstream.read_exact(&mut sink)?;
    Ok(upstream)
}

fn parse_host_port(target: &str) -> io::Result<(String, u16)> {
    if let Some(rest) = target.strip_prefix('[') {
        let (host, port_str) = rest.split_once("]:").ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "无效的 IPv6 CONNECT 目标")
        })?;
        let port = port_str
            .parse::<u16>()
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "无效端口"))?;
        return Ok((host.to_owned(), port));
    }
    let (host, port_str) = target
        .rsplit_once(':')
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "无效的 CONNECT 目标"))?;
    let port = port_str
        .parse::<u16>()
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "无效端口"))?;
    Ok((host.to_owned(), port))
}

fn read_http_head(stream: &mut TcpStream) -> io::Result<(String, Vec<String>)> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut total = 0usize;
    let mut first = String::new();
    let read = reader.read_line(&mut first)?;
    if read == 0 {
        return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "空请求或响应"));
    }
    total += read;
    let first = first.trim_end_matches(['\r', '\n']).to_owned();
    let mut headers = Vec::new();
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line)?;
        total += n;
        if n == 0 || total > MAX_HEADER_BYTES {
            break;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        headers.push(trimmed.to_owned());
    }
    Ok((first, headers))
}

fn send_error(client: &mut TcpStream, status: &str, message: &str) -> io::Result<()> {
    let body = message.as_bytes();
    write!(
        client,
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )?;
    client.write_all(body)?;
    client.flush()
}

fn relay_bidirectional(mut a: TcpStream, mut b: TcpStream) {
    let (Ok(mut a_read), Ok(mut b_write)) = (a.try_clone(), b.try_clone()) else {
        return;
    };
    let forward = thread::spawn(move || {
        let _ = io::copy(&mut a_read, &mut b_write);
        let _ = b_write.shutdown(std::net::Shutdown::Write);
    });
    let _ = io::copy(&mut b, &mut a);
    let _ = a.shutdown(std::net::Shutdown::Write);
    let _ = forward.join();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basic_auth_header_matches_rfc7617() {
        assert_eq!(basic_auth_header("user", "pass"), "Basic dXNlcjpwYXNz");
    }

    #[test]
    fn http_connect_relay_injects_basic_auth_and_surfaces_407() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            for idx in 0..2 {
                let (mut conn, _) = upstream.accept().unwrap();
                let (line, headers) = read_http_head(&mut conn).unwrap();
                assert_eq!(line, "CONNECT target.example:443 HTTP/1.1");
                let auth = headers
                    .iter()
                    .find(|h| h.to_ascii_lowercase().starts_with("proxy-authorization:"))
                    .cloned()
                    .unwrap();
                if idx == 0 {
                    assert_eq!(auth, "Proxy-Authorization: Basic dXNlcjpzZWNyZXQ=");
                    conn.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                        .unwrap();
                    let mut buf = [0u8; 4];
                    conn.read_exact(&mut buf).unwrap();
                    assert_eq!(&buf, b"ping");
                    conn.write_all(b"pong").unwrap();
                } else {
                    conn.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")
                        .unwrap();
                }
            }
        });

        let relay = start(UpstreamConfig {
            scheme: UpstreamScheme::Http,
            host: "127.0.0.1".into(),
            port: upstream_port,
            username: "user".into(),
            password: "secret".into(),
        })
        .unwrap();

        let mut c1 = TcpStream::connect(("127.0.0.1", relay.port)).unwrap();
        c1.write_all(b"CONNECT target.example:443 HTTP/1.1\r\nHost: target.example:443\r\n\r\n")
            .unwrap();
        let (st1, _) = read_http_head(&mut c1).unwrap();
        assert!(st1.contains("200"));
        c1.write_all(b"ping").unwrap();
        let mut resp = [0u8; 4];
        c1.read_exact(&mut resp).unwrap();
        assert_eq!(&resp, b"pong");
        drop(c1);

        let mut c2 = TcpStream::connect(("127.0.0.1", relay.port)).unwrap();
        c2.write_all(b"CONNECT target.example:443 HTTP/1.1\r\nHost: target.example:443\r\n\r\n")
            .unwrap();
        let (st2, _) = read_http_head(&mut c2).unwrap();
        assert!(st2.contains("407"));
        relay.stop();
        server.join().unwrap();
    }

    #[test]
    fn socks5_relay_authenticates_via_rfc1929() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let mut greeting = [0u8; 4];
            conn.read_exact(&mut greeting).unwrap();
            assert_eq!(greeting, [0x05, 0x02, 0x00, 0x02]);
            conn.write_all(&[0x05, 0x02]).unwrap();
            let mut auth = [0u8; 10];
            conn.read_exact(&mut auth).unwrap();
            assert_eq!(&auth[0..2], &[0x01, 0x03]);
            assert_eq!(&auth[2..5], b"usr");
            assert_eq!(auth[5], 0x04);
            assert_eq!(&auth[6..10], b"pass");
            conn.write_all(&[0x01, 0x00]).unwrap();
            let mut req_head = [0u8; 5];
            conn.read_exact(&mut req_head).unwrap();
            assert_eq!(&req_head[0..4], &[0x05, 0x01, 0x00, 0x03]);
            let mut rest = vec![0u8; usize::from(req_head[4]) + 2];
            conn.read_exact(&mut rest).unwrap();
            conn.write_all(&[0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0])
                .unwrap();
            let mut ping = [0u8; 2];
            conn.read_exact(&mut ping).unwrap();
            assert_eq!(&ping, b"hi");
            conn.write_all(b"ok").unwrap();
        });

        let relay = start(UpstreamConfig {
            scheme: UpstreamScheme::Socks5,
            host: "127.0.0.1".into(),
            port: upstream_port,
            username: "usr".into(),
            password: "pass".into(),
        })
        .unwrap();

        let mut c = TcpStream::connect(("127.0.0.1", relay.port)).unwrap();
        c.write_all(b"CONNECT muse.ai:443 HTTP/1.1\r\nHost: muse.ai:443\r\n\r\n")
            .unwrap();
        let (st, _) = read_http_head(&mut c).unwrap();
        assert!(st.contains("200"));
        c.write_all(b"hi").unwrap();
        let mut resp = [0u8; 2];
        c.read_exact(&mut resp).unwrap();
        assert_eq!(&resp, b"ok");
        relay.stop();
        server.join().unwrap();
    }
}
