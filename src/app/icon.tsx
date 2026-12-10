import { ImageResponse } from "next/og";
import { renderAppIcon } from "@/lib/app-icon";

// The browser tab's favicon, drawn from the same shared shopping cart as the home-screen icons
// (src/lib/app-icon.tsx). Next.js can't generate a favicon.ico, so this `icon` convention takes its
// place and emits the <link rel="icon"> itself. 32x32 is the size browser tabs and bookmarks
// actually display.
export const size = { width: 32, height: 32 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(renderAppIcon(32, "favicon"), size);
}
