import { App, Stack } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, it } from "vitest";

import { RecoveryLambdaConstruct } from "../recovery-lambda-construct.js";

function createTemplate(): Template {
  const app = new App({
    outdir: "node_modules/.cache/stingy-vpn-cdk-test-recovery",
  });
  const stack = new Stack(app, "Test", {
    env: { account: "123456789012", region: "ap-northeast-1" },
  });
  new RecoveryLambdaConstruct(stack, "Recovery", {
    parameterStorePrefix: "/stingy-vpn/test",
    subnetId: "subnet-12345678",
    securityGroupId: "sg-12345678",
    launchTemplateId: "lt-12345678",
    ec2RoleArn: "arn:aws:iam::123456789012:role/vpn-ec2",
  });
  return Template.fromStack(stack);
}

describe("RecoveryLambdaConstruct", () => {
  it("passes the recovery configuration to the Lambda function", () => {
    const template = createTemplate();

    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "stingy-vpn-recovery",
      Environment: {
        Variables: Match.objectLike({
          PARAMETER_STORE_PREFIX: "/stingy-vpn/test",
          SUBNET_ID: "subnet-12345678",
          SECURITY_GROUP_ID: "sg-12345678",
          LAUNCH_TEMPLATE_ID: "lt-12345678",
        }),
      },
    });
  });

  it("uses the named log group with two-week retention", () => {
    const template = createTemplate();
    const logGroupId = template.getResourceId("AWS::Logs::LogGroup", {
      Properties: {
        LogGroupName: "/aws/lambda/stingy-vpn-recovery",
        RetentionInDays: 14,
      },
    });

    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "stingy-vpn-recovery",
      LoggingConfig: { LogGroup: { Ref: logGroupId } },
    });
  });

  it("scopes recovery parameters, instance launch, and PassRole permissions", () => {
    const template = createTemplate();

    template.hasResourceProperties("AWS::IAM::Policy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: [
              "ssm:GetParameter",
              "ssm:GetParameters",
              "ssm:PutParameter",
              "ssm:DeleteParameter",
            ],
            Resource: [
              "arn:aws:ssm:ap-northeast-1:123456789012:parameter/stingy-vpn/test/instance-id",
              "arn:aws:ssm:ap-northeast-1:123456789012:parameter/stingy-vpn/test/recovery-locks/*",
            ],
          }),
          Match.objectLike({
            Action: "ec2:RunInstances",
            Resource: Match.arrayEquals([
              "arn:aws:ec2:ap-northeast-1:123456789012:launch-template/lt-12345678",
              "arn:aws:ec2:ap-northeast-1:123456789012:subnet/subnet-12345678",
              "arn:aws:ec2:ap-northeast-1:123456789012:instance/*",
              "arn:aws:ec2:ap-northeast-1:123456789012:volume/*",
              "arn:aws:ec2:ap-northeast-1:123456789012:network-interface/*",
              "arn:aws:ec2:ap-northeast-1:123456789012:security-group/*",
              "arn:aws:ec2:ap-northeast-1::image/*",
            ]),
          }),
          Match.objectLike({
            Action: "iam:PassRole",
            Resource: "arn:aws:iam::123456789012:role/vpn-ec2",
            Condition: {
              StringEquals: { "iam:PassedToService": "ec2.amazonaws.com" },
            },
          }),
        ]),
      },
    });
  });
});
