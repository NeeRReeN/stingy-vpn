import * as cdk from "aws-cdk-lib";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as lambdaNodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import { Construct } from "constructs";

import type { Environment } from "../../types.js";

export interface DdnsUpdaterLambdaConstructProps {
  /** Environment (dev/prod) */
  readonly environment: Environment;
  /** Parameter Store prefix */
  readonly parameterStorePrefix: string;
  /** DuckDNS subdomain label (without .duckdns.org) */
  readonly duckdnsDomain: string;
}

/**
 * DDNS Updater Lambda Construct
 * Updates DuckDNS record with the new EC2 public IP
 */
export class DdnsUpdaterLambdaConstruct extends Construct {
  public readonly function: lambda.Function;

  constructor(
    scope: Construct,
    id: string,
    props: DdnsUpdaterLambdaConstructProps,
  ) {
    super(scope, id);

    const logLevel = props.environment === "prod" ? "info" : "debug";

    // Create Lambda function
    this.function = new lambdaNodejs.NodejsFunction(this, "Function", {
      entry: "src/lambda/ddns-updater/index.ts",
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      timeout: cdk.Duration.minutes(2),
      memorySize: 128,
      environment: {
        PARAMETER_STORE_PREFIX: props.parameterStorePrefix,
        DUCKDNS_DOMAIN: props.duckdnsDomain,
        LOG_LEVEL: logLevel,
      },
      bundling: {
        minify: props.environment === "prod",
        sourceMap: props.environment !== "prod",
      },
      logRetention: logs.RetentionDays.TWO_WEEKS,
    });

    // Grant Parameter Store permissions
    const stack = cdk.Stack.of(this);
    const instanceIdParameterArn = `arn:aws:ssm:${stack.region}:${stack.account}:parameter${props.parameterStorePrefix}/instance-id`;
    const duckdnsTokenParameterArn = `arn:aws:ssm:${stack.region}:${stack.account}:parameter${props.parameterStorePrefix}/duckdns-token`;

    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ssm:GetParameter", "ssm:GetParameters"],
        resources: [instanceIdParameterArn, duckdnsTokenParameterArn],
      }),
    );

    // Grant EC2 describe permissions to get instance public IP
    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ec2:DescribeInstances"],
        resources: ["*"],
      }),
    );

    // Add tags
    cdk.Tags.of(this.function).add("Function", "ddns-updater");
  }
}
