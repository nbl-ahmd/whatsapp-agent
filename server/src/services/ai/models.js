/** Models a service has switched off, or is about to. */
const RETIRED = ["gpt-4o-mini"];

/** Another company's models, which this service is sure to refuse. */
const FOREIGN = {
  "generativelanguage.googleapis.com": /^(gpt-|chatgpt-|o\d)/i,
  "api.openai.com": /^(models\/)?(gemini|gemma)/i,
};

/** False for a choice left over from another AI service, or from a model that is gone. */
export function canUseModel(model, baseUrl) {
  const host = URL.canParse(baseUrl ?? "") ? new URL(baseUrl).hostname : "";
  // Other services are free to use any name.
  if (!FOREIGN[host]) return true;
  return !RETIRED.includes(model) && !FOREIGN[host].test(model);
}

/** The model that answers: the agent's own choice if it can work, else the one in Settings. */
export function modelFor(choice, config) {
  return choice && !config.modelFixed && canUseModel(choice, config.baseUrl) ? choice : config.model;
}
