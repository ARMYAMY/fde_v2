"""Render one HTTPS-only, same-host fallback. Never installs or reloads services."""
import argparse
import ipaddress
from pathlib import Path
import re


def render(address, hostname):
    ipaddress.IPv4Address(address)
    if not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?", hostname):
        raise ValueError("invalid hostname")
    # No user-controlled directives, paths, ports or upstream destinations.
    return '''pid /run/fde-proxy/nginx.pid;
error_log stderr crit;
events { worker_connections 256; }
http {
  default_type application/octet-stream;
  server_tokens off;
  log_format safe '$remote_addr $request_method $uri $status $body_bytes_sent $request_time';
  access_log syslog:server=unix:/dev/log,tag=fde_entry safe;
  client_body_temp_path /run/fde-proxy/client;
  proxy_temp_path /run/fde-proxy/proxy;
  fastcgi_temp_path /run/fde-proxy/fastcgi;
  uwsgi_temp_path /run/fde-proxy/uwsgi;
  scgi_temp_path /run/fde-proxy/scgi;
  client_max_body_size 50m;
  client_header_timeout 15s;
  client_body_timeout 60s;
  keepalive_timeout 30s;
  send_timeout 60s;
  server {
    listen ADDRESS:443 ssl default_server;
    server_name HOSTNAME;
    ssl_certificate /etc/fde/tls/integration.crt;
    ssl_certificate_key /etc/fde/tls/integration.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    if ($host != "HOSTNAME") { return 421; }
    add_header X-Content-Type-Options nosniff always;
    location = /api/project-files/upload {
      client_max_body_size 51456k;
      proxy_pass http://127.0.0.1:18080;
      proxy_http_version 1.1;
      proxy_set_header Host HOSTNAME;
      proxy_set_header X-Forwarded-Host HOSTNAME;
      proxy_set_header X-Forwarded-Proto https;
      proxy_set_header X-Forwarded-For $remote_addr;
      proxy_set_header X-Real-IP $remote_addr;
      proxy_set_header Forwarded "";
      proxy_set_header Connection "";
      proxy_connect_timeout 5s;
      proxy_send_timeout 60s;
      proxy_read_timeout 120s;
      proxy_request_buffering on;
      proxy_buffering off;
      proxy_redirect off;
    }
    location / {
      proxy_pass http://127.0.0.1:18080;
      proxy_http_version 1.1;
      proxy_set_header Host HOSTNAME;
      proxy_set_header X-Forwarded-Host HOSTNAME;
      proxy_set_header X-Forwarded-Proto https;
      proxy_set_header X-Forwarded-For $remote_addr;
      proxy_set_header X-Real-IP $remote_addr;
      proxy_set_header Forwarded "";
      proxy_set_header Connection "";
      proxy_connect_timeout 5s;
      proxy_send_timeout 60s;
      proxy_read_timeout 120s;
      proxy_request_buffering on;
      proxy_buffering off;
      proxy_redirect off;
    }
  }
}
'''.replace("ADDRESS", address).replace("HOSTNAME", hostname)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--address", required=True)
    parser.add_argument("--hostname", required=True)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    with args.output.open("x", encoding="utf-8", newline="\n") as stream:
        stream.write(render(args.address, args.hostname))
