import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock AWS SDK clients before any imports
const mockEc2Send = vi.fn();
const mockSsmSend = vi.fn();

vi.mock("@aws-sdk/client-ec2", () => ({
  EC2Client: vi.fn(function () { return { send: mockEc2Send }; }),
  DescribeInstancesCommand: vi.fn(function (input: unknown) { return { input }; }),
}));

vi.mock("@aws-sdk/client-ssm", () => ({
  SSMClient: vi.fn(function () { return { send: mockSsmSend }; }),
  GetParameterCommand: vi.fn(function (input: unknown) { return { input }; }),
}));

// Mock global fetch
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const TEST_ENV = {
  PARAMETER_STORE_PREFIX: "/stingy-vpn/test",
  DUCKDNS_DOMAIN: "vpn-test",
  LOG_LEVEL: "error",
};

function createEvent(instanceId: string, state = "running") {
  return {
    version: "0",
    id: "test-event-id",
    source: "aws.ec2",
    account: "123456789012",
    time: "2024-01-01T00:00:00Z",
    region: "ap-northeast-1",
    resources: [],
    "detail-type": "EC2 Instance State-change Notification" as const,
    detail: {
      "instance-id": instanceId,
      state,
    },
  };
}

const mockContext = {
  awsRequestId: "test-request-id",
  functionName: "test-function",
  functionVersion: "$LATEST",
  invokedFunctionArn: "arn:aws:lambda:ap-northeast-1:123456789012:function:test",
  memoryLimitInMB: "256",
  logGroupName: "/aws/lambda/test",
  logStreamName: "test-stream",
  callbackWaitsForEmptyEventLoop: true,
  getRemainingTimeInMillis: () => 120000,
  done: () => {},
  fail: () => {},
  succeed: () => {},
} as unknown as import("aws-lambda").Context;

