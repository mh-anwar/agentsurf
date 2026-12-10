// Public surface of the lightpanda engine: the binary (find, install, check) and its process.
// Lightpanda is AGPL-3.0 and only ever runs as a separate process, with telemetry disabled.

export {
  findLightpanda,
  installLightpanda,
  uninstallLightpanda,
  lightpandaAsset,
  lightpandaCli,
  lightpandaDoctorLine,
  lightpandaDisabled,
  lightpandaEnv,
  lightpandaRoot,
  lightpandaStatus,
  lightpandaVersion,
  resetLightpandaCache,
  sha256File,
  LIGHTPANDA_NOTE,
  LIGHTPANDA_PINS,
  LIGHTPANDA_RELEASES,
  LIGHTPANDA_VERSION,
  type CliIo,
  type InstallOptions,
  type Installed,
  type LightpandaBinary,
  type LightpandaSource,
  type LightpandaStatus,
} from './binary.ts';
export {
  freePort,
  lightpandaServer,
  serveArgs,
  startLightpanda,
  type LightpandaLease,
  type LightpandaProcess,
  type LightpandaServer,
  type LightpandaServerOptions,
  type StartOptions,
} from './process.ts';
export { createLightpandaEngine, proxyProblem, LIGHTPANDA_CAPS, METADATA_CIDRS, type LightpandaEngineOptions } from './engine.ts';
