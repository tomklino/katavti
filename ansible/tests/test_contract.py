import json
import unittest
from pathlib import Path

from jinja2 import Environment, FileSystemLoader, StrictUndefined
import yaml

ROOT = Path(__file__).resolve().parents[1]
TEMPLATES = ROOT / "roles" / "katavti" / "templates"

VARS = {
    "katavti_domain_name": "katavti.example.test",
    "katavti_api_base_path": "/api/v1beta",
    "katavti_active_slot": "green",
    "katavti_candidate_slot": "blue",
    "katavti_client_container_name": "katavti-blue-client",
    "katavti_server_container_name": "katavti-blue-server",
    "katavti_client_image": "example/katavti-client:v0.2.0",
    "katavti_server_image": "example/katavti-server:v0.2.0",
    "katavti_server_port": 3030,
    "katavti_client_port": 8080,
    "katavti_server_memory_mb": 256,
    "katavti_server_heap_mb": 128,
    "katavti_client_memory_mb": 64,
    "katavti_system_uid": 991,
    "katavti_system_gid": 991,
    "katavti_data_dir": "/var/lib/katavti/notes",
    "katavti_container_data_dir": "/data",
    "katavti_azure_storage_enabled": True,
    "katavti_azure_storage_name": "katavti-notes",
    "katavti_azure_storage_account_name": "katavtinotesexample",
    "katavti_key_vault_managed_identity_client_id": "00000000-0000-0000-0000-000000000000",
    "katavti_config_dir": "/opt/katavti/config",
    "katavti_shared_network_name": "bifrost-stack_default",
    "katavti_environment_type": "prod",
    "katavti_sessions_module": "filesystem",
    "katavti_sessions_lazy": True,
    "katavti_sessions_cache": True,
    "katavti_cors_origins": ["https://katavti.example.test"],
    "katavti_identity_header_name": "x-user-id",
    "katavti_magic_link_base_url": "https://katavti.example.test",
    "katavti_mail_from": "Katavti <no-reply@example.test>",
}

class DeploymentContractTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.jinja = Environment(loader=FileSystemLoader(TEMPLATES), undefined=StrictUndefined)
        cls.jinja.filters["to_json"] = json.dumps
        cls.jinja.filters["bool"] = bool
        cls.jinja.filters["dirname"] = lambda value: str(Path(value).parent)

    def render(self, name, **overrides):
        return self.jinja.get_template(name).render(**(VARS | overrides))

    def test_generated_python_files_are_absent(self):
        self.assertEqual([], list(ROOT.rglob("__pycache__")) + list(ROOT.rglob("*.pyc")))

    def test_required_files_exist(self):
        required = [
            "ansible.cfg", "requirements.yml", "README.md",
            "inventories/example/hosts.yml", "inventories/example/group_vars/all.yml",
            "playbooks/build-images.yml", "playbooks/site.yml", "playbooks/test-local.yml",
            "roles/katavti/tasks/main.yml", "roles/katavti/tasks/activate.yml",
            "roles/katavti_dns/defaults/main.yml", "roles/katavti_dns/tasks/main.yml",
            "roles/katavti/templates/docker-compose.yml.j2",
            "roles/katavti/templates/katavti.caddy.j2",
            "roles/katavti/templates/production.yaml.j2",
            "roles/katavti/templates/fetch-key-vault-secrets.sh.j2",
        ]
        self.assertEqual([], [path for path in required if not (ROOT / path).is_file()])

    def test_caddy_route_is_hostname_scoped_and_api_precedes_client(self):
        rendered = self.render("katavti.caddy.j2")
        self.assertTrue(rendered.lstrip().startswith("katavti.example.test {"))
        self.assertNotIn(":80 {", rendered)
        self.assertNotIn(":443 {", rendered)
        self.assertLess(rendered.index("@api"), rendered.index("handle {"))
        self.assertIn("path /api/v1beta /api/v1beta/*", rendered)
        self.assertIn("reverse_proxy katavti-blue-server:3030", rendered)
        self.assertIn("reverse_proxy katavti-blue-client:8080", rendered)

    def test_compose_is_slot_scoped_and_does_not_manage_caddy(self):
        rendered = self.render("docker-compose.yml.j2")
        compose = yaml.safe_load(rendered)
        self.assertEqual({"client", "server"}, set(compose["services"]))
        self.assertEqual("katavti-blue-client", compose["services"]["client"]["container_name"])
        self.assertEqual("katavti-blue-server", compose["services"]["server"]["container_name"])
        self.assertEqual("bifrost-stack_default", compose["networks"]["proxy"]["name"])
        self.assertNotIn("/var/lib/katavti/notes:/data", compose["services"]["server"]["volumes"])
        self.assertIn("/var/lib/katavti/sessions:/sessions", compose["services"]["server"]["volumes"])
        for service in ("client", "server"):
            healthcheck = compose["services"][service]["healthcheck"]["test"]
            self.assertIn("wget", healthcheck)
            self.assertNotIn("-q", healthcheck)
        filesystem = yaml.safe_load(self.render("docker-compose.yml.j2", katavti_azure_storage_enabled=False))
        self.assertIn("/var/lib/katavti/notes:/data", filesystem["services"]["server"]["volumes"])
        self.assertIn("/var/lib/katavti/sessions:/sessions", filesystem["services"]["server"]["volumes"])

    def test_compose_memory_budgets_are_bounded_and_overridable(self):
        defaults = yaml.safe_load((ROOT / "roles/katavti/defaults/main.yml").read_text())
        for variable in ["katavti_server_memory_mb", "katavti_server_heap_mb", "katavti_client_memory_mb"]:
            self.assertEqual(VARS[variable], defaults[variable])
        for overrides, server_limit, client_limit, heap in [
            ({}, "256m", "64m", 128),
            ({"katavti_server_memory_mb": 512, "katavti_client_memory_mb": 96,
              "katavti_server_heap_mb": 256}, "512m", "96m", 256),
        ]:
            with self.subTest(overrides=overrides):
                services = yaml.safe_load(self.render("docker-compose.yml.j2", **overrides))["services"]
                self.assertEqual(server_limit, services["server"]["mem_limit"])
                self.assertEqual(server_limit, services["server"]["memswap_limit"])
                self.assertEqual(client_limit, services["client"]["mem_limit"])
                self.assertEqual(client_limit, services["client"]["memswap_limit"])
                self.assertEqual(f"--max-old-space-size={heap}", services["server"]["environment"]["NODE_OPTIONS"])

    def test_update_role_defaults_render_memory_limits_without_other_role_defaults(self):
        defaults = yaml.safe_load((ROOT / "roles/katavti_update/defaults/main.yml").read_text())
        initial_defaults = yaml.safe_load((ROOT / "roles/katavti/defaults/main.yml").read_text())
        for variable in ["katavti_server_memory_mb", "katavti_server_heap_mb", "katavti_client_memory_mb"]:
            self.assertEqual(initial_defaults[variable], defaults[variable])
        deployment = {
            "katavti_client_image": VARS["katavti_client_image"],
            "katavti_server_image": VARS["katavti_server_image"],
            "katavti_client_container_name": "katavti-green-client",
            "katavti_server_container_name": "katavti-green-server",
        }
        services = yaml.safe_load(self.jinja.get_template("docker-compose.yml.j2").render(
            **(defaults | deployment),
        ))["services"]
        self.assertEqual("256m", services["server"]["mem_limit"])
        self.assertEqual("256m", services["server"]["memswap_limit"])
        self.assertEqual("64m", services["client"]["mem_limit"])
        self.assertEqual("64m", services["client"]["memswap_limit"])
        self.assertEqual("--max-old-space-size=128", services["server"]["environment"]["NODE_OPTIONS"])

    def test_both_roles_reject_invalid_memory_budgets(self):
        invalid = [
            {"katavti_server_memory_mb": 0},
            {"katavti_server_memory_mb": "256"},
            {"katavti_server_memory_mb": True},
            {"katavti_client_memory_mb": -1},
            {"katavti_client_memory_mb": "64"},
            {"katavti_client_memory_mb": True},
            {"katavti_server_heap_mb": 0},
            {"katavti_server_heap_mb": "128"},
            {"katavti_server_heap_mb": True},
            {"katavti_server_heap_mb": 256},
            {"katavti_server_heap_mb": 512},
        ]
        for role in ["katavti", "katavti_update"]:
            tasks = yaml.safe_load((ROOT / f"roles/{role}/tasks/main.yml").read_text())
            validation = next(task["ansible.builtin.assert"]["that"] for task in tasks
                              if task["name"].startswith("Validate"))
            expressions = [self.jinja.compile_expression(condition) for condition in validation
                           if "_memory_mb" in condition or "_heap_mb" in condition]
            self.assertEqual(4, len(expressions))
            for overrides, expected in [({}, True)] + [(values, False) for values in invalid]:
                with self.subTest(role=role, overrides=overrides):
                    self.assertEqual(expected, all(expression(**(VARS | overrides))
                                                   for expression in expressions))

    def test_production_config_is_complete_and_secrets_are_separate(self):
        config_text = self.render("production.yaml.j2")
        config = yaml.safe_load(config_text)
        self.assertEqual("prod", config["environmentType"])
        self.assertEqual("0.0.0.0", config["server"]["host"])
        self.assertEqual("azure", config["storage"]["module"])
        self.assertEqual("katavtinotesexample", config["storage"]["azure"]["accountName"])
        self.assertEqual("katavti-notes", config["storage"]["azure"]["containerName"])
        self.assertEqual("00000000-0000-0000-0000-000000000000", config["storage"]["azure"]["clientId"])
        self.assertEqual({
            "module": "filesystem",
            "lazy": True,
            "cache": True,
            "filesystem": {"directory": "/sessions"},
        }, config["sessions"])
        self.assertFalse(config["http"]["cors"]["allowLoopbackInDevelopment"])
        overridden = yaml.safe_load(self.render(
            "production.yaml.j2", katavti_sessions_lazy=False, katavti_sessions_cache=False,
        ))
        self.assertFalse(overridden["sessions"]["lazy"])
        self.assertFalse(overridden["sessions"]["cache"])
        self.assertNotIn("googleClientId", config_text)

    def test_session_directory_is_derived_from_the_notes_directory(self):
        defaults = (ROOT / "roles/katavti/defaults/main.yml").read_text()
        tasks = (ROOT / "roles/katavti/tasks/main.yml").read_text()
        self.assertNotIn("katavti_sessions_dir:", defaults)
        self.assertIn("katavti_sessions_module: filesystem", defaults)
        self.assertIn("katavti_sessions_lazy: true", defaults)
        self.assertIn("katavti_sessions_cache: true", defaults)
        self.assertIn("katavti_sessions_module == 'filesystem'", tasks)
        self.assertIn("katavti_sessions_lazy is boolean", tasks)
        self.assertIn("katavti_sessions_cache is boolean", tasks)
        self.assertIn("{{ katavti_data_dir | dirname }}/sessions", tasks)
        self.assertIn('owner: "{{ katavti_system_user }}"', tasks)

    def test_activation_is_guarded_and_rollback_capable(self):
        tasks = (ROOT / "roles/katavti/tasks/activate.yml").read_text()
        for marker in ["caddy validate", "ansible.builtin.stat", "block:", "rescue:",
                       "katavti_previous_route", "katavti_candidate_route", "verify"]:
            self.assertIn(marker, tasks)
        self.assertNotIn("state: restarted", tasks)
        self.assertNotIn("docker compose down", tasks)
        defaults = (ROOT / "roles/katavti/defaults/main.yml").read_text()
        self.assertIn('katavti_staging_dir: "{{ katavti_base_dir }}/staging"', defaults)
        main = (ROOT / "roles/katavti/tasks/main.yml").read_text()
        self.assertIn('katavti_candidate_route: "{{ katavti_staging_dir }}', main)
        self.assertIn('katavti_previous_route: "{{ katavti_staging_dir }}', main)
        self.assertIn("Remove legacy Workspace Notes route from Caddy", tasks)
        self.assertIn("Restore legacy Workspace Notes route after failed activation", tasks)

    def test_update_failure_diagnostics_precede_candidate_cleanup(self):
        role = ROOT / "roles/katavti_update/tasks"
        tasks = yaml.safe_load((role / "main.yml").read_text())
        startup = next(task for task in tasks if task["name"] == "Start and verify the updated inactive slot")
        activation = next(task for task in tasks if task["name"] == "Activate the verified updated slot")
        for block in (startup, activation):
            rescue = block["rescue"]
            diagnostics = next(i for i, task in enumerate(rescue) if task.get("ansible.builtin.include_tasks") == "diagnostics.yml")
            cleanup = next(i for i, task in enumerate(rescue) if task["name"].startswith("Stop the failed update slot"))
            self.assertLess(diagnostics, cleanup)
        activation_diagnostics = next(task for task in activation["rescue"] if task.get("ansible.builtin.include_tasks") == "diagnostics.yml")
        self.assertTrue(activation_diagnostics["vars"]["katavti_update_diagnose_caddy"])

        diagnostics = yaml.safe_load((role / "diagnostics.yml").read_text())
        commands = [task for task in diagnostics if "ansible.builtin.command" in task]
        self.assertEqual(3, len(commands))
        for task in commands:
            self.assertFalse(task["failed_when"])
            self.assertFalse(task["changed_when"])
            self.assertIn("register", task)
        self.assertIn(".State", str(commands[0]))
        self.assertIn("--tail", commands[1]["ansible.builtin.command"]["argv"])
        self.assertIn("when", commands[2])
        self.assertEqual(3, sum("ansible.builtin.debug" in task for task in diagnostics))

    def test_secrets_are_fetched_on_the_target_with_managed_identity(self):
        tasks = (ROOT / "roles/katavti/tasks/main.yml").read_text()
        fetcher = (ROOT / "roles/katavti/templates/fetch-key-vault-secrets.sh.j2").read_text()
        self.assertIn("Fetch production secrets directly from Azure Key Vault", tasks)
        self.assertIn("169.254.169.254/metadata/identity/oauth2/token", fetcher)
        self.assertIn("client_id={{ katavti_key_vault_managed_identity_client_id", fetcher)
        self.assertIn("katavti_key_vault_google_client_id_secret", fetcher)
        self.assertIn("katavti_key_vault_smtp_url_secret", fetcher)
        self.assertIn("katavti_key_vault_smtp_oauth_client_id_secret", fetcher)
        self.assertIn("katavti_key_vault_smtp_oauth_client_secret_secret", fetcher)
        self.assertIn("katavti_key_vault_smtp_oauth_refresh_token_secret", fetcher)
        self.assertIn('"smtpOAuth"', fetcher)
        self.assertNotIn("az keyvault", fetcher)

    def test_system_ids_are_allocated_by_the_target_host(self):
        defaults = (ROOT / "roles/katavti/defaults/main.yml").read_text()
        main = (ROOT / "roles/katavti/tasks/main.yml").read_text()
        self.assertNotIn("katavti_system_uid:", defaults)
        self.assertNotIn("katavti_system_gid:", defaults)
        self.assertIn("id -u", main)
        self.assertIn("id -g", main)

    def test_images_make_runtime_files_readable_by_non_root_users(self):
        server = (ROOT.parent / "server/Dockerfile").read_text()
        client = (ROOT.parent / "client/Dockerfile").read_text()
        self.assertIn("chmod -R a+rX /app", server)
        self.assertIn("chmod -R a+rX /usr/share/nginx/html", client)

    def test_client_image_accepts_google_client_id_build_argument(self):
        dockerfile = (ROOT.parent / "client/Dockerfile").read_text()
        self.assertIn("ARG VITE_GOOGLE_CLIENT_ID", dockerfile)
        self.assertIn("ENV VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID", dockerfile)

    def test_image_build_requires_an_exact_clean_release_checkout(self):
        tasks = (ROOT / "roles/katavti_images/tasks/main.yml").read_text()
        self.assertIn("describe", tasks)
        self.assertIn("--exact-match", tasks)
        self.assertIn("status", tasks)
        self.assertIn("--porcelain", tasks)
        self.assertIn("katavti_images_head_tag.stdout == katavti_images_release_tag", tasks)
        self.assertIn("katavti_images_worktree.stdout | length == 0", tasks)
        self.assertIn("az", tasks)
        self.assertIn("katavti_images_google_client_id_secret", tasks)
        self.assertIn("is_private: false", tasks)
        self.assertIn("hub.docker.com/v2/repositories", tasks)
        self.assertIn("/{{ item }}/privacy/", tasks)
        self.assertIn("no_log: true", tasks)

    def test_site_provisions_azure_storage_and_assigns_blob_access(self):
        site = (ROOT / "playbooks/site.yml").read_text()
        requirements = (ROOT / "requirements.yml").read_text()
        inventory = yaml.safe_load((ROOT / "inventories/example/group_vars/all.yml").read_text())
        self.assertTrue(inventory["katavti_azure_storage_enabled"])
        self.assertEqual("katavti-notes", inventory["katavti_azure_storage_name"])
        self.assertIn("azure.azcollection.azure_rm_virtualmachine_info", site)
        self.assertIn("azure.azcollection.azure_rm_storageaccount", site)
        self.assertIn("azure.azcollection.azure_rm_storageblob", site)
        self.assertIn("Storage Blob Data Contributor", site)
        self.assertIn("azure.azcollection.azure_rm_roledefinition_info", site)
        self.assertIn("katavti_azure_blob_contributor_role.roledefinitions[0].id", site)
        self.assertNotIn("ba92f5b4-2d11-453d-a403-e96b0029c9fe", site)
        self.assertNotIn("2a2b9908-6ea1-4ae2-8e65-a410df84e7d1", site)
        self.assertIn("katavti_azure_managed_identity.principal_id", site)
        self.assertIn("katavti_azure_managed_identity.client_id", site)
        self.assertIn("user_assigned_identities | default({}) | dict2items | length == 1", site)
        self.assertNotIn("katavti_key_vault_managed_identity_client_id", inventory)
        self.assertIn("argv: [az, account, show", site)
        self.assertIn("- list-ip-addresses", site)
        for unnecessary in [
            "katavti_azure_subscription_id", "katavti_azure_resource_group",
            "katavti_azure_location", "katavti_azure_vm_name",
            "katavti_azure_managed_identity_principal_id", "katavti_azure_storage_account_name",
        ]:
            self.assertNotIn(unnecessary, inventory)
        self.assertIn("azure.azcollection", requirements)

    def test_site_does_not_build_images_or_clean_old_slot(self):
        site = (ROOT / "playbooks/site.yml").read_text()
        self.assertNotIn("buildx", site)
        self.assertNotIn("cleanup", site.lower())
        self.assertIn("katavti", site)

    def test_site_manages_google_cloud_dns_for_the_explicit_target(self):
        site = (ROOT / "playbooks/site.yml").read_text()
        dns = (ROOT / "roles/katavti_dns/tasks/main.yml").read_text()
        requirements = (ROOT / "requirements.yml").read_text()
        self.assertIn("name: katavti_dns", site)
        self.assertIn('katavti_dns_target: "{{ katavti_existing_host }}"', site)
        self.assertIn("google.cloud.gcp_dns_resource_record_set", dns)
        self.assertIn('name: "{{ katavti_domain_name }}."', dns)
        self.assertIn("state: present", dns)
        self.assertIn("google.cloud", requirements)
        self.assertIn("Verify Google Cloud DNS access without changing DNS", site)

if __name__ == "__main__":
    unittest.main()
