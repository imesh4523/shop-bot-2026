import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";

interface Flake {
  x: number;
  y: number;
  size: number;
  depth: number;
  vy: number;
  vx: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  rot: number;
  vrot: number;
  alpha: number;
  variant: number; // 0..2 crystalline stars, 3 tiny crisp snow speck
}

/**
 * Draw an intricate 6-arm dendritic crystalline snowflake on an offscreen sprite canvas.
 */
function buildCrystalSprite(variant: number, isDark: boolean): HTMLCanvasElement {
  const s = 64;
  const c = document.createElement("canvas");
  c.width = s;
  c.height = s;
  const g = c.getContext("2d");
  if (!g) return c;

  const mid = s / 2;
  g.translate(mid, mid);
  g.lineCap = "round";
  g.lineJoin = "round";

  if (variant === 3) {
    // Crisp distant icy-blue snow dust speck (not a blurry ball)
    const r = g.createRadialGradient(0, 0, 0, 0, 0, 10);
    if (isDark) {
      r.addColorStop(0, "rgba(125,211,252,0.98)");
      r.addColorStop(0.45, "rgba(56,189,248,0.72)");
      r.addColorStop(0.85, "rgba(14,165,233,0.22)");
      r.addColorStop(1, "rgba(14,165,233,0)");
    } else {
      r.addColorStop(0, "rgba(14,116,228,0.96)");
      r.addColorStop(0.45, "rgba(56,189,248,0.78)");
      r.addColorStop(0.85, "rgba(125,211,252,0.28)");
      r.addColorStop(1, "rgba(125,211,252,0)");
    }
    g.fillStyle = r;
    g.beginPath();
    g.arc(0, 0, 10, 0, Math.PI * 2);
    g.fill();
    return c;
  }

  const traceArms = () => {
    const armLen = 23;
    for (let a = 0; a < 6; a++) {
      g.save();
      g.rotate((a * Math.PI) / 3);
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(0, -armLen);
      g.stroke();

      const b1Y = -armLen * 0.42;
      const b1Len = variant === 2 ? 6.5 : 5.5;
      g.beginPath();
      g.moveTo(-b1Len * 0.72, b1Y - b1Len * 0.72);
      g.lineTo(0, b1Y);
      g.lineTo(b1Len * 0.72, b1Y - b1Len * 0.72);
      g.stroke();

      const b2Y = -armLen * 0.73;
      const b2Len = variant === 0 ? 5.2 : 4.2;
      g.beginPath();
      g.moveTo(-b2Len * 0.72, b2Y - b2Len * 0.72);
      g.lineTo(0, b2Y);
      g.lineTo(b2Len * 0.72, b2Y - b2Len * 0.72);
      g.stroke();

      if (variant === 1) {
        g.beginPath();
        g.moveTo(-2.6, -armLen + 2.6);
        g.lineTo(0, -armLen);
        g.lineTo(2.6, -armLen + 2.6);
        g.stroke();
      }
      g.restore();
    }
  };

  if (!isDark) {
    // Vivid icy blue snow crystals so flakes stand out clearly on white storefront background
    g.shadowColor = "rgba(37, 99, 235, 0.52)";
    g.shadowBlur = 3.5;
    g.strokeStyle = "rgba(14, 116, 228, 0.96)";
    g.lineWidth = variant === 1 ? 2.15 : 2.35;
    traceArms();
  } else {
    // Rich icy cyan-blue crystals on dark backgrounds
    g.shadowColor = "rgba(56, 189, 248, 0.72)";
    g.shadowBlur = 4.5;
    g.strokeStyle = "rgba(103, 212, 255, 0.96)";
    g.lineWidth = variant === 1 ? 2.05 : 2.25;
    traceArms();
  }

  // Crisp hex core highlight
  g.fillStyle = isDark ? "rgba(186, 230, 253, 0.98)" : "rgba(96, 165, 250, 0.98)";
  g.beginPath();
  g.arc(0, 0, 2.2, 0, Math.PI * 2);
  g.fill();

  return c;
}

/**
 * Full-viewport non-blocking canvas snowfall overlay controlled live by CHRISTMAS_MODE setting.
 */
