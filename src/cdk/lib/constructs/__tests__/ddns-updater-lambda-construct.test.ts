import { App, Stack } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, it } from "vitest";

import { DdnsUpdaterLambdaConstruct } from "../ddns-updater-lambda-construct.js";

function createTemplate(): Template {
  const app = new App({
    outdir: "node_modules/.cache/stingy-vpn-cdk-test-ddns",
  });
  const stack = new Stack(app, "Test", {
    env: { account: "123456789012", region: "ap-northeast-1" },
  });
  new DdnsUpdaterLambdaConstruct(stack, "DdnsUpdater", {
    parameterStorePrefix: "/stingy-vpn/test",
    duckdnsDomain: "vpn-test",
  });
  return Template.fromStack(stack);
}

describe("DdnsUpdaterLambdaConstruct", () => {
  it("passes the DuckDNS configuration and grants access to the matching parameters", () => {
    const template = createTemplate();

    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "stingy-vpn-ddns-updater",
      Environment: {
        Variables: Match.objectLike({
          DUCKDNS_DOMAIN: "vpn-test",
          PARAMETER_STORE_PREFIX: "/stingy-vpn/test",
        }),
      },
    });
    template.hasResourceProperties("AWS::IAM::Policy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: ["ssm:GetParameter", "ssm:GetParameters"],
            Resource: [
              "arn:aws:ssm:ap-northeast-1:123456789012:parameter/stingy-vpn/test/instance-id",
              "arn:aws:ssm:ap-northeast-1:123456789012:parameter/stingy-vpn/test/duckdns-token",
            ],
          }),
        ]),
      },
    });
  });

  it("uses the named log group with two-week retention", () => {
    const template = createTemplate();
    const logGroupId = template.getResourceId("AWS::Logs::LogGroup", {
      Properties: {
        LogGroupName: "/aws/lambda/stingy-vpn-ddns-updater",
        RetentionInDays: 14,
      },
    });

    template.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "stingy-vpn-ddns-updater",
      LoggingConfig: { LogGroup: { Ref: logGroupId } },
    });
  });
});
