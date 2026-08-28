/** @type {import('next').NextConfig} */
const nextConfig = {
  // Photos are served straight from Vercel Blob's CDN, so the built-in
  // image optimizer is not needed (and it would cost extra transformations).
  images: { unoptimized: true },
};

export default nextConfig;
