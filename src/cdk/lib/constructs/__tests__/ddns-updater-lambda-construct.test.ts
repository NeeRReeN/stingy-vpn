import { App } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, it } from "vitest";

import { StingyVpnStack } from "../../stingy-vpn-stack.js";

describe("DuckDNS deployment configuration", () => {
  it("configures DuckDNS and grants access to the matching token", () => {
    const stack = new StingyVpnStack(new App({
      outdir: "node_modules/.cache/stingy-vpn-cdk-test",
    }), "Test", {
      spotInstanceType: ec2.InstanceType.of(
        ec2.InstanceClass.T4G,
        ec2.InstanceSize.NANO,
      ),
      vpcCidr: "10.0.0.0/16",
      wireguardPort: 51820,
      duckdnsDomain: "vpn-test",
      env: { account: "123456789012", region: "ap-northeast-1" },
    });
    const template = Template.fromStack(stack);
    template.hasResourceProperties("AWS::Lambda::Function", {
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
  });

  it("creates named log groups for each Lambda", () => {
    const stack = new StingyVpnStack(new App({
      outdir: "node_modules/.cache/stingy-vpn-cdk-test",
    }), "Test", {
      spotInstanceType: ec2.InstanceType.of(
        ec2.InstanceClass.T4G,
        ec2.InstanceSize.NANO,
      ),
      vpcCidr: "10.0.0.0/16",
      wireguardPort: 51820,
      duckdnsDomain: "vpn-test",
      env: { account: "123456789012", region: "ap-northeast-1" },
    });
    const template = Template.fromStack(stack);
    for (const name of ["stingy-vpn-recovery", "stingy-vpn-ddns-updater"]) {
      template.hasResourceProperties("AWS::Logs::LogGroup", {
        LogGroupName: `/aws/lambda/${name}`,
        RetentionInDays: 14,
      });
      template.hasResourceProperties("AWS::Lambda::Function", {
        FunctionName: name,
        LoggingConfig: { LogGroup: Match.anyValue() },
      });
    }
  });
});
