# Katavti Ansible automation

This directory builds immutable release images and performs a blue-green deployment beside applications already served by Bifrost's shared Caddy instance. See `DEPLOYMENT_CHECKLIST.md` for the completed pre-deployment review and optional SMTP follow-up.

## Safety model

- The target host must be explicit; cloud discovery and provisioning are intentionally absent.
- `site.yml` never builds, pushes, removes an old release, restarts Caddy, or changes Docker.
- DNS management is explicit and limited to Katavti's hostname in the configured Google Cloud DNS zone.
- The inactive blue/green slot is started and checked before traffic changes.
- Only `katavti.caddy` is managed. Its hostname-scoped catch-all cannot match Bifrost or another hostname.
- The complete Caddy configuration is validated before a graceful reload.
- The old slot remains running. Failed public checks restore the prior route and gracefully reload it.
- Update failures report candidate container states (including health-check output and exit/OOM status) and the last 200 log lines before cleanup. Activation failures also report the last 100 shared Caddy log lines. Diagnostic collection is best-effort; logs can contain sensitive application or request data, so handle deployment output accordingly.
- Cleanup is deliberately manual and is not provided until deployment behavior has been confirmed.

Caddy's existing persistent `/data` and `/config` continue to own certificate issuance and renewal. This automation does not replace those volumes.

## Test locally

```bash
.venv-ansible/bin/ansible-galaxy collection install -r ansible/requirements.yml
.venv-ansible/bin/python -m unittest discover -s ansible/tests -v
cd ansible
../.venv-ansible/bin/ansible-playbook --syntax-check playbooks/build-images.yml
../.venv-ansible/bin/ansible-playbook --syntax-check playbooks/site.yml
../.venv-ansible/bin/ansible-playbook playbooks/test-local.yml
../.venv-ansible/bin/ansible-lint playbooks roles
../.venv-ansible/bin/yamllint .
```

`test-local.yml` only renders files under `ansible/.test-output` and runs `docker compose config`; it does not start containers or contact a server. `site.yml` uses the Google Cloud collection to manage DNS without invoking a cloud CLI.

## Memory budgets

Compose enforces per-container limits using `katavti_server_memory_mb: 256` and
`katavti_client_memory_mb: 64` (MiB). The matching `memswap_limit` values disable
container swap. `katavti_server_heap_mb: 128` sets Node's old-space cap, not its
total memory limit; the remaining budget covers young-generation heap, buffers,
native allocations, npm, and container overhead. Override these positive integer
values in inventory, keeping the heap cap below the backend container limit.
Both `site.yml` and `update.yml` supply and validate these budgets before
rendering the shared Compose template.

Initial sizing on `bifrost-2` observed roughly 56–77 MiB backend working sets,
133 MiB backend cgroup peaks, and a 12 MiB frontend peak shortly after reboot.
These are provisional budgets, not a load-tested bound: sessions can be cached
and note bodies are buffered. Monitor real note read/write/list traffic and OOM
counters before tightening limits. Both slots together have a 640 MiB ceiling
once both have been deployed with this configuration (320 MiB per slot).

Deploy through the existing inactive-slot health checks and graceful Caddy
switch, leaving the active slot untouched until verification. A deployment only
updates the candidate slot; the retained previous slot keeps its old limits.
After a successful switch, apply a second verified rollout to bound both slots.
Do not put these limits on shared `docker.service` or `bifrost-stack.service`.

## Release and deployment

Create a release tag, then explicitly run `build-images.yml` to publish missing images. Copy the example inventory outside the repository and review it before running `site.yml`. On the target Azure VM, Katavti uses its managed identity to fetch runtime secrets directly from Azure Key Vault; secret values do not pass through Ansible. SMTP is disabled by default, so production email sign-in is rejected rather than exposing a development link.

Azure notes storage is enabled by default with container name `katavti-notes`. Ansible discovers the subscription and deployment VM from the configured public IP, derives a globally unique storage-account name, and uses the VM's single user-assigned managed identity. It creates the storage account and container, grants the identity the **Storage Blob Data Contributor** role, and configures Katavti and its Key Vault access to use it. Set `katavti_azure_storage_enabled: false` to retain filesystem storage.

For Gmail OAuth2 delivery, set `katavti_smtp_mode: gmail_oauth2` and store the mailbox, OAuth client ID, OAuth client secret, and refresh token in `katavti-smtp-oauth-user`, `katavti-smtp-oauth-client-id`, `katavti-smtp-oauth-client-secret`, and `katavti-smtp-oauth-refresh-token`. The legacy SMTP URL mode remains available as `katavti_smtp_mode: url`. Running deployment is intentionally outside local validation.

## Update an existing deployment

For a normal application release, use `playbooks/update.yml` instead of `site.yml`. It requires an existing initialized Katavti blue-green deployment and only:

1. verifies the selected Git tag and clean checkout;
2. builds and publishes the immutable client and server images;
3. reads the existing active slot on the target;
4. pulls and recreates only the inactive slot with the new images and configured memory limits;
5. verifies the candidate over the shared Docker network;
6. switches the existing Katavti Caddy route, validates/reloads Caddy, and checks the public endpoints;
7. rolls back the route and stops the candidate if public verification fails.

It does not discover or provision Azure resources, manage DNS, migrate data, fetch Key Vault configuration, or alter the existing storage and secrets. Those must already exist from the initial deployment. The existing active slot is retained for rollback.

From the repository root, use the release wrapper:

```sh
az login
az account set --subscription SUBSCRIPTION_ID
./deploy --files-from azure-katavti-deployment
```

`--files-from` is required and names a private Azure Blob container. In the active
subscription the container name must identify exactly one storage account; the
caller needs permission to list storage accounts and their containers, and
**Storage Blob Data Reader** on the selected container. The wrapper downloads
`hosts.yml` and `group_vars/all.yml` into a private temporary directory, removes
it on exit, and runs the update from a clean checkout of `origin/main`. It reuses
an existing release tag at that commit or creates and pushes the next patch tag.
It requires Git, Python 3, Ansible, Docker, and the Azure CLI. Image builds also
need access to the Azure Key Vault containing the Google client ID. Google Cloud
DNS credentials are not required for updates.

To update the stored files, upload them without committing them to Git (use
`--overwrite` only when intentionally replacing existing files):

```sh
az storage blob upload --auth-mode login --account-name STORAGE_ACCOUNT \
  --container-name azure-katavti-deployment --name hosts.yml \
  --file /path/to/hosts.yml --overwrite
az storage blob upload --auth-mode login --account-name STORAGE_ACCOUNT \
  --container-name azure-katavti-deployment --name group_vars/all.yml \
  --file /path/to/group_vars/all.yml --overwrite
```

Uploading requires **Storage Blob Data Contributor** on the container. Keep it
private and grant access only to trusted deployers; the files can contain
sensitive deployment configuration. The wrapper does not fetch other files
referenced by the inventory (for example SSH keys); provision those separately.
