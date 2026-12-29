"""仅从本次提交与其固定的 YuoCore 对象打包源码，不遍历工作区或跟随软链接。"""

from datetime import datetime, timedelta, timezone
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
import tarfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


SKIP_DIRS = {
    ".git", ".forge", ".idea", ".vs", ".vite", ".gradle", ".backup", "artifacts", "bin", "obj", "dist",
    "node_modules", "coverage", "private-impl", "private-cdn", "private-ops", "testresults",
}
SKIP_TYPES = {
    ".webp", ".png", ".jpg", ".jpeg", ".gif", ".ico", ".avif", ".bmp", ".mp4",
    ".woff", ".woff2", ".ttf", ".otf", ".env", ".pem", ".key", ".pfx", ".p12",
    ".keystore", ".jks", ".apk", ".aab", ".log", ".dump", ".bak", ".sqlite", ".sqlite3", ".db",
}


def allowed(name: str) -> bool:
    path = PurePosixPath(name.lower())
    return (bool(path.parts) and not path.is_absolute() and "\\" not in name and ":" not in name and ".." not in path.parts
            and path.parts[0] not in {"data", "art", "output", "temp"}
            and path.parts[:2] not in {("src", "private"), ("tools", "android-shell")}
            and SKIP_DIRS.isdisjoint(path.parts)
            and path.suffix not in SKIP_TYPES and not path.name.startswith(".env")
            and not path.suffix.startswith((".db-", ".sqlite-", ".sqlite3-"))
            and path.name not in {"snapshot_meta.txt", "id_rsa", "id_ed25519", ".npmrc",
                                  "local.properties", "forum-bugs-pending.md"})


def add_commit(output: ZipFile, directory: Path, revision: str, prefix: str = "") -> None:
    # Git 负责读取跟踪内容。即便检出后生成了凭据、工作区副本或私有挂载，也不会进入输入流。
    command = ["git", "archive", "--format=tar", revision, "--", ".", ":(exclude)art"]
    with subprocess.Popen(command, cwd=directory, stdout=subprocess.PIPE) as archive:
        with tarfile.open(fileobj=archive.stdout, mode="r|") as entries:
            for item in entries:
                if not item.isfile() or not allowed(item.name):
                    continue
                date = datetime.fromtimestamp(item.mtime, timezone.utc)
                info = ZipInfo(prefix + item.name, date.timetuple()[:6])
                info.create_system = 3
                info.external_attr = (0o100000 | item.mode) << 16
                with entries.extractfile(item) as data:
                    output.writestr(info, data.read(), compress_type=ZIP_DEFLATED, compresslevel=9)
        archive.stdout.read()
        if archive.wait():
            raise RuntimeError("读取 Git 提交归档失败")


def pack(target: Path) -> None:
    root = Path(__file__).resolve().parents[1]
    revision = os.environ["GITHUB_SHA"]
    include_core = os.environ["INCLUDE_YUOCORE"] == "true"
    now = datetime.now(timezone.utc).replace(microsecond=0)
    metadata = (
        f"repository={os.environ['GITHUB_REPOSITORY']}\n"
        f"ref={os.environ['GITHUB_REF_NAME']}\nsha={revision}\n"
        f"generated_at_utc={now.strftime('%Y-%m-%dT%H:%M:%SZ')}\n"
        f"generated_at_cst={now.astimezone(timezone(timedelta(hours=8))).isoformat()}\n"
        f"submodule_yuocore_present={str(include_core).lower()}\n"
    )
    with ZipFile(target, "w", ZIP_DEFLATED) as output:
        add_commit(output, root, revision)
        if include_core:
            pinned = subprocess.check_output(
                ["git", "rev-parse", f"{revision}:vendor/YuoCore"], cwd=root, text=True
            ).strip()
            add_commit(output, root / "vendor/YuoCore", pinned, "vendor/YuoCore/")
        output.writestr("SNAPSHOT_META.txt", metadata)


if __name__ == "__main__":
    pack(Path(sys.argv[1]))
