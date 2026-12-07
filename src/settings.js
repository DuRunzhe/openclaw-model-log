import { PLUGIN_ID } from "./util.js";

/**
 * Persist plugin settings through the host's transactional config writer.
 * The config schema validates `language`, `currency`, and `currencyRates` on the
 * next plugin generation, so we only write normalized values here.
 */
export async function updatePluginConfig(api, mutate, t) {
  const runtime = api?.runtime?.config;
  if (!runtime?.mutateConfigFile) {
    throw new Error(t("error.configWriteUnavailable"));
  }
  await runtime.mutateConfigFile({
    afterWrite: { mode: "auto" },
    mutate(draft) {
      draft.plugins ??= {};
      draft.plugins.entries ??= {};
      const entries = draft.plugins.entries;
      const entry = (entries[PLUGIN_ID] ??= {});
      entry.config ??= {};
      mutate(entry.config, draft);
    },
  });
}
