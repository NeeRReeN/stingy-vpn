import { App } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, it } from "vitest";

import { StingyVpnStack } from "../stingy-vpn-stack.js";

describe("StingyVpnStack", () => {
  it("passes configuration and connects the constructs", () => {
    const stack = new StingyVpnStack(new App({
      outdir: "node_modules/.cache/stingy-vpn-cdk-test-stack",
    }), "Test", {
      spotInstanceType: new ec2.InstanceType("t4g.nano"),
      vpcCidr: "10.0.0.0/16",
      wireguardPort: 51820,
      duckdnsDomain: "vpn-test",
      env: { account: "123456789012", region: "ap-northeast-1" },
    });
    const template = Template.fromStack(stack);
    const subnetId = template.getResourceId("AWS::EC2::Subnet");
    const launchTemplateId = template.getResourceId("AWS::EC2::LaunchTemplate");

    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "stingy-vpn-ddns-updater",
      Environment: {
        Variables: Match.objectLike({
          DUCKDNS_DOMAIN: "vpn-test",
          PARAMETER_STORE_PREFIX: "/stingy-vpn",
        }),
      },
    });
    template.hasResourceProperties("AWS::IAM::Policy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: ["ssm:GetParameter", "ssm:GetParameters"],
            Resource: Match.arrayWith([
              "arn:aws:ssm:ap-northeast-1:123456789012:parameter/stingy-vpn/duckdns-token",
            ]),
          }),
        ]),
      },
    });
    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "stingy-vpn-recovery",
      Environment: {
        Variables: Match.objectLike({
          PARAMETER_STORE_PREFIX: "/stingy-vpn",
          SUBNET_ID: { Ref: subnetId },
          SECURITY_GROUP_ID: {
            "Fn::GetAtt": [template.getResourceId("AWS::EC2::SecurityGroup"), "GroupId"],
          },
          LAUNCH_TEMPLATE_ID: { Ref: launchTemplateId },
        }),
      },
    });
    template.hasResourceProperties("AWS::Events::Rule", {
      Name: "stingy-vpn-spot-interruption",
      Targets: Match.arrayWith([
        Match.objectLike({ Arn: stack.resolve(stack.recoveryFunction.functionArn) }),
      ]),
    });
    template.hasResourceProperties("AWS::Events::Rule", {
      Name: "stingy-vpn-instance-running",
      Targets: Match.arrayWith([
        Match.objectLike({ Arn: stack.resolve(stack.ddnsUpdaterFunction.functionArn) }),
      ]),
    });
  });
});
