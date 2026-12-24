"""Run as root on the host to set one or two website passwords."""
import getpass
import hashlib
import os
from pathlib import Path
import secrets
import shutil
import tempfile
import time

def encode(password):
    if not password or len(password) < 9:
        raise ValueError("请使用至少 9 位的不同密码，建议随机生成 16 位以上")
    salt = secrets.token_bytes(16)
    key = hashlib.scrypt(password.encode(), salt=salt, n=32768, r=8, p=3,
                         maxmem=64 * 1024 * 1024, dklen=32)
    return "s1:" + salt.hex() + ":" + key.hex()

def apply_hashes(encoded, path=Path("/etc/compute-hub.env")):
    lines = path.read_text().splitlines()
    kept = [line for line in lines if line.partition("=")[0].strip() not in
            ("APP_PASSWORD", "APP_PASSWORD_HASHES")]
    kept.append("APP_PASSWORD_HASHES=" + encoded)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as tmp:
        tmp.write("\n".join(kept) + "\n")
    os.replace(tmp.name, path)

if __name__ == "__main__":
    if os.geteuid() != 0:
        raise SystemExit("使用 sudo python3 deploy/passwords.py")
    first = getpass.getpass("网站密码一：")
    second = getpass.getpass("网站密码二（单密码留空）：")
    if first == second:
        raise SystemExit("密码不能相同")
    records = [encode(x) for x in ([first, second] if second else [first])]
    path = Path("/etc/compute-hub.env")
    folder = Path("/var/backups/compute-hub") / time.strftime("login-%Y%m%d-%H%M%S")
    folder.mkdir(parents=True, exist_ok=False, mode=0o700)
    shutil.copy2(path, folder / "env")
    apply_hashes(",".join(records), path)
    print("已更新网站凭据。用 sudo systemctl restart compute-hub 生效，已有登录会话将结束。")
