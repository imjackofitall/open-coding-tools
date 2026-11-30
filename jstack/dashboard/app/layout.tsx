import type { ReactNode } from "react";
import { DesignHead, htmlAttrs } from "../core/shell/head";
import { config } from "./kitchen";

export const metadata = { title: config.kitchen };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html {...htmlAttrs(config)}>
      <head>
        <DesignHead />
      </head>
      {/* dots: Sketchbook's dotted paper grid (sketchbook.css draws it only in that scheme). */}
      <body className="dots">{children}</body>
    </html>
  );
}
