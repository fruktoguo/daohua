"""验证源码包对跟踪文件的二次过滤，避免把本机配置或私有挂载写入归档。"""

from pathlib import Path
import runpy
import unittest


allowed = runpy.run_path(str(Path(__file__).with_name("pack-source-snapshot.py")))["allowed"]


class SourceSnapshotTests(unittest.TestCase):
    def test_excludes_local_files(self):
        for name in (
            "", ".", "/abs", "../file", r"D:\app.key", "D:/app.key", "data/backup.sql",
            "config/game-data/.backup/2026/items.json", "Tools/Android-Shell/app/Main.java",
            "src/Private/server/Registration.cs", "frontend/src/private-impl/index.ts",
            "frontend/src/private-cdn/manifest.json", "docs/audits/forum-bugs-pending.md",
            "x/.npmrc", "x/id_ed25519", ".env.production", "secret.PEM", "x/.gradle/file",
            "demo.apk", "demo.AAB", "local.properties", "app.db-wal", "db.sqlite-shm",
            "db.sqlite3-journal", "backup.dump",
        ):
            with self.subTest(name=name):
                self.assertFalse(allowed(name))

    def test_preserves_public_sources(self):
        for name in (
            "frontend/src/private/contract.ts", "frontend/src/data/changelog.ts",
            "src/Server/Clean/Admission/IHelloAdmissionHook.cs", "scripts/verify.sh",
            "config/game-data/manifest.json", "src/Domain/Domain.csproj",
        ):
            with self.subTest(name=name):
                self.assertTrue(allowed(name))


if __name__ == "__main__":
    unittest.main()
