import React, { createContext, useContext, useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

export type AdminThemeMode = "classic" | "super_professional";
export type SuperProColorMode = "dark" | "light";

interface AdminThemeContextValue {
  adminTheme: AdminThemeMode;
  setAdminTheme: (mode: AdminThemeMode) => void;
  toggleAdminTheme: () => void;
  isSavingTheme: boolean;
  superProColorMode: SuperProColorMode;
  setSuperProColorMode: (mode: SuperProColorMode) => void;
  toggleSuperProColorMode: () => void;
}

const STORAGE_THEME_KEY = "youuhost_admin_dashboard_theme";
const STORAGE_COLOR_KEY = "youuhost_super_pro_color_mode";

const AdminThemeContext = createContext<AdminThemeContextValue | null>(null);

function isAdminPath(): boolean {
  if (typeof window === "undefined") return false;
  const path = window.location.pathname.toLowerCase();
  const host = window.location.hostname.toLowerCase();
  return (
    path.startsWith("/imeshadmindashbord") ||
    host === "imeshmain2.youuhost.com" ||
    host.startsWith("imeshmain2.") ||
    host.startsWith("admin.")
  );
}

export function AdminThemeProvider({ children }: { children: React.ReactNode }) {
  const { toast } = useToast();
  const [adminTheme, setAdminThemeState] = useState<AdminThemeMode>(() => {
    if (typeof window === "undefined") return "classic";
    const saved = localStorage.getItem(STORAGE_THEME_KEY);
    return saved === "super_professional" ? "super_professional" : "classic";
  });

  const [superProColorMode, setSuperProColorModeState] = useState<SuperProColorMode>(() => {
    if (typeof window === "undefined") return "dark";
    const saved = localStorage.getItem(STORAGE_COLOR_KEY);
    return saved === "light" ? "light" : "dark";
  });

  const onAdminContext = isAdminPath();

  const { data: remoteSetting } = useQuery<{ key: string; value: string } | null>({
    queryKey: ["/api/settings/ADMIN_DASHBOARD_THEME"],
    queryFn: async () => {
      const res = await fetch("/api/settings/ADMIN_DASHBOARD_THEME", { credentials: "include" });
      if (!res.ok) return null;
      return res.json();
    },
    enabled: onAdminContext,
    retry: false,
    staleTime: 30000,
  });

  useEffect(() => {
    if (remoteSetting?.value === "super_professional" || remoteSetting?.value === "classic") {
      setAdminThemeState(remoteSetting.value);
      try {
        localStorage.setItem(STORAGE_THEME_KEY, remoteSetting.value);
      } catch {
        // ignore storage restrictions
      }
    }
  }, [remoteSetting?.value]);

  const mutation = useMutation({
    mutationFn: async (mode: AdminThemeMode) => {
      const res = await apiRequest("POST", "/api/settings", {
        key: "ADMIN_DASHBOARD_THEME",
        value: mode,
      });
      return res.json();
    },
    onSuccess: (_data, mode) => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings/ADMIN_DASHBOARD_THEME"] });
      toast({
        title: mode === "super_professional" ? "Super Professional Theme Activated" : "Classic Cyber Purple Restored",
        description:
          mode === "super_professional"
            ? "Admin dashboard switched to the Bundui Shadcn UI Kit layout."
            : "Admin dashboard switched back to your original purple layout.",
      });
    },
    onError: () => {
      toast({
        title: "Theme Updated Locally",
        description: "Switched in your browser; sign in as admin to sync across devices.",
      });
    },
  });

  const setAdminTheme = (mode: AdminThemeMode) => {
    setAdminThemeState(mode);
    try {
      localStorage.setItem(STORAGE_THEME_KEY, mode);
    } catch {
      // ignore
    }
    mutation.mutate(mode);
  };

  const toggleAdminTheme = () => {
    setAdminTheme(adminTheme === "super_professional" ? "classic" : "super_professional");
  };

  const setSuperProColorMode = (mode: SuperProColorMode) => {
    setSuperProColorModeState(mode);
    try {
      localStorage.setItem(STORAGE_COLOR_KEY, mode);
    } catch {
      // ignore
    }
  };

  const toggleSuperProColorMode = () => {
    setSuperProColorMode(superProColorMode === "dark" ? "light" : "dark");
  };

  useEffect(() => {
    if (typeof document === "undefined") return;
    const isAdmin = isAdminPath();
    if (isAdmin && adminTheme === "super_professional") {
      document.body.classList.add("admin-super-pro-body");
      document.body.classList.toggle("super-pro-light-body", superProColorMode === "light");
    } else {
      document.body.classList.remove("admin-super-pro-body", "super-pro-light-body");
    }
    return () => {
      document.body.classList.remove("admin-super-pro-body", "super-pro-light-body");
    };
  }, [adminTheme, superProColorMode]);

  return (
    <AdminThemeContext.Provider
      value={{
        adminTheme,
        setAdminTheme,
        toggleAdminTheme,
        isSavingTheme: mutation.isPending,
        superProColorMode,
        setSuperProColorMode,
        toggleSuperProColorMode,
      }}
    >
      {children}
    </AdminThemeContext.Provider>
  );
}

export function useAdminTheme(): AdminThemeContextValue {
  const ctx = useContext(AdminThemeContext);
  if (!ctx) {
    throw new Error("useAdminTheme must be used inside AdminThemeProvider");
  }
  return ctx;
}
