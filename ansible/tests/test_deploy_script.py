import os
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


class DeployScriptTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.log = self.root / "log"
        self.env = dict(os.environ, PATH=f"{self.bin}:/usr/bin:/bin",
                        TMPDIR=str(self.root), TEST_LOG=str(self.log))
        self.stub("az", '''
case "$1 $2 $3" in
  "storage account list")
    printf '%s\\n' /subscriptions/test/resourceGroups/test/providers/Microsoft.Storage/storageAccounts/first
    [ "${TEST_ACCOUNTS:-one}" = two ] && printf '%s\\n' /subscriptions/test/resourceGroups/test/providers/Microsoft.Storage/storageAccounts/second
    exit 0 ;;
  "storage container-rm list")
    [ "${TEST_MATCH:-yes}" = yes ] && printf '%s\\n' test-deployment
    exit 0 ;;
  "storage blob download")
    printf '%s\\n' "$*" >> "$TEST_LOG"
    [ "${TEST_FAIL_DOWNLOAD:-no}" = yes ] && exit 1
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --file ]; then shift; printf 'test data\\n' > "$1"; break; fi
      shift
    done
    exit 0 ;;
esac
exit 1
''')
        self.stub("git", '''
find "$TMPDIR" -path '*/files/*' -type f -printf '%m %P\\n' >> "$TEST_LOG"
printf 'git umask: %s\\n' "$(umask)" >> "$TEST_LOG"
exit 1
''')
        for command in ("python3", "ansible-galaxy", "ansible-playbook", "docker"):
            self.stub(command, "exit 0\n")

    def stub(self, name, body):
        path = self.bin / name
        path.write_text("#!/bin/sh\n" + body)
        path.chmod(0o755)

    def run_deploy(self, *args):
        return subprocess.run([str(ROOT / "deploy"), *args], env=self.env,
                              text=True, capture_output=True)

    def assert_cleaned(self):
        self.assertEqual([], list(self.root.glob("katavti-deploy.*")))

    def test_requires_valid_explicit_container(self):
        for args in ((), ("--files-from",), ("--files-from", "bad/name"),
                     ("--files-from", "valid", "extra")):
            with self.subTest(args=args):
                self.assertNotEqual(0, self.run_deploy(*args).returncode)
        self.assertFalse(self.log.exists())

    def test_downloads_private_files_and_cleans_up(self):
        result = self.run_deploy("--files-from", "test-deployment")
        self.assertNotEqual(0, result.returncode)  # git stub stops before deployment
        log = self.log.read_text()
        self.assertIn("--name hosts.yml", log)
        self.assertIn("--name group_vars/all.yml", log)
        self.assertEqual(2, log.count("--auth-mode login"))
        self.assertEqual(2, log.count("600 "))
        self.assertIn("git umask: 0022", log)
        self.assert_cleaned()

    def test_missing_or_ambiguous_container_stops_before_download(self):
        for setting, value, message in (("TEST_MATCH", "no", "not found"),
                                        ("TEST_ACCOUNTS", "two", "multiple")):
            with self.subTest(setting=setting):
                self.env[setting] = value
                result = self.run_deploy("--files-from", "test-deployment")
                self.assertNotEqual(0, result.returncode)
                self.assertIn(message, result.stderr)
                self.assertFalse(self.log.exists())
                self.assert_cleaned()
                del self.env[setting]

    def test_download_failure_stops_and_cleans_up(self):
        self.env["TEST_FAIL_DOWNLOAD"] = "yes"
        result = self.run_deploy("--files-from", "test-deployment")
        self.assertNotEqual(0, result.returncode)
        self.assertEqual(1, self.log.read_text().count("storage blob download"))
        self.assert_cleaned()
