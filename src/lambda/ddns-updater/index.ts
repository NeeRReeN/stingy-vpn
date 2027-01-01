import type { EventBridgeEvent, Context } from "aws-lambda";
import { EC2Client, DescribeInstancesCommand } from "@aws-sdk/client-ec2";
import { SSMClient, GetParameterCommand } from "@aws-sdk/client-ssm";

interface Ec2StateChangeDetail {
  readonly "instance-id": string;
  readonly state: string;
}

type Ec2StateChangeEvent = EventBridgeEvent<
  "EC2 Instance State-change Notification",
  Ec2StateChangeDetail
>;

interface EnvConfig {
  parameterStorePrefix: string;
  duckdnsDomain: string;
  logLevel: "debug" | "info" | "warn" | "error";
}

// Initialize AWS clients at module level
const ec2Client = new EC2Client({});
const ssmClient = new SSMClient({});

// Load configuration
function loadConfig(): EnvConfig {
  const parameterStorePrefix = process.env.PARAMETER_STORE_PREFIX;
  const duckdnsDomain = process.env.DUCKDNS_DOMAIN;
  const validLogLevels: EnvConfig["logLevel"][] = [
    "debug",
    "info",
    "warn",
    "error",
  ];
  const rawLogLevel = process.env.LOG_LEVEL ?? "info";
  const logLevel = validLogLevels.includes(rawLogLevel as EnvConfig["logLevel"])
    ? (rawLogLevel as EnvConfig["logLevel"])
    : "info";

  const missing = [
    ...(!parameterStorePrefix ? ["PARAMETER_STORE_PREFIX"] : []),
    ...(!duckdnsDomain ? ["DUCKDNS_DOMAIN"] : []),
  ];
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}`,
    );
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(duckdnsDomain!)) {
    throw new Error("DUCKDNS_DOMAIN must be a single DuckDNS subdomain label");
  }

  return {
    parameterStorePrefix: parameterStorePrefix!,
    duckdnsDomain: duckdnsDomain!,
    logLevel,
  };
}

const config = loadConfig();

// Logger utility
function log(
  level: string,
  message: string,
  data?: Record<string, unknown>,
): void {
  const levels = ["debug", "info", "warn", "error"];
  const configLevelIndex = levels.indexOf(config.logLevel);
  const messageLevelIndex = levels.indexOf(level);

  if (messageLevelIndex >= configLevelIndex) {
    console.log(
      JSON.stringify({
        level,
        message,
        timestamp: new Date().toISOString(),
        ...(data ? { data } : {}),
      }),
    );
  }
}

// Get parameter from Parameter Store
async function getParameter(name: string): Promise<string> {
  const command = new GetParameterCommand({
    Name: name,
    WithDecryption: true,
  });

  const response = await ssmClient.send(command);

  if (!response.Parameter?.Value) {
    throw new Error(`Parameter not found: ${name}`);
  }

  return response.Parameter.Value;
}

// Get EC2 instance public IP
async function getInstancePublicIp(instanceId: string): Promise<string> {
  log("debug", "Getting public IP for instance", { instanceId });

  const command = new DescribeInstancesCommand({
    InstanceIds: [instanceId],
  });

  const response = await ec2Client.send(command);
  const instance = response.Reservations?.[0]?.Instances?.[0];

  if (!instance) {
    throw new Error(`Instance not found: ${instanceId}`);
  }

  const publicIp = instance.PublicIpAddress;
  if (!publicIp) {
    throw new Error(`Instance ${instanceId} does not have a public IP`);
  }

  log("info", "Retrieved instance public IP", { instanceId, publicIp });
  return publicIp;
}

const DUCKDNS_TOKEN_TTL_MS = 5 * 60 * 1000;
let cachedDuckdnsToken: string | undefined;
let cachedDuckdnsTokenExpiresAt = 0;

async function getDuckdnsToken(): Promise<string> {
  const now = Date.now();

  if (cachedDuckdnsToken && now < cachedDuckdnsTokenExpiresAt) {
    return cachedDuckdnsToken;
  }

  const apiToken = await getParameter(
    `${config.parameterStorePrefix}/duckdns-token`,
  );

  cachedDuckdnsToken = apiToken;
  cachedDuckdnsTokenExpiresAt = now + DUCKDNS_TOKEN_TTL_MS;

  return apiToken;
}

async function updateDuckdnsRecord(ip: string): Promise<void> {
  log("info", "Updating DuckDNS record", {
    domain: config.duckdnsDomain,
    ip,
  });

  const apiToken = await getDuckdnsToken();
  const url = new URL("https://www.duckdns.org/update");
  url.search = new URLSearchParams({
    domains: config.duckdnsDomain,
    token: apiToken,
    ip,
  }).toString();

  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  } catch {
    // The request URL contains the token; never log the underlying error.
    throw new Error("DuckDNS request failed");
  }

  if (!response.ok) {
    throw new Error(`DuckDNS API error: ${response.status}`);
  }

  if ((await response.text()).trim() !== "OK") {
    throw new Error("DuckDNS API returned an unsuccessful response");
  }

  log("info", "DuckDNS record updated successfully", {
    domain: config.duckdnsDomain,
    ip,
  });
}

// Retry utility
async function withRetry<T>(
  operation: () => Promise<T>,
  maxAttempts = 3,
  baseDelayMs = 1000,
): Promise<T> {
  if (maxAttempts < 1) {
    throw new Error(`withRetry requires maxAttempts >= 1, got ${maxAttempts}`);
  }

  let lastError: Error | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      log("warn", `Operation failed, attempt ${attempt}/${maxAttempts}`, {
        error: lastError.message,
      });

      if (attempt < maxAttempts) {
        const delay = baseDelayMs * Math.pow(2, attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  throw lastError;
}

// Main handler
export const handler = async (
  event: Ec2StateChangeEvent,
  context: Context,
): Promise<void> => {
  log("info", "EC2 state change event received", {
    requestId: context.awsRequestId,
    // Manual invocations usually omit the EventBridge envelope fields
    source: event.source ?? "manual",
    eventId: event.id ?? null,
    instanceId: event.detail?.["instance-id"] ?? null,
    state: event.detail?.state ?? null,
  });

  try {
    const instanceId = event.detail?.["instance-id"];
    const state = event.detail?.state;
    if (!instanceId || !state) {
      throw new Error("Event is missing detail.instance-id or detail.state");
    }

    // Only process running state
    if (state !== "running") {
      log("info", "Ignoring non-running state", { state });
      return;
    }

    // Get current managed instance ID from Parameter Store
    const managedInstanceId = await getParameter(
      `${config.parameterStorePrefix}/instance-id`,
    );

    // Only update DNS for our managed instance
    if (managedInstanceId !== instanceId) {
      log("info", "Ignoring unmanaged instance", {
        eventInstanceId: instanceId,
        managedInstanceId,
      });
      return;
    }

    // Get instance public IP with retry
    const publicIp = await withRetry(
      () => getInstancePublicIp(instanceId),
      5, // More retries since IP assignment may take time
      2000,
    );

    // Update DuckDNS record with retry
    await withRetry(() => updateDuckdnsRecord(publicIp), 3, 1000);

    log("info", "DDNS update completed successfully", {
      instanceId,
      publicIp,
    });
  } catch (error) {
    log("error", "DDNS update failed", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    throw error;
  }
};
