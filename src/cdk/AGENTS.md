# CDK Stack Development Guide

This directory contains AWS CDK stack definitions.

## Overview

CDK stacks that define the AWS infrastructure for stingy-vpn.

## Directory Structure

```
src/cdk/
├── bin/
│   └── app.ts                          # CDK application entry point
├── lib/
│   ├── stingy-vpn-stack.ts             # Main stack
│   └── constructs/
│       ├── index.ts                    # Re-exports all constructs
│       ├── vpc-construct.ts            # VPC and security groups
│       ├── ec2-construct.ts            # EC2 IAM role and launch template
│       ├── parameter-store-construct.ts # Parameter Store parameters
│       ├── events-construct.ts         # EventBridge rules
│       ├── recovery-lambda-construct.ts    # Spot interruption recovery Lambda
│       └── ddns-updater-lambda-construct.ts # DuckDNS updater Lambda
```

## Key Resources

### Deployed Resources

| Resource              | Purpose                                     |
| --------------------- | ------------------------------------------- |
| EC2 Spot Instance     | WireGuard server                            |
| Lambda (Recovery)     | Recovery handling during spot interruption  |
| Lambda (DDNS Updater) | DuckDNS record updates                      |
| Parameter Store       | Configuration, secrets, instance ID storage |
| EventBridge           | Spot interruption event detection           |
| IAM Roles             | Lambda execution permissions                |

## Spot Instance Recovery Flow

1. EventBridge detects spot interruption event
2. Recovery Lambda is triggered
3. Request a new spot instance
4. WireGuard configuration is retrieved from Parameter Store via UserData script
5. Update instance ID in Parameter Store
6. EventBridge invokes the DDNS updater on the running event; it updates DuckDNS if the instance ID is already registered

## Coding Conventions

- Design CDK Constructs to be reusable; place each Construct in the `constructs/` directory under a dedicated file
- Props interfaces use `readonly` properties throughout
- Keep `StingyVpnStack` limited to wiring Constructs together; define resources inside Constructs
- Declare every stack parameter (including fixed ones) as a `const` at the top of `bin/app.ts` and pass it to the stack
- Create Lambda log groups explicitly with `logs.LogGroup` (named `/aws/lambda/stingy-vpn-<function>`) and pass them via `logGroup`; do not use `logRetention`
