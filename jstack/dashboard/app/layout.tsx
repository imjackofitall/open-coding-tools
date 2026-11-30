"use client";
// A client layout, like the page. A server layout importing ./kitchen would make every module's
// lazy View a client reference, and Next would put them all in the initial JS. So no `metadata`
// export: React puts the <title> in <head>, and the shell names the open module in it.
import type { ReactNode } from "react";
import { DesignFilters, DesignHead, htmlAttrs } from "../core/shell/head";
import { config } from "./kitchen";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html {...htmlAttrs(config)}>
      <head>
        <title>{config.kitchen}</title>
        <DesignHead />
      </head>
      {/* dots: Sketchbook's dotted paper grid (sketchbook.css draws it only in that scheme). The
          wobble filters come first in <body>, where the docs' layout puts them. */}
      <body className="dots">
        <DesignFilters />
        {children}
      </body>
    </html>
  );
}
