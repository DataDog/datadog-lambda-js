import { existsSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { logDebug, logWarning } from "../utils";
import { SpanContextWrapper } from "./span-context-wrapper";
import { TraceSource } from "./trace-context-service";
// tslint:disable-next-line:no-var-requires
const dc = require("dc-polyfill");

// dd-trace's feature flag writers send buffered evaluations and exposures when this channel publishes.
const featureFlagsFlushChannel = dc.channel("ffe:writers:flush");

export interface SpanContext {
  toTraceId(): string;
  toSpanId(): string;
}

export interface SpanOptions {
  childOf?: SpanContext;
  tags?: { [key: string]: any };
  startTime?: number;
  service?: string;
  type?: string;
}

export interface TraceOptions {
  resource?: string;
  service?: string;
  type?: string;
  tags?: { [key: string]: any };
  childOf?: SpanContext;
}

// TraceWrapper is used to remove dd-trace as a hard dependency from the npm package.
// This lets a customer bring their own version of the tracer.
export class TracerWrapper {
  private tracer: any;
  private loadedTracerVersion = "";

  constructor() {
    try {
      // Try and use the same version of the tracing library the user has installed.
      // This handles edge cases where two versions of dd-trace are installed, one in the layer
      // and one in the user's code.
      const paths = ["/var/task/node_modules", ...module.paths];
      const tracerPath = require.resolve("dd-trace", { paths });
      this.tracer = require(tracerPath);
      this.loadedTracerVersion = readInstalledPackageVersion(tracerPath, "dd-trace");
      return;
    } catch (err) {
      if (err instanceof Object || err instanceof Error) {
        logDebug("Couldn't require dd-trace from main", err);
      }
    }
  }

  // tracer version loaded at runtime
  public get tracerVersion(): string {
    return this.loadedTracerVersion;
  }

  public get isTracerAvailable(): boolean {
    return this.tracer !== undefined && this.tracer._tracer !== undefined && "_service" in this.tracer._tracer;
  }

  public get currentSpan(): any | null {
    if (!this.isTracerAvailable) {
      return null;
    }
    return this.tracer.scope().active();
  }

  public extract(event: any): SpanContextWrapper | null {
    if (!this.isTracerAvailable) {
      return null;
    }

    const extractedSpanContext = this.tracer.extract("text_map", event);
    if (!extractedSpanContext) return null;

    const spanContext = new SpanContextWrapper(extractedSpanContext, TraceSource.Event);

    return spanContext;
  }

  public wrap<T = (...args: any[]) => any>(name: string, options: TraceOptions, fn: T) {
    if (!this.isTracerAvailable) {
      return fn;
    }
    return this.tracer.wrap(name, options, fn);
  }

  public startSpan<T = (...args: any[]) => any>(name: string, options: TraceOptions): T | null {
    if (!this.isTracerAvailable) {
      logDebug("No Tracer available, cannot start span");
      return null;
    }
    return this.tracer.startSpan(name, options);
  }

  public traceContext(): SpanContextWrapper | null {
    if (!this.isTracerAvailable) {
      return null;
    }
    const span = this.currentSpan;
    if (span === null) {
      return null;
    }

    return new SpanContextWrapper(span.context(), TraceSource.DdTrace);
  }

  public closeScope(): void {
    try {
      const activeSpan = this.currentSpan;
      if (activeSpan && typeof activeSpan.finish === "function") {
        const context = activeSpan.context();
        const traceId = context?.toTraceId?.() ?? "unknown";
        const spanId = context?.toSpanId?.() ?? "unknown";
        logDebug(
          `Detected stale span from previous invocation, finishing it to prevent trace context leakage. TraceId: ${traceId}, SpanId: ${spanId}`,
        );
        activeSpan.finish();
      }
    } catch (err) {
      if (err instanceof Object || err instanceof Error) {
        logDebug("Failed to close dd-trace scope", err);
      }
    }
  }

  public flushMetrics(): void {
    try {
      const dogstatsd = this.tracer?.dogstatsd;
      if (typeof dogstatsd?.flush === "function") {
        dogstatsd.flush();
      }
    } catch (err) {
      if (err instanceof Object || err instanceof Error) {
        logDebug("Failed to flush dd-trace metrics", err);
      }
    }
  }

  public flushFeatureFlags(): void {
    // Starts delivery without waiting for it. The sends continue during the awaited
    // flushes that follow, but nothing waits for them to complete.
    featureFlagsFlushChannel.publish();
  }

  public injectSpan(span: SpanContext): any {
    const dest = {};
    this.tracer.inject(span, "text_map", dest);
    return dest;
  }

  public setConsumeCheckpoint(contextJson: any, eventType: string, arn: string): void {
    if (!arn) {
      logDebug("DSM: No ARN provided, skipping setConsumeCheckpoint");
      return;
    }

    try {
      this.tracer.dataStreamsCheckpointer.setConsumeCheckpoint(eventType, arn, contextJson, false);
    } catch (err) {
      if (err instanceof Object || err instanceof Error) {
        logDebug(`DSM: Failed to set consume checkpoint for ${eventType} ${arn}:`, err);
      }
    }
  }
}

// Walk up from the loaded entry. require.resolve("dd-trace/package.json") fails
// when the package exports map does not expose ./package.json.
function readInstalledPackageVersion(entryPath: string, packageName: string): string {
  try {
    let dir = dirname(entryPath);
    while (dir !== dirname(dir)) {
      const candidate = join(dir, "package.json");
      if (existsSync(candidate)) {
        const parsed = JSON.parse(readFileSync(candidate, "utf-8"));
        if (parsed.name === packageName) {
          return parsed.version ?? "";
        }
      }
      dir = dirname(dir);
    }
  } catch (err) {
    if (err instanceof Object || err instanceof Error) {
      logDebug("Couldn't resolve the dd-trace version", err);
    }
  }
  return "";
}
