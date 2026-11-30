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
      <body>{children}</body>
    </html>
  );
}
