import {
  datadog,
  datadogHandlerEnvVar,
  lambdaTaskRootEnvVar,
  traceExtractorEnvVar,
  getEnvValue,
  emitTelemetryOnErrorOutsideHandler,
} from "./index.js";
import { logDebug, logError, setFeatureFlagsBaseUrl } from "./utils/index.js";
import { load } from "./runtime/index.js";
import { initTracer } from "./runtime/module_importer.js";

if (process.env.DD_TRACE_DISABLED_PLUGINS === undefined) {
  process.env.DD_TRACE_DISABLED_PLUGINS = "fs";
  logDebug("disabled the dd-trace plugin 'fs'");
}

if (process.env.DD_TRACE_STARTUP_LOGS === undefined) {
  process.env.DD_TRACE_STARTUP_LOGS = "false";
  logDebug("disabled dd-trace startup logs");
}

setFeatureFlagsBaseUrl();

if (getEnvValue("DD_TRACE_ENABLED", "true").toLowerCase() === "true") {
  await initTracer();
}

const taskRootEnv = getEnvValue(lambdaTaskRootEnvVar, "");
const handlerEnv = getEnvValue(datadogHandlerEnvVar, "");
const extractorEnv = getEnvValue(traceExtractorEnvVar, "");
let traceExtractor;

if (extractorEnv) {
  try {
    traceExtractor = await load(taskRootEnv, extractorEnv);
    logDebug("loaded custom trace context extractor", { extractorEnv });
  } catch (error) {
    logError("an error occurred while loading the custom trace context extractor", { error, extractorEnv });
  }
}

let wrappedHandler;
try {
  wrappedHandler = datadog(await load(taskRootEnv, handlerEnv), { traceExtractor });
} catch (error) {
  await emitTelemetryOnErrorOutsideHandler(error, handlerEnv, Date.now());
  throw error;
}

export const handler = wrappedHandler;
