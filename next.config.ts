import type { NextConfig } from "next";

const isDesktopBuild = process.env.NEXT_PUBLIC_DESKTOP_BUILD === "1";

const nextConfig: NextConfig = {
  output: isDesktopBuild ? "export" : undefined,
  images: isDesktopBuild
    ? {
        unoptimized: true,
      }
    : undefined,
  trailingSlash: isDesktopBuild,
};

export default nextConfig;
