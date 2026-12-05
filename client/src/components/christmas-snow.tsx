import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";

interface Flake {
  x: number;
  y: number;
  r: number;
  depth: number;
  vy: number;
  vx: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  alpha: number;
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

    let rafId = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let lastTs = performance.now();

    const makeFlake = (randomY: boolean): Flake => {
      const depth = 0.25 + Math.random() * 0.75;
      const r = 1.1 + depth * 2.5;
      return {
        x: Math.random() * width,
        y: randomY ? Math.random() * height : -10 - Math.random() * 40,
        r,
        depth,
        vy: 18 + depth * 38,
        vx: (Math.random() - 0.5) * 10 * depth,
        swayAmp: 8 + depth * 18,
        swayFreq: 0.45 + Math.random() * 0.75,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.35 + depth * 0.55,
      };
    };

    const targetCount = () => Math.min(85, Math.max(38, Math.round((width * height) / 22000)));
    let flakes: Flake[] = Array.from({ length: targetCount() }, () => makeFlake(true));

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      const want = targetCount();
      while (flakes.length < want) flakes.push(makeFlake(true));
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

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        for (let i = 0; i < flakes.length; i++) {
          const f = flakes[i];
          f.y += f.vy * dt;
          f.x += (f.vx + Math.sin(sec * f.swayFreq + f.phase) * f.swayAmp) * dt;

          if (f.y > height + 12) {
            flakes[i] = makeFlake(false);
            continue;
          }
          if (f.x < -12) f.x = width + 10;
          else if (f.x > width + 12) f.x = -10;

          const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r * 1.9);
          if (isDark) {
            grad.addColorStop(0, `rgba(255, 255, 255, ${f.alpha})`);
            grad.addColorStop(0.55, `rgba(219, 234, 254, ${f.alpha * 0.55})`);
            grad.addColorStop(1, "rgba(219, 234, 254, 0)");
          } else {
            // Crisp frosty ice-blue halo ensures snowflakes stay visible on light storefront ivory cards
            grad.addColorStop(0, `rgba(255, 255, 255, ${Math.min(0.95, f.alpha + 0.15)})`);
            grad.addColorStop(0.55, `rgba(147, 197, 253, ${f.alpha * 0.65})`);
            grad.addColorStop(1, "rgba(147, 197, 253, 0)");
          }
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r * 1.9, 0, Math.PI * 2);
          ctx.fill();
        }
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
