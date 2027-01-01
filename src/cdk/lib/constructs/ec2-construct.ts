import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as ssm from "aws-cdk-lib/aws-ssm";
import { Construct } from "constructs";

export interface Ec2ConstructProps {
  /** Parameter Store prefix */
  readonly parameterStorePrefix: string;
  /** EC2 Spot instance type */
  readonly spotInstanceType: ec2.InstanceType;
  /** Security group attached to the instance */
  readonly securityGroup: ec2.ISecurityGroup;
}

/**
 * EC2 Construct for stingy-vpn
 * Creates the instance role and the launch template used for spot instances
 */
export class Ec2Construct extends Construct {
  public readonly role: iam.Role;
  public readonly launchTemplate: ec2.LaunchTemplate;

  constructor(scope: Construct, id: string, props: Ec2ConstructProps) {
    super(scope, id);

    const { parameterStorePrefix } = props;
    const stack = cdk.Stack.of(this);

    this.role = new iam.Role(this, "Role", {
      assumedBy: new iam.ServicePrincipal("ec2.amazonaws.com"),
      description: "IAM role for WireGuard VPN EC2 instance",
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName(
          "AmazonSSMManagedInstanceCore",
        ),
      ],
    });

    // Grant EC2 read access to Parameter Store
    this.role.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ssm:GetParameter", "ssm:GetParameters"],
        resources: [
          `arn:aws:ssm:${stack.region}:${stack.account}:parameter${parameterStorePrefix}/*`,
        ],
      }),
    );

    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      "#!/bin/bash",
      "set -e",
      "",
      "# Add swap: dnf is OOM-killed on 0.5 GiB instances without it",
      "dd if=/dev/zero of=/swapfile bs=1M count=1024",
      "chmod 600 /swapfile",
      "mkswap /swapfile",
      "swapon /swapfile",
      "",
      "# Install WireGuard",
      "dnf install -y wireguard-tools",
      "",
      "# Enable IP forwarding",
      'echo "net.ipv4.ip_forward = 1" >> /etc/sysctl.conf',
      "sysctl -p",
      "",
      "# Get WireGuard configuration from Parameter Store (using IMDSv2)",
      `IMDS_TOKEN=$(curl -s -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600")`,
      `REGION=$(curl -s -H "X-aws-ec2-metadata-token: $IMDS_TOKEN" http://169.254.169.254/latest/meta-data/placement/region)`,
      `if ! WIREGUARD_CONFIG=$(aws ssm get-parameter --name "${parameterStorePrefix}/wireguard-config" --with-decryption --region $REGION --query 'Parameter.Value' --output text 2>&1); then`,
      '  echo "WARNING: Failed to fetch WireGuard config from Parameter Store: $WIREGUARD_CONFIG" >&2',
      '  WIREGUARD_CONFIG=""',
      "fi",
      "",
      "# Write WireGuard configuration",
      'if [ -n "$WIREGUARD_CONFIG" ]; then',
      '  echo "$WIREGUARD_CONFIG" > /etc/wireguard/wg0.conf',
      "  chmod 600 /etc/wireguard/wg0.conf",
      "",
      "  # Start WireGuard",
      "  systemctl enable wg-quick@wg0",
      "  systemctl start wg-quick@wg0",
      "else",
      '  echo "WARNING: WireGuard configuration not found in Parameter Store" >&2',
      "fi",
      "",
      "# Log startup completion",
      'echo "WireGuard VPN server initialization complete"',
    );

    this.launchTemplate = new ec2.LaunchTemplate(this, "LaunchTemplate", {
      instanceType: props.spotInstanceType,
      machineImage: ec2.MachineImage.latestAmazonLinux2023({
        cpuType: ec2.AmazonLinuxCpuType.ARM_64,
      }),
      securityGroup: props.securityGroup,
      userData,
      role: this.role,
      spotOptions: {
        interruptionBehavior: ec2.SpotInstanceInterruption.TERMINATE,
        requestType: ec2.SpotRequestType.ONE_TIME,
      },
      associatePublicIpAddress: true,
      httpTokens: ec2.LaunchTemplateHttpTokens.REQUIRED,
    });

    new ssm.StringParameter(this, "LaunchTemplateIdParam", {
      parameterName: `${parameterStorePrefix}/launch-template-id`,
      stringValue: this.launchTemplate.launchTemplateId!,
      description: "Launch template ID for spot instances",
      tier: ssm.ParameterTier.STANDARD,
    });
  }
}
