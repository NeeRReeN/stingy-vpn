import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Construct } from "constructs";

import {
  DdnsUpdaterLambdaConstruct,
  Ec2Construct,
  EventsConstruct,
  ParameterStoreConstruct,
  RecoveryLambdaConstruct,
  VpcConstruct,
} from "./constructs/index.js";

export interface StingyVpnStackProps extends cdk.StackProps {
  /** EC2 Spot instance type */
  readonly spotInstanceType: ec2.InstanceType;
  /** VPC CIDR */
  readonly vpcCidr: string;
  /** WireGuard port */
  readonly wireguardPort: number;
  /** DuckDNS subdomain label (without .duckdns.org) */
  readonly duckdnsDomain: string;
  /** CIDR to allow SSH from (e.g. "203.0.113.0/32") */
  readonly sshAllowCidr?: string;
}

/**
 * Main CDK Stack for stingy-vpn
 * Deploys a low-cost VPN solution using AWS EC2 Spot Instances
 */
export class StingyVpnStack extends cdk.Stack {
  public readonly vpc: ec2.Vpc;
  public readonly launchTemplate: ec2.LaunchTemplate;
  public readonly recoveryFunction: cdk.aws_lambda.Function;
  public readonly ddnsUpdaterFunction: cdk.aws_lambda.Function;

  constructor(scope: Construct, id: string, props: StingyVpnStackProps) {
    super(scope, id, props);

    const {
      spotInstanceType,
      vpcCidr,
      wireguardPort,
      duckdnsDomain,
      sshAllowCidr,
    } = props;

    const parameterStorePrefix = "/stingy-vpn";

    // ========================================
    // VPC and Network Resources
    // ========================================
    const vpcConstruct = new VpcConstruct(this, "Vpc", {
      vpcCidr,
      wireguardPort,
      sshAllowCidr,
    });

    this.vpc = vpcConstruct.vpc;

    // ========================================
    // Parameter Store
    // ========================================
    new ParameterStoreConstruct(this, "ParameterStore", {
      parameterStorePrefix,
    });

    // ========================================
    // EC2 (IAM role and launch template)
    // ========================================
    const ec2Construct = new Ec2Construct(this, "Ec2", {
      parameterStorePrefix,
      spotInstanceType,
      securityGroup: vpcConstruct.securityGroup,
    });
    this.launchTemplate = ec2Construct.launchTemplate;

    // ========================================
    // Lambda Functions
    // ========================================
    const recoveryLambda = new RecoveryLambdaConstruct(this, "RecoveryLambda", {
      parameterStorePrefix,
      subnetId: vpcConstruct.subnet.subnetId,
      securityGroupId: vpcConstruct.securityGroup.securityGroupId,
      launchTemplateId: this.launchTemplate.launchTemplateId!,
      ec2RoleArn: ec2Construct.role.roleArn,
    });
    this.recoveryFunction = recoveryLambda.function;

    const ddnsUpdaterLambda = new DdnsUpdaterLambdaConstruct(
      this,
      "DdnsUpdaterLambda",
      {
        parameterStorePrefix,
        duckdnsDomain,
      },
    );
    this.ddnsUpdaterFunction = ddnsUpdaterLambda.function;

    // ========================================
    // EventBridge Rules
    // ========================================
    new EventsConstruct(this, "Events", {
      recoveryFunction: this.recoveryFunction,
      ddnsUpdaterFunction: this.ddnsUpdaterFunction,
    });

    // ========================================
    // Tags
    // ========================================
    cdk.Tags.of(this).add("Project", "stingy-vpn");
    cdk.Tags.of(this).add("ManagedBy", "CDK");

    // ========================================
    // Outputs
    // ========================================
    new cdk.CfnOutput(this, "VpcId", {
      value: this.vpc.vpcId,
      description: "VPC ID",
    });

    new cdk.CfnOutput(this, "LaunchTemplateId", {
      value: this.launchTemplate.launchTemplateId!,
      description: "EC2 Launch Template ID",
    });

    new cdk.CfnOutput(this, "RecoveryFunctionArn", {
      value: this.recoveryFunction.functionArn,
      description: "Recovery Lambda Function ARN",
    });

    new cdk.CfnOutput(this, "DdnsUpdaterFunctionArn", {
      value: this.ddnsUpdaterFunction.functionArn,
      description: "DDNS Updater Lambda Function ARN",
    });

    new cdk.CfnOutput(this, "ParameterStorePrefix", {
      value: parameterStorePrefix,
      description: "Parameter Store prefix",
    });
  }
}