export function ChristmasSnow() {
  const [location] = useLocation();
  const isAdminRoute = location.startsWith("/imeshadmindashbord") || location === "/login";
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const { data } = useQuery<{ key: string; value: string }>({
    queryKey: ["/api/settings/CHRISTMAS_MODE"],
    queryFn: async () => {
      const res = await fetch("/api/settings/CHRISTMAS_MODE", {
        cache: "no-store",
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to fetch CHRISTMAS_MODE");
      return res.json();
    },
    refetchInterval: 2000,
    refetchIntervalInBackground: true,
    staleTime: 0,
    enabled: !isAdminRoute,
  });

  const enabled = !isAdminRoute && data?.value === "true";

  useEffect(() => {
    const root = document.documentElement;
    if (enabled) {
      root.classList.add("christmas-mode");
    } else {
      root.classList.remove("christmas-mode");
    }
    return () => {
      root.classList.remove("christmas-mode");
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const darkSprites = [0, 1, 2, 3].map((v) => buildCrystalSprite(v, true));
    const lightSprites = [0, 1, 2, 3].map((v) => buildCrystalSprite(v, false));

    let rafId = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let lastTs = performance.now();

    const makeFlake = (staggerTop: boolean, index = 0): Flake => {
      const depth = 0.2 + Math.random() * 0.8;
      const isSpeck = Math.random() < 0.36;
      const variant = isSpeck ? 3 : Math.floor(Math.random() * 3);
      const size = isSpeck ? 3.5 + depth * 4.5 : 8.5 + depth * 12.5;
      // Always start strictly above the top viewport edge so snow cascades down on refresh instead of popping mid-screen
      const startY = staggerTop
        ? index % 4 === 0
          ? -8 - Math.random() * 40
          : -48 - Math.random() * Math.min(height * 0.75, 460)
        : -16 - Math.random() * 52;
      return {
        x: Math.random() * width,
        y: startY,
        size,
        depth,
        vy: 18 + depth * 34,
        vx: (Math.random() - 0.5) * 9 * depth,
        swayAmp: 7 + depth * 15,
        swayFreq: 0.4 + Math.random() * 0.65,
        phase: Math.random() * Math.PI * 2,
        rot: Math.random() * Math.PI * 2,
        vrot: isSpeck ? 0 : (Math.random() < 0.5 ? -1 : 1) * (0.28 + Math.random() * 0.65),
        alpha: isSpeck ? 0.38 + depth * 0.48 : 0.5 + depth * 0.44,
        variant,
      };
    };

    const targetCount = () => Math.min(72, Math.max(30, Math.round((width * height) / 24000)));
    let flakes: Flake[] = Array.from({ length: targetCount() }, (_, i) => makeFlake(true, i));

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      const want = targetCount();
      while (flakes.length < want) flakes.push(makeFlake(true, flakes.length));
      if (flakes.length > want) flakes.length = want;
    };

    resize();
    window.addEventListener("resize", resize, { passive: true });

    const tick = (now: number) => {
      if (!document.hidden) {
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
        lastTs = now;
        const sec = now / 1000;
        const isDark = document.documentElement.classList.contains("dark");
        const sprites = isDark ? darkSprites : lightSprites;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        for (let i = 0; i < flakes.length; i++) {
          const f = flakes[i];
          f.y += f.vy * dt;
          f.x += (f.vx + Math.sin(sec * f.swayFreq + f.phase) * f.swayAmp) * dt;
          f.rot += f.vrot * dt;

          if (f.y > height + 24) {
            flakes[i] = makeFlake(false);
            continue;
          }
          if (f.x < -24) f.x = width + 20;
          else if (f.x > width + 24) f.x = -20;

          let edgeFade = 1;
          if (f.y < 28) edgeFade = Math.max(0, (f.y + 18) / 46);
          else if (f.y > height - 44) edgeFade = Math.max(0, (height + 16 - f.y) / 60);

          ctx.globalAlpha = f.alpha * edgeFade;
          const sp = sprites[f.variant];
          if (f.rot !== 0) {
            ctx.save();
            ctx.translate(f.x, f.y);
            ctx.rotate(f.rot);
            ctx.drawImage(sp, -f.size / 2, -f.size / 2, f.size, f.size);
            ctx.restore();
          } else {
            ctx.drawImage(sp, f.x - f.size / 2, f.y - f.size / 2, f.size, f.size);
          }
        }
        ctx.globalAlpha = 1;
      } else {
        lastTs = now;
      }
      rafId = requestAnimationFrame(tick);
    };

    const onVisibility = () => {
      lastTs = performance.now();
    };
    document.addEventListener("visibilitychange", onVisibility);
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
      ctx.globalAlpha = 1;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-40 w-full h-full"
    />
  );
}
