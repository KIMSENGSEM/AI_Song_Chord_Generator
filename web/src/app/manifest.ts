import type { MetadataRoute } from "next";

/** Web app manifest, served at /manifest.webmanifest (Next links it from every page automatically). */
export const THEME_COLOR = "#7c3aed"; // violet-600, matches --primary
export const BACKGROUND_COLOR = "#faf9fc"; // matches --background

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "AI Song Chord Generator",
    short_name: "Chords",
    description: "Upload a song, detect its chords, key and tempo, and export a printable chord sheet.",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: BACKGROUND_COLOR,
    theme_color: THEME_COLOR,
    categories: ["music", "productivity", "education"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      {
        name: "Upload Song",
        short_name: "Upload",
        description: "Upload a song to detect its chords",
        url: "/upload",
        icons: [{ src: "/icons/shortcut-upload-96.png", sizes: "96x96", type: "image/png" }],
      },
      {
        name: "My Songs",
        short_name: "Songs",
        description: "Your song library",
        url: "/songs",
        icons: [{ src: "/icons/shortcut-songs-96.png", sizes: "96x96", type: "image/png" }],
      },
    ],
  };
}
