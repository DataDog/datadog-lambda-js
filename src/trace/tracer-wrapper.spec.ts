import { TracerWrapper } from "./tracer-wrapper";

let mockNoTracer = false;
let mockTracerInitialised = false;
let mockSpan: any = null;
let mockDogstatsd: any;
let mockDataStreamsCheckpointer: any = {
  setConsumeCheckpoint: jest.fn(),
};
jest.mock("dd-trace/packages/dd-trace/src/datastreams/checkpointer", () => {
  return {
    DataStreamsCheckpointer: jest.fn().mockImplementation(() => mockDataStreamsCheckpointer),
  };
});

const mockSpanContext = {
  toTraceId: () => "1234",
  toSpanId: () => "45678",
};
jest.mock("dd-trace", () => {
  if (mockNoTracer) {
    throw Error("Module missing");
  } else {
    return {
      _tracer: mockTracerInitialised ? { _service: {} } : {},
      extract: () => mockSpanContext,
      wrap: (name: any, options: any, fn: any) => fn,
      scope: () => ({
        active: () => mockSpan,
      }),
      dataStreamsCheckpointer: mockDataStreamsCheckpointer,
      dogstatsd: mockDogstatsd,
    };
  }
});

describe("TracerWrapper", () => {
  const mockConfig = {
    autoPatchHTTP: true,
    captureLambdaPayload: false,
    captureLambdaPayloadMaxDepth: 10,
    createInferredSpan: true,
    encodeAuthorizerContext: true,
    decodeAuthorizerContext: true,
    mergeDatadogXrayTraces: false,
    injectLogContext: false,
    minColdStartTraceDuration: 3,
    coldStartTraceSkipLib: "",
    addSpanPointers: true,
    dataStreamsEnabled: false,
  };

  beforeEach(() => {
    process.env["AWS_LAMBDA_FUNCTION_NAME"] = "my-lambda";
    mockNoTracer = false;
    mockTracerInitialised = true;
    mockSpan = null;
    mockDogstatsd = { flush: jest.fn() };
    mockDataStreamsCheckpointer.setConsumeCheckpoint.mockClear();
  });
  afterEach(() => {
    jest.resetModules();
    delete process.env["AWS_LAMBDA_FUNCTION_NAME"];
    delete process.env["DD_DATA_STREAMS_ENABLED"];
  });
  it("isTracerAvailable should return true when dd-trace is present and initialised", () => {
    const wrapper = new TracerWrapper();
    expect(wrapper.isTracerAvailable).toBeTruthy();
  });
  it("tracerVersion should be the installed dd-trace version", () => {
    const wrapper = new TracerWrapper();
    expect(wrapper.tracerVersion).toMatch(/^\d+\.\d+\.\d+/);
  });
  it("tracerVersion should be empty when dd-trace is absent", () => {
    mockNoTracer = true;
    const wrapper = new TracerWrapper();
    expect(wrapper.tracerVersion).toBe("");
  });
  it("isTracerAvailable should return false when dd-trace is present and uninitialised", () => {
    mockNoTracer = false;
    mockTracerInitialised = false;
    const wrapper = new TracerWrapper();
    expect(wrapper.isTracerAvailable).toBeFalsy();
  });
  it("isTracerAvailable should return false when dd-trace is absent", () => {
    mockNoTracer = true;
    const wrapper = new TracerWrapper();
    expect(wrapper.isTracerAvailable).toBeFalsy();
  });
  it("should extract span context when dd-trace is present", () => {
    const wrapper = new TracerWrapper();
    const extractedTraceContext = wrapper.extract({})?.spanContext;
    expect(extractedTraceContext).toBe(mockSpanContext);
  });
  it("shouldn't extract span context when dd-trace is absent", () => {
    mockNoTracer = true;
    const wrapper = new TracerWrapper();
    expect(wrapper.extract({})).toBeNull();
  });

  it("should find the current span context", () => {
    mockSpan = {
      context: () => ({
        toSpanId: () => "1234",
        toTraceId: () => "45678",
        _sampling: {
          priority: "2",
        },
      }),
    };
    const wrapper = new TracerWrapper();
    const traceContext = wrapper.traceContext();
    expect(traceContext?.toTraceId()).toBe("45678");
    expect(traceContext?.toSpanId()).toBe("1234");
    expect(traceContext?.sampleMode()).toBe("2");
    expect(traceContext?.source).toBe("ddtrace");
  });
  it("should return NULL when no span is available", () => {
    const wrapper = new TracerWrapper();
    const traceContext = wrapper.traceContext();
    expect(traceContext).toBeNull();
  });
  describe("flushMetrics", () => {
    it("flushes the tracer's DogStatsD client with its receiver", () => {
      const wrapper = new TracerWrapper();

      wrapper.flushMetrics();

      expect(mockDogstatsd.flush).toHaveBeenCalledTimes(1);
      expect(mockDogstatsd.flush.mock.instances[0]).toBe(mockDogstatsd);
    });

    it("flushes metrics independently of tracing availability", () => {
      mockTracerInitialised = false;
      const wrapper = new TracerWrapper();

      wrapper.flushMetrics();

      expect(mockDogstatsd.flush).toHaveBeenCalledTimes(1);
    });

    it("does nothing when the tracer is absent", () => {
      mockNoTracer = true;
      const wrapper = new TracerWrapper();

      expect(() => wrapper.flushMetrics()).not.toThrow();
      expect(mockDogstatsd.flush).not.toHaveBeenCalled();
    });

    it.each([undefined, {}, { flush: true }])("supports a tracer without a flush API: %p", (dogstatsd) => {
      mockDogstatsd = dogstatsd;
      const wrapper = new TracerWrapper();

      expect(() => wrapper.flushMetrics()).not.toThrow();
    });

    it("contains errors from the DogStatsD client", () => {
      mockDogstatsd.flush.mockImplementation(() => {
        throw new Error("flush failed");
      });
      const wrapper = new TracerWrapper();

      expect(() => wrapper.flushMetrics()).not.toThrow();
      expect(mockDogstatsd.flush).toHaveBeenCalledTimes(1);
    });
  });

  it("flushFeatureFlags publishes to dd-trace's feature flag writers", () => {
    const channel = require("dc-polyfill").channel("ffe:writers:flush");
    const onFlush = jest.fn();
    channel.subscribe(onFlush);

    new TracerWrapper().flushFeatureFlags();

    channel.unsubscribe(onFlush);
    expect(onFlush).toHaveBeenCalledTimes(1);
  });

  it("should not call internal setConsumeCheckpoint when arn is not provided", () => {
    process.env["DD_DATA_STREAMS_ENABLED"] = "true";
    const wrapper = new TracerWrapper();

    wrapper.setConsumeCheckpoint({ test: "context" }, "kinesis", "");

    expect(mockDataStreamsCheckpointer.setConsumeCheckpoint).not.toHaveBeenCalled();
  });

  it("should call internal setConsumeCheckpoint when arn is provided", () => {
    const wrapper = new TracerWrapper();
    const contextJson = { test: "context" };
    const eventType = "kinesis";
    const arn = "arn:aws:kinesis:us-east-1:123456789:stream/test-stream";

    wrapper.setConsumeCheckpoint(contextJson, eventType, arn);

    expect(mockDataStreamsCheckpointer.setConsumeCheckpoint).toHaveBeenCalledWith(eventType, arn, contextJson, false);
  });

  it("should finish active span when closing scope to prevent context leakage", () => {
    const mockFinishFn = jest.fn();
    mockSpan = {
      context: () => ({
        toSpanId: () => "1234",
        toTraceId: () => "45678",
        _sampling: {
          priority: "2",
        },
      }),
      finish: mockFinishFn,
    };

    const wrapper = new TracerWrapper();
    wrapper.closeScope();

    expect(mockFinishFn).toHaveBeenCalled();
  });

  it("should not error when closing scope with no active span", () => {
    mockSpan = null;
    const wrapper = new TracerWrapper();
    expect(() => wrapper.closeScope()).not.toThrow();
  });

  it("should not error when closing scope with tracer unavailable", () => {
    mockNoTracer = true;
    const wrapper = new TracerWrapper();
    expect(() => wrapper.closeScope()).not.toThrow();
  });
});
