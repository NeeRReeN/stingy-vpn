import { App, Stack } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, it } from "vitest";

import { Ec2Construct } from "../ec2-construct.js";

function createTemplate(): Template {
  const app = new App({ outdir: "node_modules/.cache/stingy-vpn-cdk-test-ec2" });
  const stack = new Stack(app, "Test", {
    env: { account: "123456789012", region: "ap-northeast-1" },
  });
  new Ec2Construct(stack, "Ec2", {
    parameterStorePrefix: "/stingy-vpn/test",
    spotInstanceType: new ec2.InstanceType("t4g.micro"),
    securityGroup: ec2.SecurityGroup.fromSecurityGroupId(
      stack,
      "SecurityGroup",
      "sg-12345678",
    ),
  });
  return Template.fromStack(stack);
}

describe("Ec2Construct", () => {
  it("creates a Spot launch template with the supplied instance and network settings", () => {
    const template = createTemplate();

    template.hasResourceProperties("AWS::EC2::LaunchTemplate", {
      LaunchTemplateData: {
        InstanceType: "t4g.micro",
        InstanceMarketOptions: {
          MarketType: "spot",
          SpotOptions: {
            InstanceInterruptionBehavior: "terminate",
            SpotInstanceType: "one-time",
          },
        },
        MetadataOptions: { HttpTokens: "required" },
        NetworkInterfaces: Match.arrayWith([
          Match.objectLike({
            AssociatePublicIpAddress: true,
            DeviceIndex: 0,
            Groups: ["sg-12345678"],
          }),
        ]),
      },
    });
    template.resourceCountIs("AWS::EC2::Instance", 0);
  });

  it("enables swap before installing packages", () => {
    createTemplate().hasResourceProperties("AWS::EC2::LaunchTemplate", {
      LaunchTemplateData: {
        UserData: {
          "Fn::Base64": Match.stringLikeRegexp(
            "swapon /swapfile[\\s\\S]*dnf install -y wireguard-tools",
          ),
        },
      },
    });
  });

  it("configures WireGuard from the supplied Parameter Store prefix", () => {
    const template = createTemplate();

    template.hasResourceProperties("AWS::EC2::LaunchTemplate", {
      LaunchTemplateData: {
        UserData: {
          "Fn::Base64": Match.stringLikeRegexp(
            'aws ssm get-parameter --name "/stingy-vpn/test/wireguard-config"',
          ),
        },
      },
    });
    template.hasResourceProperties("AWS::EC2::LaunchTemplate", {
      LaunchTemplateData: {
        UserData: {
          "Fn::Base64": Match.stringLikeRegexp("systemctl start wg-quick@wg0"),
        },
      },
    });
    template.hasResourceProperties("AWS::IAM::Policy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: ["ssm:GetParameter", "ssm:GetParameters"],
            Resource: "arn:aws:ssm:ap-northeast-1:123456789012:parameter/stingy-vpn/test/*",
          }),
        ]),
      },
    });
    template.hasResourceProperties("AWS::SSM::Parameter", {
      Name: "/stingy-vpn/test/launch-template-id",
      Value: { Ref: template.getResourceId("AWS::EC2::LaunchTemplate") },
    });
  });
});
