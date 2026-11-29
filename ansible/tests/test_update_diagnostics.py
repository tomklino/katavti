import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
DIAGNOSTICS = ROOT / "roles/katavti_update/tasks/diagnostics.yml"


@unittest.skipUnless(shutil.which("ansible-playbook"), "ansible-playbook is not installed")
class UpdateDiagnosticsTest(unittest.TestCase):
    def test_reports_health_logs_and_best_effort_errors(self):
        with tempfile.TemporaryDirectory() as directory:
            temp = Path(directory)
            docker = temp / "docker"
            docker.write_text("""#!/usr/bin/env python3
import sys
args = sys.argv[1:]
if args[0] == 'inspect' and args[-1] == 'candidate-server':
    print('{"Status":"running","OOMKilled":false,"Health":{"Status":"unhealthy","Log":[{"Output":"wget: connection refused"}]}}')
elif args[0] == 'logs' and args[-1] == 'candidate-server':
    print('server startup error', file=sys.stderr)
else:
    print('simulated diagnostic failure', file=sys.stderr)
    sys.exit(1)
""")
            docker.chmod(0o755)
            playbook = temp / "playbook.yml"
            playbook.write_text(f"""---
- hosts: localhost
  gather_facts: false
  vars:
    katavti_update_server_container: candidate-server
    katavti_update_client_container: candidate-client
    katavti_shared_caddy_project_dir: /unused
    katavti_shared_caddy_service: caddy
    katavti_update_diagnose_caddy: true
  tasks:
    - ansible.builtin.include_tasks: {DIAGNOSTICS}
""")
            env = os.environ.copy()
            env["PATH"] = f"{temp}:{env['PATH']}"
            env["ANSIBLE_NOCOLOR"] = "1"
            result = subprocess.run(
                ["ansible-playbook", "-i", "localhost,", "-c", "local", str(playbook)],
                env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                timeout=60,
            )
            self.assertEqual(0, result.returncode, result.stdout)
            self.assertIn("wget: connection refused", result.stdout)
            self.assertIn("server startup error", result.stdout)
            self.assertIn("candidate-client inspect (rc=1)", result.stdout)
            self.assertIn("Shared Caddy logs (rc=1)", result.stdout)
            self.assertIn("simulated diagnostic failure", result.stdout)
