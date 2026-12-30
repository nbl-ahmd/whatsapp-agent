/**
 * What customers call each account type. Sign-up and Settings both read these,
 * so the names always match. The keys are the values stored on the server.
 */
export const ACCOUNT_TYPE_NAMES = {
  byok: "Do it yourself",
  ai_included: "AI included",
  managed: "Done for you",
};

/**
 * True when we do the technical setup in Meta. An account that asked for our AI
 * stays "byok" until we approve it, so the request counts too.
 */
export const weSetUp = (onboarding) => onboarding?.accountType === "ai_included" || Boolean(onboarding?.aiWaiting);
