"""Fetch public article HTML or same-origin editorial figures. Validate each redirect."""

import http.client
import ipaddress
import socket
import ssl
from urllib.parse import quote, urljoin, urlsplit


def fetch_article(url):
    raw, charset, final = fetch(url, {"text/html", "application/xhtml+xml"})
    return raw.decode(charset, errors="replace"), final


def fetch_image(url, article):
    allowed = urlsplit(article)
    return fetch(
        url,
        {"image/jpeg", "image/png", "image/webp"},
        (allowed.scheme, allowed.netloc.lower()),
    )[0]


def fetch(url, mime_types, origin=None):
    for _ in range(6):
        u = urlsplit(url.strip())
        if origin and (u.scheme, u.netloc.lower()) != origin:
            raise ValueError("Editorial image belongs to a different origin.")
        if (
            u.scheme not in {"http", "https"}
            or not u.hostname
            or u.username
            or u.password
            or u.port not in (None, 80, 443)
        ):
            raise ValueError("Enter a public http or https article URL.")
        port = u.port or (443 if u.scheme == "https" else 80)
        host = u.hostname.encode("idna").decode()
        ips = [
            info[4][0]
            for info in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        ]
        if not ips or any(
            not ipaddress.ip_address(ip).is_global
            or ipaddress.ip_address(ip).is_multicast
            for ip in ips
        ):
            raise ValueError("Article URLs must use a public internet address.")
        conn = http.client.HTTPConnection(host, port, timeout=15)
        try:
            sock = socket.create_connection((ips[0], port), timeout=15)
            conn.sock = sock
            if u.scheme == "https":
                conn.sock = ssl.create_default_context().wrap_socket(
                    sock, server_hostname=host
                )
            target = quote(u.path or "/", safe="/%:@!$&'()*+,;=-._~") + (
                "?" + quote(u.query, safe="=&%/:@!$'()*+,;?-._~") if u.query else ""
            )
            conn.request(
                "GET",
                target,
                headers={
                    "User-Agent": "FolioAudio/0.1 (article reader)",
                    "Accept": ", ".join(sorted(mime_types)),
                    "Accept-Encoding": "identity",
                },
            )
            res = conn.getresponse()
            if res.status in (301, 302, 303, 307, 308):
                location = res.getheader("Location")
                if not location:
                    raise ValueError("Redirect has no destination.")
                url = urljoin(url, location)
                continue
            if res.status != 200 or res.headers.get_content_type() not in mime_types:
                raise ValueError(
                    f"The site did not return an article (HTTP {res.status}). Try a saved HTML file or PDF."
                )
            raw = res.read(6_000_001)
            if len(raw) > 6_000_000:
                raise ValueError("Article exceeds the 6 MB limit.")
            return raw, res.headers.get_content_charset() or "utf-8", url
        finally:
            conn.close()
    raise ValueError("Too many article redirects.")
