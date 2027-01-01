# stingy-vpn

A low-cost VPN solution using AWS EC2 Spot Instances and WireGuard. For architecture details and development conventions, see [AGENTS.md](AGENTS.md).

---

## Prerequisites

The following tools must be installed on your local machine before getting started:

- [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/install-cliv2.html) (configured with appropriate credentials)
- [Node.js](https://nodejs.org/) (v26 or later)
- [WireGuard tools](https://www.wireguard.com/install/) (`wg` command)

Run the commands below from the repository root in the same Bash session. Stop if a command fails. Set the AWS region and use credentials for the same account throughout:

```bash
export AWS_REGION="<YOUR_REGION>"
export AWS_DEFAULT_REGION="$AWS_REGION"
aws sts get-caller-identity
```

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

| Placeholder                  | Replace with                     |
| ---------------------------- | -------------------------------- |
| `<SERVER_PRIVATE_KEY>`       | Contents of `server_private.key` |
| `<HOME_DEVICE_PUBLIC_KEY>`   | Contents of `home_public.key`    |
| `<MOBILE_DEVICE_PUBLIC_KEY>` | Contents of `mobile_public.key`  |

See [wireguard/AGENTS.md](wireguard/AGENTS.md) for a description of each field.

### Step 3: Upload the server configuration to Parameter Store

> [!NOTE]
> The CDK stack reads from `/stingy-vpn/wireguard-config`.

```bash
aws ssm put-parameter \
  --name "/stingy-vpn/wireguard-config" \
  --value file:///tmp/wg0.conf \
  --type SecureString \
  --region "$AWS_REGION"
```

> [!NOTE]
> Use `--type SecureString` — this parameter contains the server private key.

### Step 4: Register a DuckDNS subdomain and upload its token

Sign in at [DuckDNS](https://www.duckdns.org/), register a subdomain such as `your-vpn.duckdns.org`, and copy the account token. The CDK setting takes only the label (`your-vpn`), not the full hostname.

> [!NOTE]
> Do not commit the token, put it in CDK context, or share it. Avoid shell tracing (`set -x`) and AWS CLI debug logging while handling secrets.

Enter the token at the prompt; it will not be echoed or placed in the command history or command arguments:

```bash
read -r -s -p "DuckDNS token: " DUCKDNS_TOKEN
printf '\n'
if [ -n "$DUCKDNS_TOKEN" ]; then
  if printf '%s' "$DUCKDNS_TOKEN" | aws ssm put-parameter \
    --name "/stingy-vpn/duckdns-token" \
    --value file:///dev/stdin \
    --type SecureString \
    --overwrite \
    --region "$AWS_REGION"; then
    echo "DuckDNS token registered"
  else
    echo "DuckDNS token registration failed; do not continue" >&2
  fi
else
  echo "DuckDNS token must not be empty; do not continue" >&2
fi
unset DUCKDNS_TOKEN
```

Check that the command succeeded before continuing. To update the token, repeat this step; the Lambda caches it for up to five minutes.

### Step 5: Deploy the CDK stack

```bash
npm install

# Use the DuckDNS label registered in Step 4 (without .duckdns.org).
export DUCKDNS_DOMAIN="your-vpn"

# First time for this AWS account and region only
npx cdk bootstrap

npx cdk deploy
```

Use the same AWS account and region for Parameter Store, bootstrap and deploy.

### Step 6: Launch the first instance and update DNS

CDK does not create an initial instance. Get the launch template, public subnet, and security group from the deployed stack:

```bash
STACK_NAME="StingyVpnStack"
LAUNCH_TEMPLATE_ID=$(aws cloudformation describe-stacks \
  --stack-name "$STACK_NAME" --region "$AWS_REGION" \
  --query 'Stacks[0].Outputs[?OutputKey==`LaunchTemplateId`].OutputValue | [0]' \
  --output text)
SUBNET_ID=$(aws cloudformation list-stack-resources \
  --stack-name "$STACK_NAME" --region "$AWS_REGION" \
  --query 'StackResourceSummaries[?ResourceType==`AWS::EC2::Subnet`].PhysicalResourceId | [0]' \
  --output text)
SECURITY_GROUP_ID=$(aws cloudformation list-stack-resources \
  --stack-name "$STACK_NAME" --region "$AWS_REGION" \
  --query 'StackResourceSummaries[?ResourceType==`AWS::EC2::SecurityGroup`].PhysicalResourceId | [0]' \
  --output text)
printf 'Launch template: %s\nSubnet: %s\nSecurity group: %s\n' \
  "$LAUNCH_TEMPLATE_ID" "$SUBNET_ID" "$SECURITY_GROUP_ID"
```

Check that all three IDs are present and are not `None`. The current stack has one subnet and one security group. If the stack layout changes, select its public subnet and WireGuard security group explicitly.

Launch one Spot Instance using the template. The subnet and security group are specified on the network interface, which also enables a public IPv4 address:

```bash
INSTANCE_ID=$(aws ec2 run-instances \
  --region "$AWS_REGION" \
  --launch-template "LaunchTemplateId=$LAUNCH_TEMPLATE_ID,Version=\$Latest" \
  --network-interfaces "DeviceIndex=0,SubnetId=$SUBNET_ID,Groups=$SECURITY_GROUP_ID,AssociatePublicIpAddress=true" \
  --count 1:1 \
  --query 'Instances[0].InstanceId' --output text)
echo "Instance ID: $INSTANCE_ID"
```

Check that an instance ID was returned before continuing. Do not repeat the launch command unless another instance is intended; each successful invocation creates a new instance.

Register the instance ID and wait for the instance to enter the `running` state:

```bash
aws ssm put-parameter \
  --name "/stingy-vpn/instance-id" \
  --value "$INSTANCE_ID" \
  --type String \
  --overwrite \
  --region "$AWS_REGION"

aws ec2 wait instance-running \
  --instance-ids "$INSTANCE_ID" \
  --region "$AWS_REGION"
```

**Always invoke the DDNS updater manually after the wait succeeds.** The automatic invocation usually runs before the new ID is stored, logs `Ignoring unmanaged instance` and leaves DuckDNS unchanged. That log is expected for a manual launch and the event is not retried:

```bash
aws lambda invoke \
  --region "$AWS_REGION" \
  --function-name stingy-vpn-ddns-updater \
  --cli-binary-format raw-in-base64-out \
  --payload "{\"detail\":{\"instance-id\":\"$INSTANCE_ID\",\"state\":\"running\"}}" \
  /tmp/stingy-vpn-ddns-result.json
cat /tmp/stingy-vpn-ddns-result.json
```

Check the invocation output for `FunctionError` and inspect the response file; a successful invocation status alone does not mean the function succeeded. Check DuckDNS for the instance's public IPv4 address.

Replacement instances launched by the recovery Lambda normally update DuckDNS automatically. If the record remains stale, set `INSTANCE_ID` to the current managed instance ID and repeat the invocation.

The instance is not managed by the CloudFormation stack. Terminate it separately before `cdk destroy`; otherwise it may keep the stack's security group in use and prevent stack deletion.

### Step 7: Set up the client device configuration file

Copy the appropriate example template:

```bash
# Home device
cp wireguard/client/home.example.conf wireguard/client/home.conf

# Mobile device
cp wireguard/client/mobile.example.conf wireguard/client/mobile.conf
```

Edit the copied file — replace placeholders with actual values:

| Placeholder            | Replace with                                           |
| ---------------------- | ------------------------------------------------------ |
| `<YOUR_PRIVATE_KEY>`   | Contents of `home_private.key` or `mobile_private.key` |
| `<SERVER_PUBLIC_KEY>`  | Contents of `server_public.key`                        |
| `your-vpn.duckdns.org` | Your registered DuckDNS hostname                       |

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

---

## Redeploying and Replacing the Instance

`cdk deploy` does not change a running instance. User data runs only on the first boot, so replace the instance to apply changes to the launch template (instance type, user data, AMI and so on). The VPN is unavailable until the new instance is ready.

In a new Bash session, set the region and DuckDNS label again:

```bash
export AWS_REGION="<YOUR_REGION>"
export AWS_DEFAULT_REGION="$AWS_REGION"
export DUCKDNS_DOMAIN="your-vpn"
```

### Step 1: Deploy the changes

```bash
npx cdk diff
npx cdk deploy
```

Continue only if the deploy succeeded.

### Step 2: Terminate the current instance

```bash
OLD_INSTANCE_ID=$(aws ssm get-parameter \
  --name "/stingy-vpn/instance-id" --region "$AWS_REGION" \
  --query 'Parameter.Value' --output text)
echo "Instance to terminate: $OLD_INSTANCE_ID"
```

Check the ID, then terminate it. Termination cannot be undone, and anything changed by hand on the instance is lost. Manual termination does not trigger the Spot interruption recovery rule, so no replacement is launched automatically.

```bash
aws ec2 terminate-instances \
  --instance-ids "$OLD_INSTANCE_ID" --region "$AWS_REGION"
aws ec2 wait instance-terminated \
  --instance-ids "$OLD_INSTANCE_ID" --region "$AWS_REGION"
```

### Step 3: Launch a new instance

Run all of [Initial Deployment Step 6](#step-6-launch-the-first-instance-and-update-dns) again. It launches from the latest launch template version, stores the new instance ID and updates DuckDNS.

### Step 4: Verify the new instance

Wait a few minutes, then connect with AWS Session Manager and run:

```bash
sudo cloud-init status --wait
sudo wg show
```

`sudo wg show` should list `wg0` and its peers. Otherwise, check `/var/log/cloud-init-output.log`.

Client configuration does not need to change. Restart the tunnel on each client so that it resolves the new IP address:

```bash
wg-quick down wg0
wg-quick up wg0
```

To check for instances left running by mistake, list those launched from this launch template. Normally only the new instance appears:

```bash
LAUNCH_TEMPLATE_ID=$(aws ssm get-parameter \
  --name "/stingy-vpn/launch-template-id" --region "$AWS_REGION" \
  --query 'Parameter.Value' --output text)
aws ec2 describe-instances --region "$AWS_REGION" \
  --filters "Name=tag:aws:ec2launchtemplate:id,Values=$LAUNCH_TEMPLATE_ID" \
  "Name=instance-state-name,Values=pending,running" \
  --query 'Reservations[].Instances[].InstanceId' --output text
```

---

## Adding a New Client Device

1. Generate a new client key pair (Step 1 above)
2. Add a new `[Peer]` block to `/tmp/wg0.conf` with the new client's public key and an unused `AllowedIPs` address (e.g. `10.0.0.8/32`)
3. Re-upload `wireguard-config` to Parameter Store (use `--overwrite`):
   ```bash
   aws ssm put-parameter \
     --name "/stingy-vpn/wireguard-config" \
     --value file:///tmp/wg0.conf \
     --type SecureString \
     --overwrite \
     --region "$AWS_REGION"
   ```
4. The next EC2 instance replacement will automatically pick up the updated configuration. Manual termination does not trigger the Spot interruption recovery rule; plan a replacement explicitly if applying it sooner (see [Redeploying and Replacing the Instance](#redeploying-and-replacing-the-instance); no deploy is needed for a configuration-only change).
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

## Optional: Auto-Reconnect on macOS

This is a convenience tool for a Mac that should stay connected, including after a reboot. The VPN works without it.

| File                                                                   | Purpose                                                                                            |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [`scripts/stingy-vpn.sh`](scripts/stingy-vpn.sh)                       | Connects and disconnects `wg0`, and pauses auto-reconnect                                          |
| [`scripts/local.wg0-watchdog.plist`](scripts/local.wg0-watchdog.plist) | LaunchDaemon that pings the server at load and every 180 seconds, and reconnects if the ping fails |

It assumes the following. Edit the files if your setup differs:

- Bash 4 or later and WireGuard tools are installed with Homebrew under `/opt/homebrew` (Apple Silicon): `brew install bash wireguard-tools`. On Intel Macs the prefix is usually `/usr/local`.
- The client configuration is at `/etc/wireguard/wg0.conf` ([Step 7](#step-7-set-up-the-client-device-configuration-file)).
- The server's VPN address is `10.0.0.5`.

> [!WARNING]
> The daemon runs as root, and Homebrew files can normally be modified by your user account without a password. Software running as your user could therefore gain root access through them. Install this only if you accept that risk.

### Install

Run from the repository root. The installed files must be owned by root:

```bash
sudo mkdir -p /usr/local/bin
sudo install -o root -g wheel -m 755 scripts/stingy-vpn.sh /usr/local/bin/stingy-vpn.sh
sudo install -o root -g wheel -m 644 scripts/local.wg0-watchdog.plist /Library/LaunchDaemons/local.wg0-watchdog.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/local.wg0-watchdog.plist
```

To apply later changes, run `sudo launchctl bootout system/local.wg0-watchdog` first, then repeat the commands above.

### Usage

| Command             | Effect                                                           |
| ------------------- | ---------------------------------------------------------------- |
| `stingy-vpn.sh -u`  | Connect. Does nothing while paused                               |
| `stingy-vpn.sh -d`  | Disconnect. The daemon reconnects at its next run unless paused  |
| `stingy-vpn.sh -ds` | Pause auto-reconnect and disconnect. The pause survives a reboot |
| `stingy-vpn.sh -us` | Resume auto-reconnect and connect                                |

Check whether the daemon is loaded:

```bash
launchctl print system/local.wg0-watchdog >/dev/null 2>&1 && echo ON || echo OFF
```

`/var/log/wg0-watchdog.log` keeps only the output of the latest reconnect attempt.

### Uninstall

This leaves the current VPN connection as it is:

```bash
sudo launchctl bootout system/local.wg0-watchdog
sudo rm -f /Library/LaunchDaemons/local.wg0-watchdog.plist /usr/local/bin/stingy-vpn.sh \
  /var/db/stingy-vpn.paused /var/log/wg0-watchdog.log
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
