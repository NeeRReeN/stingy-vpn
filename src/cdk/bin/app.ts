#!/usr/bin/env npx ts-node --esm

import * as cdk from "aws-cdk-lib";

import type { Environment } from "../types.js";

import { StingyVpnStack } from "../lib/stingy-vpn-stack.js";

const app = new cdk.App();

// Get configuration from context or environment
const environment = (app.node.tryGetContext("environment") ??
  "dev") as Environment;
const duckdnsDomain =
  app.node.tryGetContext("duckdnsDomain") ??
  process.env.DUCKDNS_DOMAIN ??
  "";
const sshAllowCidr =
  (app.node.tryGetContext("sshAllowCidr") as string | undefined) ??
  process.env.SSH_ALLOW_CIDR ??
  undefined;

// Validate required configuration
if (typeof duckdnsDomain !== "string" ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(duckdnsDomain)) {
  throw new Error(
    "Set duckdnsDomain via context or DUCKDNS_DOMAIN to a single DuckDNS subdomain label.",
  );
}

// Create the stack
new StingyVpnStack(app, `StingyVpnStack-${environment}`, {
  environment,
  duckdnsDomain,
  sshAllowCidr,
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? "ap-northeast-1",
  },
  description: `Stingy VPN - Low-cost VPN solution using EC2 Spot Instances (${environment})`,
});

app.synth();
