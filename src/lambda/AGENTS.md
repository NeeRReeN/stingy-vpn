# Lambda Function Development Guide

This directory contains AWS Lambda functions.

## Overview

stingy-vpn has the following two Lambda functions:

- **recovery**: Recovery handling during spot instance interruption
- **ddns-updater**: DuckDNS record updates

## Directory Structure

```
src/
└── lambda/
    ├── recovery/           # Spot instance recovery handling
    │   ├── index.ts        # Main handler
    │   └── __tests__/      # Tests
    └── ddns-updater/       # DuckDNS updates
        ├── index.ts        # Main handler
        └── __tests__/      # Tests
```

## Lambda Function Specifications

### recovery Function

**Purpose**: Launch a new instance and restore configuration when EC2 spot instance is interrupted

**Trigger**: EventBridge (EC2 Spot Instance Interruption Warning)

**Processing Flow**:

1. Receive interruption event
2. Request a new spot instance
3. WireGuard configuration is retrieved from Parameter Store via UserData script
4. Update instance ID in Parameter Store
5. EventBridge sends the running-state event to the DDNS updater; the recovery function does not invoke it directly

**Environment Variables**:

- `PARAMETER_STORE_PREFIX`: Parameter Store prefix (e.g., `/stingy-vpn`)
- `LAUNCH_TEMPLATE_ID`: EC2 Launch Template ID
- `SUBNET_ID`: Subnet for the replacement instance
- `SECURITY_GROUP_ID`: Security group for the replacement instance

### ddns-updater Function

**Purpose**: Update DuckDNS record when the managed EC2 instance enters the running state

**Trigger**: EventBridge (EC2 State Change) or direct Lambda invocation

**Processing Flow**:

1. Check the instance ID against Parameter Store
2. Get the instance public IP
3. Update DNS using the DuckDNS API

**Environment Variables**:

- `PARAMETER_STORE_PREFIX`: Parameter Store prefix (e.g., `/stingy-vpn`)
- `DUCKDNS_DOMAIN`: DuckDNS subdomain label without `.duckdns.org`
- `LOG_LEVEL`: Log verbosity (optional, default: `info`)

## DuckDNS API

### Endpoint

```
GET https://www.duckdns.org/update?domains={subdomain}&token={token}&ip={ipv4}
```

### Required Information

- Register a subdomain and obtain the account token from DuckDNS.
- Store the token at `${PARAMETER_STORE_PREFIX}/duckdns-token` as a `SecureString`; the updater fetches it at runtime and caches it for up to five minutes.
- The token is in the request URL and must not be logged. HTTP success alone is insufficient: DuckDNS must return `OK`.
- A running event can arrive before the instance ID is stored; see the README for manual recovery.

## Testing Conventions

- Place test files in `__tests__/` directory
- File names should be `*.test.ts` or `*.spec.ts`
- Properly set up environment variable mocks
- Mock AWS SDK calls
