export default function manifest() {
  return {
    id: "/",
    name: "WhatsApp Agent",
    short_name: "Agent",
    description: "Answer every customer on WhatsApp and Instagram from one inbox.",
    start_url: "/inbox",
    scope: "/",
    display: "standalone",
    background_color: "#f7f7f8",
    theme_color: "#f7f7f8",
    icons: [
      { src: "/icons/app-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/app-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/app-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Chats", url: "/inbox" },
      { name: "Bookings", url: "/bookings" },
    ],
  };
}
