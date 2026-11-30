import type { NextConfig } from "next";
import { join } from "node:path";

const nextConfig: NextConfig = {
  output: "export",
  outputFileTracingRoot: join(__dirname, ".."),
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
