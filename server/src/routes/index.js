import aiAgentsRouter from "./aiAgents.js";
import authRouter from "./auth.js";
import automationsRouter from "./automations.js";
import bookingsRouter from "./bookings.js";
import callsRouter from "./calls.js";
import campaignsRouter from "./campaigns.js";
import operatorRouter from "./operator.js";
import otpRouter from "./otp.js";
import channelsRouter from "./channels.js";
import contactsRouter from "./contacts.js";
import conversationsRouter from "./conversations.js";
import dashboardRouter from "./dashboard.js";
import healthRouter from "./health.js";
import instagramRouter from "./instagram.js";
import knowledgeRouter from "./knowledge.js";
import instagramWebhookRouter from "./webhooks/instagram.js";
import integrationsRouter from "./integrations.js";
import logsRouter from "./logs.js";
import organizationsRouter from "./organizations.js";
import presetsRouter from "./presets.js";
import pushRouter from "./push.js";
import settingsRouter from "./settings.js";
import toolsRouter from "./tools.js";
import whatsappWebhookRouter from "./webhooks/whatsapp.js";
import whatsappRouter from "./whatsapp.js";

export function registerRoutes(app) {
  app.use("/health", healthRouter);

  // Meta calls these two; they are the only public write endpoints.
  app.use("/api/webhooks/whatsapp", whatsappWebhookRouter);
  app.use("/api/webhooks/instagram", instagramWebhookRouter);

  // Only our own media service calls this one, with a shared secret.
  app.use("/api/calls", callsRouter);

  app.use("/api/auth", authRouter);
  app.use("/api/organizations", organizationsRouter);
  app.use("/api/operator", operatorRouter);
  app.use("/api/settings", settingsRouter);
  app.use("/api/presets", presetsRouter);
  app.use("/api/push", pushRouter);
  app.use("/api/dashboard", dashboardRouter);
  app.use("/api/channels", channelsRouter);
  app.use("/api/contacts", contactsRouter);
  app.use("/api/conversations", conversationsRouter);
  app.use("/api/automations", automationsRouter);
  app.use("/api/bookings", bookingsRouter);
  app.use("/api/campaigns", campaignsRouter);
  app.use("/api/otp", otpRouter);
  app.use("/api/ai-agents", aiAgentsRouter);
  app.use("/api/tools", toolsRouter);
  app.use("/api/integrations", integrationsRouter);
  app.use("/api/logs", logsRouter);
  app.use("/api/whatsapp", whatsappRouter);
  app.use("/api/instagram", instagramRouter);
  app.use("/api/knowledge", knowledgeRouter);
}