describe("DDNS Updater Lambda Handler", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    mockEc2Send.mockReset();
    mockSsmSend.mockReset();
    mockFetch.mockReset();

    for (const [key, value] of Object.entries(TEST_ENV)) {
      process.env[key] = value;
    }
  });

  async function importHandler() {
    const mod = await import("../index.js");
    return mod.handler;
  }

  it("should log manual invocations without envelope fields", async () => {
    process.env.LOG_LEVEL = "info";
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});

    const handler = await importHandler();
    const event = { detail: { "instance-id": "i-12345", state: "stopped" } };
    await handler(event as ReturnType<typeof createEvent>, mockContext);

    expect(JSON.parse(consoleLog.mock.calls[0][0]).data).toMatchObject({
      source: "manual",
      eventId: null,
    });
  });

  it("should reject an event without detail", async () => {
    const handler = await importHandler();

    await expect(
      handler({} as ReturnType<typeof createEvent>, mockContext),
    ).rejects.toThrow("Event is missing detail.instance-id or detail.state");
    expect(mockSsmSend).not.toHaveBeenCalled();
  });

  it("should ignore non-running state events", async () => {
    const handler = await importHandler();
    await handler(createEvent("i-12345", "stopped"), mockContext);

    // Should not call any AWS API
    expect(mockSsmSend).not.toHaveBeenCalled();
    expect(mockEc2Send).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("should ignore event for unmanaged instance", async () => {
    // GetParameter returns a different managed instance
    mockSsmSend.mockResolvedValueOnce({
      Parameter: { Value: "i-managed-instance" },
    });

    const handler = await importHandler();
    await handler(createEvent("i-different-instance"), mockContext);

    expect(mockSsmSend).toHaveBeenCalledTimes(1);
    expect(mockEc2Send).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("should update DNS when managed instance enters running state", async () => {
    const instanceId = "i-managed-instance";
    const publicIp = "203.0.113.42";

    // GetParameter: instance-id
    mockSsmSend.mockResolvedValueOnce({
      Parameter: { Value: instanceId },
    });

    // DescribeInstances returns public IP
    mockEc2Send.mockResolvedValueOnce({
      Reservations: [
        {
          Instances: [
            {
              InstanceId: instanceId,
              PublicIpAddress: publicIp,
            },
          ],
        },
      ],
    });

    // GetParameter: duckdns-token
    mockSsmSend.mockResolvedValueOnce({
      Parameter: { Value: "duckdns-token" },
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      text: async () => "OK\n",
    });

    const handler = await importHandler();
    await handler(createEvent(instanceId), mockContext);

    expect(mockSsmSend).toHaveBeenCalledTimes(2);
    expect(mockEc2Send).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    expect(mockSsmSend.mock.calls[1][0].input).toEqual({
      Name: "/stingy-vpn/test/duckdns-token",
      WithDecryption: true,
    });
    const url = mockFetch.mock.calls[0][0] as URL;
    expect(url.origin + url.pathname).toBe("https://www.duckdns.org/update");
    expect(url.searchParams.get("domains")).toBe("vpn-test");
    expect(url.searchParams.get("token")).toBe("duckdns-token");
    expect(url.searchParams.get("ip")).toBe(publicIp);
  });

  it.each([
    [{ ok: false, status: 403 }, "DuckDNS API error: 403"],
    [{ ok: true, text: async () => "KO" }, "DuckDNS API returned an unsuccessful response"],
  ])("should retry and throw when DuckDNS fails", async (response, message) => {
    const instanceId = "i-managed-instance";

    // GetParameter: instance-id
    mockSsmSend.mockResolvedValueOnce({
      Parameter: { Value: instanceId },
    });

    // DescribeInstances returns public IP
    mockEc2Send.mockResolvedValueOnce({
      Reservations: [
        {
          Instances: [
            { InstanceId: instanceId, PublicIpAddress: "1.2.3.4" },
          ],
        },
      ],
    });

    mockSsmSend.mockResolvedValue({
      Parameter: { Value: "duckdns-token" },
    });

    mockFetch.mockResolvedValue(response);

    // Make setTimeout resolve immediately to speed up retries
    vi.spyOn(globalThis, "setTimeout").mockImplementation((fn: () => void) => {
      fn();
      return 0 as unknown as ReturnType<typeof setTimeout>;
    });

    const handler = await importHandler();

    await expect(
      handler(createEvent(instanceId), mockContext),
    ).rejects.toThrow(message);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it("does not expose the token when the request fails", async () => {
    mockSsmSend
      .mockResolvedValueOnce({ Parameter: { Value: "i-managed-instance" } })
      .mockResolvedValue({ Parameter: { Value: "secret-token" } });
    mockEc2Send.mockResolvedValue({
      Reservations: [{ Instances: [{ PublicIpAddress: "203.0.113.42" }] }],
    });
    mockFetch.mockRejectedValue(new Error("request failed with secret-token"));
    vi.spyOn(globalThis, "setTimeout").mockImplementation((fn: () => void) => {
      fn();
      return 0 as unknown as ReturnType<typeof setTimeout>;
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const handler = await importHandler();

    await expect(handler(createEvent("i-managed-instance"), mockContext))
      .rejects.toThrow("DuckDNS request failed");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-token");
  });

  it.each(["vpn.duckdns.org", "vpn,other"])("rejects invalid DuckDNS domain %s", async (domain) => {
    process.env.DUCKDNS_DOMAIN = domain;
    await expect(importHandler()).rejects.toThrow(
      "DUCKDNS_DOMAIN must be a single DuckDNS subdomain label",
    );
  });

  it("should throw when instance has no public IP", async () => {
    const instanceId = "i-managed-instance";

    // GetParameter: instance-id
    mockSsmSend.mockResolvedValueOnce({
      Parameter: { Value: instanceId },
    });

    // DescribeInstances returns instance without public IP (all retries)
    mockEc2Send.mockResolvedValue({
      Reservations: [
        {
          Instances: [
            { InstanceId: instanceId, PublicIpAddress: undefined },
          ],
        },
      ],
    });

    // Make setTimeout resolve immediately to speed up retries
    vi.spyOn(globalThis, "setTimeout").mockImplementation((fn: () => void) => {
      fn();
      return 0 as unknown as ReturnType<typeof setTimeout>;
    });

    const handler = await importHandler();

    await expect(
      handler(createEvent(instanceId), mockContext),
    ).rejects.toThrow("does not have a public IP");
  });
});
