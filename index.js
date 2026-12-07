import { BillingManager } from "./src/billing.js";
import { CLI_DESCRIPTOR, registerModelLogCli } from "./src/cli.js";
import { registerModelLogCommand } from "./src/command.js";
import { readPluginConfig } from "./src/config.js";
import { resolveLogDir, resolveStateDir } from "./src/paths.js";
import { createRecorder } from "./src/recorder.js";
import { PLUGIN_ID, PLUGIN_NAME, PLUGIN_VERSION } from "./src/util.js";

const RUNTIME_MODES = new Set(["full", "discovery", "tool-discovery"]);

/**
 * OpenClaw Model Log
 *
 * Records the public, operational facts OpenClaw exposes for each model turn and
 * provider call: token counts (including prompt-cache reads/writes), latency,
 * outcome, byte sizes, and the provider/model identity. Prompt text is never
 * stored unless the operator explicitly enables it.
 */
const plugin = {
  id: PLUGIN_ID,
  name: PLUGIN_NAME,
  description: "Records per-turn model tokens, prompt-cache usage, latency, errors, and estimated cost to local JSONL logs.",
  version: PLUGIN_VERSION,

  register(api) {
    const logger = api.logger;
    const mode = api.registrationMode ?? "full";
    const runtimeReady = RUNTIME_MODES.has(mode);
    const cfg = readPluginConfig(api.pluginConfig);

    if (runtimeReady) {
      const stateDir = resolveStateDir(api);
      const logDir = resolveLogDir(cfg, api);
      const recorder = createRecorder({ api, cfg, logDir, stateDir, logger });
      const billing = new BillingManager({ api, cfg, logDir, logger });

      api.on("llm_input", recorder.handlers.llm_input);
      api.on("llm_output", recorder.handlers.llm_output);
      if (cfg.trackCalls) {
        api.on("model_call_ended", recorder.handlers.model_call_ended);
      }
      if (cfg.billing.enabled && typeof api.registerService === "function") {
        api.registerService({
          id: "model-log-billing",
          start() {
            billing.start();
          },
          stop() {
            billing.stop();
          },
        });
      }
      api.on("gateway_stop", async () => {
        billing.stop();
        await recorder.stop();
      });

      const entry = api.config?.plugins?.entries?.[PLUGIN_ID];
      if (entry?.hooks?.allowConversationAccess !== true) {
        logger?.warn?.(
          `[model-log] conversation-access hooks are disabled, so no turns will be recorded. ` +
            `Run: openclaw config set plugins.entries.${PLUGIN_ID}.hooks.allowConversationAccess true`,
        );
      }

      registerModelLogCommand(api, { logDir, cfg });
      logger?.debug?.(`[model-log] recording model usage to ${logDir}`);
    }

    api.registerCli(
      async ({ program, config, logger: cliLogger }) => {
        const cliCfg = readPluginConfig(config?.plugins?.entries?.[PLUGIN_ID]?.config ?? api.pluginConfig);
        const cliLogDir = resolveLogDir(cliCfg, api);
        registerModelLogCli(program, {
          cfg: cliCfg,
          logDir: cliLogDir,
          logger: cliLogger ?? logger,
          config,
          api,
        });
      },
      {
        commands: ["model-log"],
        descriptors: [CLI_DESCRIPTOR],
      },
    );
  },
};

export default plugin;
