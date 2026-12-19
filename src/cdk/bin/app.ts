#!/usr/bin/env npx ts-node --esm

import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";

import { StingyVpnStack } from "../lib/stingy-vpn-stack.js";

const app = new cdk.App();

// Get configuration from context or environment
const duckdnsDomain =
  app.node.tryGetContext("duckdnsDomain") ??
  process.env.DUCKDNS_DOMAIN ??
  "";
const sshAllowCidr =
  (app.node.tryGetContext("sshAllowCidr") as string | undefined) ??
  process.env.SSH_ALLOW_CIDR ??
  undefined;
const account = process.env.CDK_DEFAULT_ACCOUNT;
const region = process.env.CDK_DEFAULT_REGION ?? "ap-northeast-1";
const spotInstanceType = ec2.InstanceType.of(
  ec2.InstanceClass.T4G,
  ec2.InstanceSize.NANO,
);
const vpcCidr = "10.0.0.0/16";
const wireguardPort = 51820;

// Validate required configuration
if (typeof duckdnsDomain !== "string" ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(duckdnsDomain)) {
  throw new Error(
    "Set duckdnsDomain via context or DUCKDNS_DOMAIN to a single DuckDNS subdomain label.",
  );
}

// Create the stack
new StingyVpnStack(app, "StingyVpnStack", {
  spotInstanceType,
  vpcCidr,
  wireguardPort,
  duckdnsDomain,
  sshAllowCidr,
  env: { account, region },
  description:
    "Stingy VPN - Low-cost VPN solution using EC2 Spot Instances",
});

app.synth();
