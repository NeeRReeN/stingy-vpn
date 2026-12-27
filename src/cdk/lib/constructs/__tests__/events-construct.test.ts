import { App, Stack } from "aws-cdk-lib";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, it } from "vitest";

import { EventsConstruct } from "../events-construct.js";

describe("EventsConstruct", () => {
  it("routes interruption and running events to their respective functions", () => {
    const app = new App({
      outdir: "node_modules/.cache/stingy-vpn-cdk-test-events",
    });
    const stack = new Stack(app, "Test");
    const recoveryFunction = new lambda.Function(stack, "Recovery", {
      runtime: lambda.Runtime.NODEJS_26_X,
      handler: "index.handler",
      code: lambda.Code.fromInline("exports.handler = async () => {};"),
    });
    const ddnsUpdaterFunction = new lambda.Function(stack, "DdnsUpdater", {
      runtime: lambda.Runtime.NODEJS_26_X,
      handler: "index.handler",
      code: lambda.Code.fromInline("exports.handler = async () => {};"),
    });
    new EventsConstruct(stack, "Events", {
      recoveryFunction,
      ddnsUpdaterFunction,
    });

    const template = Template.fromStack(stack);
    template.resourceCountIs("AWS::Events::Rule", 2);
    template.hasResourceProperties("AWS::Events::Rule", {
      Name: "stingy-vpn-spot-interruption",
      EventPattern: {
        source: ["aws.ec2"],
        "detail-type": ["EC2 Spot Instance Interruption Warning"],
        detail: { "instance-id": [{ exists: true }] },
      },
      Targets: Match.arrayWith([
        Match.objectLike({
          Arn: stack.resolve(recoveryFunction.functionArn),
          RetryPolicy: { MaximumRetryAttempts: 2 },
        }),
      ]),
    });
    template.hasResourceProperties("AWS::Events::Rule", {
      Name: "stingy-vpn-instance-running",
      EventPattern: {
        source: ["aws.ec2"],
        "detail-type": ["EC2 Instance State-change Notification"],
        detail: { state: ["running"] },
      },
      Targets: Match.arrayWith([
        Match.objectLike({
          Arn: stack.resolve(ddnsUpdaterFunction.functionArn),
          RetryPolicy: { MaximumRetryAttempts: 2 },
        }),
      ]),
    });
    for (const [ruleName, fn] of [
      ["stingy-vpn-spot-interruption", recoveryFunction],
      ["stingy-vpn-instance-running", ddnsUpdaterFunction],
    ] as const) {
      const ruleId = template.getResourceId("AWS::Events::Rule", {
        Properties: { Name: ruleName },
      });
      template.hasResourceProperties("AWS::Lambda::Permission", {
        Action: "lambda:InvokeFunction",
        Principal: "events.amazonaws.com",
        FunctionName: stack.resolve(fn.functionArn),
        SourceArn: { "Fn::GetAtt": [ruleId, "Arn"] },
      });
    }
  });
});
