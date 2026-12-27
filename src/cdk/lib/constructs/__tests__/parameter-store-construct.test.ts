import { App, Stack } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { describe, it } from "vitest";

import { ParameterStoreConstruct } from "../parameter-store-construct.js";

describe("ParameterStoreConstruct", () => {
  it("initializes the instance ID under the supplied prefix", () => {
    const app = new App({
      outdir: "node_modules/.cache/stingy-vpn-cdk-test-parameter-store",
    });
    const stack = new Stack(app, "Test");
    new ParameterStoreConstruct(stack, "ParameterStore", {
      parameterStorePrefix: "/stingy-vpn/test",
    });

    const template = Template.fromStack(stack);
    template.resourceCountIs("AWS::SSM::Parameter", 1);
    template.hasResourceProperties("AWS::SSM::Parameter", {
      Name: "/stingy-vpn/test/instance-id",
      Type: "String",
      Value: "initial",
    });
  });
});
