import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/", start_url: "/", name: "资产账本", short_name: "资产账本", lang: "zh-CN",
    display: "standalone", background_color: "#101b39", theme_color: "#101b39",
    icons: [
      { src: "/icon.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/mycost-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
