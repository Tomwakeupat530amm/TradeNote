import type { MetadataRoute } from "next";
import vi from "../../messages/vi.json";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "TradeNote",
    short_name: "TradeNote",
    description: "Trading Journal & Prop Firm Risk Management",
    start_url: "/vi",
    display: "standalone",
    background_color: "#030712",
    theme_color: "#10b981",
    shortcuts: [
      {
        name: vi.Manifest.shortcut_log_name,
        short_name: vi.Manifest.shortcut_log_name,
        description: vi.Manifest.shortcut_log_description,
        url: "/vi?log=1",
        icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
    ],
    icons: [
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
    ],
  };
}
