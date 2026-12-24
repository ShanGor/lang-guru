#!/usr/bin/env bash
set -eu
umask 077
dir="${SPEAKMATE_TLS_DIR:-$HOME/.config/speakmate/tls}"
mkdir -p "$dir"
cd "$dir"
case "${1:-}" in
  root)
    test ! -e ca.key && test ! -e ca.crt || { echo "CA already exists"; exit 1; }
    openssl req -new -x509 -newkey rsa:3072 -nodes -days 3650 -keyout ca.key -out ca.crt \
      -subj '/C=CN/ST=Guangdong/L=Guangzhou/O=sam-pc/CN=sam-pc Private CA' -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
      -addext 'keyUsage=critical,keyCertSign,cRLSign'
    openssl x509 -in ca.crt -noout -fingerprint -sha256 ;;
  profile)
    root_id=$(cat /proc/sys/kernel/random/uuid)
    payload_id=$(cat /proc/sys/kernel/random/uuid)
    data=$(openssl x509 -in ca.crt -outform DER | openssl base64 -A)
    cat > ca.mobileconfig <<PROFILE
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>PayloadType</key><string>Configuration</string><key>PayloadVersion</key><integer>1</integer>
<key>PayloadDisplayName</key><string>SpeakMate</string><key>PayloadUUID</key><string>$root_id</string>
<key>PayloadIdentifier</key><string>com.languageguru.profile</string>
<key>PayloadContent</key><array><dict>
<key>PayloadType</key><string>com.apple.security.root</string><key>PayloadVersion</key><integer>1</integer>
<key>PayloadDisplayName</key><string>SpeakMate Private CA</string><key>PayloadUUID</key><string>$payload_id</string>
<key>PayloadIdentifier</key><string>com.languageguru.root</string>
<key>PayloadContent</key><data>$data</data></dict></array></dict></plist>
PROFILE
    ;;
  issue)
    test -n "${2:-}" || { echo "Supply SANs, e.g. DNS:localhost,IP:127.0.0.1"; exit 1; }
    name="server-$(date +%s)"
    openssl req -new -newkey rsa:2048 -nodes -keyout "$name.key" -out "$name.csr" \
      -subj '/C=CN/ST=Guangdong/L=Guangzhou/O=sam-pc/CN=sam-pc'
    openssl x509 -req -in "$name.csr" -CA ca.crt -CAkey ca.key -CAcreateserial -days 365 -out "$name.crt" \
      -extfile <(printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' "$2")
    openssl verify -CAfile ca.crt "$name.crt"
    ln -sfn "$name.crt" server.crt
    ln -sfn "$name.key" server.key ;;
  *) echo "Usage: tls.sh root | issue SAN-list"; exit 1 ;;
esac
