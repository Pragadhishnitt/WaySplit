import type { Metadata, Viewport } from "next";
import "@fontsource-variable/manrope/index.css";
import "@fontsource-variable/jetbrains-mono/index.css";
import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";
import { ViewportProvider } from "./viewport";

export const metadata: Metadata = {
  title: "WaySplit: change one leg, see the whole trip",
  description: "Group trip cockpit on real bus and train timetables, composed by OpenUI with one model call.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0a101a" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <ViewportProvider>{children}</ViewportProvider>
      </body>
    </html>
  );
}
