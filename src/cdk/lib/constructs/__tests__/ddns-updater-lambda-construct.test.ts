import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, it } from "vitest";

import { StingyVpnStack } from "../../stingy-vpn-stack.js";

describe("DuckDNS deployment configuration", () => {
  it("configures DuckDNS and grants access to the matching token", () => {
    const stack = new StingyVpnStack(new App({
      outdir: "node_modules/.cache/stingy-vpn-cdk-test",
    }), "Test", {
      environment: "dev",
      duckdnsDomain: "vpn-test",
      env: { account: "123456789012", region: "ap-northeast-1" },
    });
    const template = Template.fromStack(stack);
    template.hasResourceProperties("AWS::Lambda::Function", {
      Environment: {
        Variables: Match.objectLike({
          DUCKDNS_DOMAIN: "vpn-test",
          PARAMETER_STORE_PREFIX: "/stingy-vpn/dev",
        }),
      },
    });
    template.hasResourceProperties("AWS::IAM::Policy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: ["ssm:GetParameter", "ssm:GetParameters"],
            Resource: Match.arrayWith([
              "arn:aws:ssm:ap-northeast-1:123456789012:parameter/stingy-vpn/dev/duckdns-token",
            ]),
          }),
        ]),
      },
    });
  });
});
