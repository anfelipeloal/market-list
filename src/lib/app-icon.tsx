import type { ReactElement } from "react";

// Shared drawing for every generated app icon: a shopping cart centered on the app's primary
// colour, used identically by src/app/icon.tsx (the browser tab's favicon), src/app/apple-icon.tsx
// (iOS's home-screen icon) and src/app/icons/[size]/route.tsx (the Web App Manifest's
// Android/Chrome icons). One shared element keeps every icon visually identical regardless of
// where, or at what size, it's rendered.
//
// The background always fills the square completely (no transparency, no padding), so the icon
// looks intentional whatever shape it ends up cropped to. How much of the square the cart itself
// covers depends on where the icon is shown, see AppIconFit.

// Matches globals.css: --primary / --primary-foreground, the same near-black-on-white pairing the
// rest of the UI uses for its highest-contrast surface (buttons, "Terminar compra") -- not a
// colour invented for this icon.
export const APP_ICON_BACKGROUND = "#171717";
export const APP_ICON_FOREGROUND = "#fafafa";

// "maskable": home-screen icons. Android crops a maskable icon to different shapes (circle,
// squircle, rounded square, ...), cutting up to roughly 20% off every side, so the cart stays
// inside the middle ~55% where nothing is ever clipped.
// "favicon": the browser tab, where nothing is cropped and every pixel counts at 32x32, so the cart
// fills most of the square instead.
export type AppIconFit = "maskable" | "favicon";
const GLYPH_RATIO: Record<AppIconFit, number> = { maskable: 0.55, favicon: 0.8 };

// Lucide's "shopping-cart" (ISC license, lucide-react v1.46.0), inlined as plain SVG because
// ImageResponse renders static markup and can't run Lucide's React component.
function CartGlyph({ size }: { size: number }): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={APP_ICON_FOREGROUND}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m2.05 2.05 1.099-.028a1 1 0 0 1 1.008.815l2.69 14.347A1 1 0 0 0 7.83 18H18" />
      <path d="M4.563 5h16.435a1 1 0 0 1 .981 1.204l-1.026 6.226A2 2 0 0 1 18.962 14H6.25" />
      <circle cx="18" cy="20" r="2" />
      <circle cx="8" cy="20" r="2" />
    </svg>
  );
}

export function renderAppIcon(size: number, fit: AppIconFit = "maskable"): ReactElement {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: APP_ICON_BACKGROUND,
      }}
    >
      <CartGlyph size={Math.round(size * GLYPH_RATIO[fit])} />
    </div>
  );
}
