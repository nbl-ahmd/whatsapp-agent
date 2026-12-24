import { ChannelOverview } from "@/components/channels/ChannelOverview";

export default function WhatsAppPage() {
  return (
    <ChannelOverview
      channel="whatsapp"
      name="WhatsApp"
      connectHint="Use a free Meta test number, or a practice number that needs no Meta account at all."
    />
  );
}
