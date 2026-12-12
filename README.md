# stingy-vpn

A low-cost VPN solution using AWS EC2 Spot Instances and WireGuard. For architecture details and development conventions, see [AGENTS.md](AGENTS.md).

---

## Prerequisites

The following tools must be installed on your local machine before getting started:

- [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/install-cliv2.html) (configured with appropriate credentials)
- [Node.js](https://nodejs.org/) (v26 or later)
- [WireGuard tools](https://www.wireguard.com/install/) (`wg` command)

---

## Initial Deployment

> [!IMPORTANT]
> Complete the steps in sequence. CDK creates a launch template, but does not launch the initial EC2 instance. The Parameter Store entries in steps 3–4 must exist before launching it.

### Step 1: Generate WireGuard key pairs

Generate a key pair on your local machine for the server and for each client device.

```bash
# Restrict permissions on files created in this shell session (prevents world-readable key files)
umask 077

# Server key pair
wg genkey | tee server_private.key | wg pubkey > server_public.key

# Home device key pair
wg genkey | tee home_private.key | wg pubkey > home_public.key

# Mobile device key pair
wg genkey | tee mobile_private.key | wg pubkey > mobile_public.key
```

> [!WARNING]
> Keep key files only for the duration of this setup. Delete them after the configuration files are complete (see step 7).

### Step 2: Create the server configuration file

Copy the template and fill in the generated keys:

```bash
cp wireguard/server/wg0.conf /tmp/wg0.conf
```

Edit `/tmp/wg0.conf` — replace placeholders with actual values:

| Placeholder                  | Replace with                       |
| ---------------------------- | ---------------------------------- |
| `<SERVER_PRIVATE_KEY>`       | Contents of `server_private.key`   |
| `<HOME_DEVICE_PUBLIC_KEY>`   | Contents of `home_public.key`      |
| `<MOBILE_DEVICE_PUBLIC_KEY>` | Contents of `mobile_public.key`    |

See [wireguard/AGENTS.md](wireguard/AGENTS.md) for a description of each field.

### Step 3: Upload the server configuration to Parameter Store

> [!NOTE]
> Replace `<environment>` with the same value you will pass to `-c environment=` in Step 5 (e.g. `dev` or `prod`). The CDK stack reads from `/stingy-vpn/<environment>/wireguard-config`.

```bash
aws ssm put-parameter \
  --name "/stingy-vpn/<environment>/wireguard-config" \
  --value "$(cat /tmp/wg0.conf)" \
  --type SecureString \
  --region <YOUR_REGION>
```

> [!NOTE]
> Use `--type SecureString` — this parameter contains the server private key.

### Step 4: Register a DuckDNS subdomain and upload its token

Sign in at [DuckDNS](https://www.duckdns.org/), register a subdomain such as `your-vpn.duckdns.org`, and copy the account token. The CDK setting takes only the label (`your-vpn`), not the full hostname.

> [!NOTE]
> Use the same `<environment>` value and AWS region as in Step 3. Do not commit the token, put it in CDK context, or share it.

In the AWS Systems Manager Parameter Store console, create a parameter named `/stingy-vpn/<environment>/duckdns-token`, select **SecureString**, and paste the token as its value. Update that parameter if the token changes; the Lambda caches it for up to five minutes.

### Step 5: Deploy the CDK stack

```bash
npm install

# First time for this AWS account and region only
npx cdk bootstrap -c duckdnsDomain=<YOUR_DUCKDNS_LABEL>

npx cdk deploy \
  -c environment=<environment> \
  -c duckdnsDomain=<YOUR_DUCKDNS_LABEL>
```

Use the same AWS account and region for Parameter Store, bootstrap and deploy. The `DUCKDNS_DOMAIN` environment variable can be used instead of the `duckdnsDomain` context.

### Step 6: Launch the first instance and update DNS

CDK does not create an initial instance. In the EC2 console, launch one Spot Instance from the stack's `LaunchTemplateId` output, selecting the stack's public subnet. Ensure it has a public IPv4 address. Once launched, set `/stingy-vpn/<environment>/instance-id` to its instance ID in Parameter Store (type `String`).

The instance may reach `running` before its ID is stored, so explicitly invoke the stack's DDNS updater Lambda after it is running. In the Lambda console, select the function identified by the `DdnsUpdaterFunctionArn` stack output and use a test event with the actual instance ID:

```json
{"detail":{"instance-id":"i-REPLACE_ME","state":"running"}}
```

Check the Lambda result and DuckDNS dashboard for the instance's public IPv4 address. An EventBridge `running` event normally updates DuckDNS for a replacement instance, but it can arrive before recovery has stored the new instance ID. If the record remains stale, repeat this manual invocation with the current managed instance ID.

### Step 7: Set up the client device configuration file

Copy the appropriate example template:

```bash
# Home device
cp wireguard/client/home.example.conf wireguard/client/home.conf

# Mobile device
cp wireguard/client/mobile.example.conf wireguard/client/mobile.conf
```

Edit the copied file — replace placeholders with actual values:

| Placeholder               | Replace with                                                    |
| ------------------------- | --------------------------------------------------------------- |
| `<YOUR_PRIVATE_KEY>`      | Contents of `home_private.key` or `mobile_private.key`          |
| `<SERVER_PUBLIC_KEY>`     | Contents of `server_public.key`                                 |
| `your-vpn.duckdns.org`    | Your registered DuckDNS hostname                                |

Install the configuration on the client device:

```bash
# macOS
sudo mkdir -p /etc/wireguard
sudo cp wireguard/client/home.conf /etc/wireguard/wg0.conf
sudo chmod 600 /etc/wireguard/wg0.conf
wg-quick up wg0
```

> [!WARNING]
> Delete all `*.key` files from your local machine after placing the configuration. Client `.conf` files are gitignored — do not commit them.

After a server IP change, a WireGuard client may retain the old resolved endpoint. Restart the tunnel or otherwise re-resolve its endpoint if it does not reconnect.

### Migrating an existing deployment

Register a DuckDNS subdomain and store its token as above, redeploy with `duckdnsDomain`, and update each client's endpoint. Once the deployed updater is using DuckDNS, invoke it for the currently managed, running instance as in Step 6. The old token is not read or deleted automatically; remove it from Parameter Store when no longer needed.

---

## Adding a New Client Device

1. Generate a new client key pair (Step 1 above)
2. Add a new `[Peer]` block to `/tmp/wg0.conf` with the new client's public key and an unused `AllowedIPs` address (e.g. `10.0.0.8/32`)
3. Re-upload `wireguard-config` to Parameter Store (use `--overwrite`):
   ```bash
   aws ssm put-parameter \
     --name "/stingy-vpn/<environment>/wireguard-config" \
     --value "$(cat /tmp/wg0.conf)" \
     --type SecureString \
     --overwrite \
     --region <YOUR_REGION>
   ```
4. The next EC2 instance replacement will automatically pick up the updated configuration. Manual termination does not trigger the Spot interruption recovery rule; plan a replacement explicitly if applying it sooner.
5. Set up the client device configuration file (Step 7 above)

---

## Verifying the VPN

On the EC2 instance (via AWS Session Manager):

```bash
sudo wg show
```

On a connected client device:

```bash
# Confirm handshake is recent
sudo wg show wg0 latest-handshakes

# Check data transfer
sudo wg show wg0 transfer
```

---

## Troubleshooting

| Symptom             | Likely cause           | Resolution                                         |
| ------------------- | ---------------------- | -------------------------------------------------- |
| Connection timeout  | DDNS not updated       | Check DuckDNS and the updater Lambda logs          |
| Handshake fails     | Key mismatch           | Verify all public/private key pairs are consistent |
| NAT traversal fails | Keepalive not set      | Ensure `PersistentKeepalive = 25` in client config |
| Cannot reach EC2    | Security group         | Confirm port 51820/UDP is allowed inbound          |
| IP address conflict | Duplicate `AllowedIPs` | Assign a unique address to each client             |

---

## Development

For development commands (build, test, lint, CDK diff), see [AGENTS.md](AGENTS.md#quick-start).
