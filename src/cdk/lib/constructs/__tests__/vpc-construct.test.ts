import { App, Stack } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, it } from "vitest";

import { VpcConstruct } from "../vpc-construct.js";

function createTemplate(sshAllowCidr?: string): Template {
  const app = new App({ outdir: "node_modules/.cache/stingy-vpn-cdk-test-vpc" });
  const stack = new Stack(app, "Test");
  new VpcConstruct(stack, "Vpc", {
    vpcCidr: "10.1.0.0/16",
    wireguardPort: 51821,
    sshAllowCidr,
  });
  return Template.fromStack(stack);
}

describe("VpcConstruct", () => {
  it("creates a public subnet and allows only WireGuard ingress by default", () => {
    const template = createTemplate();

    template.hasResourceProperties("AWS::EC2::VPC", {
      CidrBlock: "10.1.0.0/16",
      EnableDnsHostnames: true,
      EnableDnsSupport: true,
    });
    template.resourceCountIs("AWS::EC2::Subnet", 1);
    template.resourceCountIs("AWS::EC2::NatGateway", 0);
    template.hasResourceProperties("AWS::EC2::Route", {
      DestinationCidrBlock: "0.0.0.0/0",
      GatewayId: Match.anyValue(),
    });
    template.hasResourceProperties("AWS::EC2::SecurityGroup", {
      SecurityGroupIngress: Match.arrayEquals([
        Match.objectLike({
          CidrIp: "0.0.0.0/0",
          IpProtocol: "udp",
          FromPort: 51821,
          ToPort: 51821,
        }),
      ]),
    });
  });

  it("allows SSH only from the configured CIDR", () => {
    const template = createTemplate("203.0.113.0/24");

    template.hasResourceProperties("AWS::EC2::SecurityGroup", {
      SecurityGroupIngress: Match.arrayEquals([
        Match.objectLike({
          CidrIp: "0.0.0.0/0",
          IpProtocol: "udp",
          FromPort: 51821,
          ToPort: 51821,
        }),
        Match.objectLike({
          CidrIp: "203.0.113.0/24",
          IpProtocol: "tcp",
          FromPort: 22,
          ToPort: 22,
        }),
      ]),
    });
  });
});
