import * as cdk from "aws-cdk-lib";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as lambdaNodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import { Construct } from "constructs";

export interface RecoveryLambdaConstructProps {
  /** Parameter Store prefix */
  readonly parameterStorePrefix: string;
  /** Subnet ID for spot instance launch */
  readonly subnetId: string;
  /** Security group ID for spot instance launch */
  readonly securityGroupId: string;
  /** Launch template ID */
  readonly launchTemplateId: string;
  /** EC2 instance role ARN (for iam:PassRole restriction) */
  readonly ec2RoleArn: string;
}

/**
 * Recovery Lambda Construct
 * Handles spot instance interruption and launches a new instance
 */
export class RecoveryLambdaConstruct extends Construct {
  public readonly function: lambda.Function;

  constructor(
    scope: Construct,
    id: string,
    props: RecoveryLambdaConstructProps,
  ) {
    super(scope, id);

    const functionName = "stingy-vpn-recovery";
    const logGroup = new logs.LogGroup(this, "LogGroup", {
      logGroupName: `/aws/lambda/${functionName}`,
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const instanceIdParameterName = `${props.parameterStorePrefix}/instance-id`;
    const instanceIdParameterArn = `arn:aws:ssm:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:parameter${instanceIdParameterName}`;

    // Create Lambda function
    this.function = new lambdaNodejs.NodejsFunction(this, "Function", {
      entry: "src/lambda/recovery/index.ts",
      functionName,
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      timeout: cdk.Duration.minutes(7),
      memorySize: 256,
      environment: {
        PARAMETER_STORE_PREFIX: props.parameterStorePrefix,
        SUBNET_ID: props.subnetId,
        SECURITY_GROUP_ID: props.securityGroupId,
        LAUNCH_TEMPLATE_ID: props.launchTemplateId,
        LOG_LEVEL: "info",
      },
      bundling: {
        minify: true,
        sourceMap: false,
      },
      logGroup,
    });

    // Grant Parameter Store permissions (instance-id + recovery-locks)
    const recoveryLocksParameterArn = `arn:aws:ssm:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:parameter${props.parameterStorePrefix}/recovery-locks/*`;

    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          "ssm:GetParameter",
          "ssm:GetParameters",
          "ssm:PutParameter",
          "ssm:DeleteParameter",
        ],
        resources: [instanceIdParameterArn, recoveryLocksParameterArn],
      }),
    );

    // Grant EC2 permissions for spot instance management
    // Scope launch template and subnet to specific ARNs; instance, volume,
    // network-interface, security-group, and image must remain wildcards
    // because they are created/referenced at launch time.
    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ec2:RunInstances"],
        resources: [
          `arn:aws:ec2:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:launch-template/${props.launchTemplateId}`,
          `arn:aws:ec2:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:subnet/${props.subnetId}`,
          `arn:aws:ec2:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:instance/*`,
          `arn:aws:ec2:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:volume/*`,
          `arn:aws:ec2:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:network-interface/*`,
          `arn:aws:ec2:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:security-group/*`,
          `arn:aws:ec2:${cdk.Stack.of(this).region}::image/*`,
        ],
      }),
    );

    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ec2:CreateTags"],
        resources: [
          `arn:aws:ec2:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:instance/*`,
          `arn:aws:ec2:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:volume/*`,
        ],
        conditions: {
          StringEquals: {
            "ec2:CreateAction": "RunInstances",
          },
        },
      }),
    );

    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ec2:DescribeInstances", "ec2:DescribeSpotInstanceRequests"],
        resources: ["*"],
      }),
    );

    // Grant EC2 launch template permissions
    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ec2:DescribeLaunchTemplates"],
        resources: ["*"],
      }),
    );

    // Grant IAM pass role permission for EC2 instance profile
    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["iam:PassRole"],
        resources: [props.ec2RoleArn],
        conditions: {
          StringEquals: {
            "iam:PassedToService": "ec2.amazonaws.com",
          },
        },
      }),
    );

    // Add tags
    cdk.Tags.of(this.function).add("Function", "recovery-handler");
  }
}
