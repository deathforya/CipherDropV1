// client/src/utils/perf.js

// Small helper to detect mobile-ish devices
function detectMobile() {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
}

// Main dynamic settings function
export function getDynamicSettings() {
  const isMobile = detectMobile();

  // Try to use Network Information API if available
  const conn =
    (typeof navigator !== "undefined" &&
      (navigator.connection ||
        navigator.mozConnection ||
        navigator.webkitConnection)) ||
    null;

  const downlink = conn && typeof conn.downlink === "number" ? conn.downlink : 5; // Mbps guess

  let highWaterMark;
  let lowWaterMark;
  let chunkSizeInitial;

  if (isMobile) {
    // Mobile: keep things conservative
    highWaterMark = 256 * 1024; // 256 KB
    lowWaterMark = 64 * 1024; // 64 KB
    chunkSizeInitial = 64 * 1024; // 64 KB
  } else {
    // Desktop / laptop
    highWaterMark = 512 * 1024; // 512 KB
    lowWaterMark = 128 * 1024; // 128 KB

    if (downlink > 50) {
      chunkSizeInitial = 256 * 1024; // good network, start at 256 KB
    } else if (downlink > 10) {
      chunkSizeInitial = 128 * 1024; // average desktop
    } else {
      chunkSizeInitial = 64 * 1024; // slower link
    }
  }

  return {
    highWaterMark,
    lowWaterMark,
    isMobile,
    chunkSizeInitial,
  };
}
