import * as React from "react";
import { Link, useLocation } from "wouter";
import {
  ChevronUp,
  LogOut,
  Moon,
  Palette,
  PlusCircle,
  Settings,
  ShoppingCart,
  Sun,
  User as UserIcon,
} from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/hooks/use-auth";
import { useAdminTheme } from "./admin-theme-context";
import { getAdminNavigation, type AdminNavItem } from "./admin-nav-config";

const GROUP_LABELS: Array<{ key: AdminNavItem["group"]; label: string }> = [
  { key: "core", label: "Platform & Orders" },
  { key: "catalog", label: "Catalog & Marketing" },
  { key: "partners", label: "Partners & API" },
  { key: "system", label: "Operations & System" },
];

export function SuperProShell({
  children,
  pendingManualCount,
}: {
  children: React.ReactNode;
  pendingManualCount: number;
}) {
  const { superProColorMode } = useAdminTheme();
  const navItems = React.useMemo(() => getAdminNavigation(pendingManualCount), [pendingManualCount]);

  return (
    <div
      className={`admin-super-pro min-h-screen w-full ${
        superProColorMode === "light" ? "super-pro-light text-zinc-900" : "dark text-zinc-50"
      }`}
    >
      <SidebarProvider
        style={
          {
            "--sidebar-width": "16.5rem",
            "--header-height": "3.25rem",
          } as React.CSSProperties
        }
      >
        <BunduiAppSidebar navItems={navItems} pendingManualCount={pendingManualCount} />
        <SidebarInset className="min-w-0 bg-background">
          <BunduiSiteHeader navItems={navItems} />
          <div className="flex flex-1 flex-col">
            <div className="flex flex-1 flex-col gap-4 p-4 sm:p-6 max-w-7xl w-full mx-auto">
              {children}
            </div>
          </div>
        </SidebarInset>
      </SidebarProvider>
    </div>
  );
}

function BunduiAppSidebar({
  navItems,
  pendingManualCount,
}: {
  navItems: AdminNavItem[];
  pendingManualCount: number;
}) {
  const [location] = useLocation();
  const { isMobile, setOpenMobile } = useSidebar();
  const { user, logout } = useAuth();

  const closeIfMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  const isNavActive = (href: string) =>
    location === href ||
    (href === "/imeshadmindashbord/connected-stores" && location === "/imeshadmindashbord/api-store-tracker");

  return (
    <Sidebar variant="inset" collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild tooltip="YouuHost Admin">
              <Link href="/imeshadmindashbord" onClick={closeIfMobile}>
                <div className="flex size-7 items-center justify-center rounded-md overflow-hidden border border-border bg-card shrink-0">
                  <img src="/logo.png" alt="YouuHost" className="size-full object-cover" />
                </div>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-semibold tracking-tight">YouuHost Admin</span>
                  <span className="truncate text-[11px] text-muted-foreground">Super Professional</span>
                </div>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        {/* Quick Create & Orders strip adapted from Bundui NavMain */}
        <SidebarGroup className="pb-1">
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem className="flex items-center gap-1.5">
                <SidebarMenuButton
                  asChild
                  tooltip="Gemini Activation"
                  className="bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground active:bg-primary/90 font-medium"
                >
                  <Link href="/imeshadmindashbord/gemini" onClick={closeIfMobile}>
                    <PlusCircle className="size-4 shrink-0" />
                    <span>Gemini Activation</span>
                  </Link>
                </SidebarMenuButton>
                <Button
                  size="icon"
                  variant="outline"
                  asChild
                  className="size-8 shrink-0 group-data-[collapsible=icon]:hidden"
                  title="All Orders"
                >
                  <Link href="/imeshadmindashbord/all-orders" onClick={closeIfMobile}>
                    <ShoppingCart className="size-4" />
                    <span className="sr-only">All Orders</span>
                  </Link>
                </Button>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {GROUP_LABELS.map((grp) => {
          const items = navItems.filter((item) => item.group === grp.key);
          if (!items.length) return null;
          return (
            <SidebarGroup key={grp.key} className="py-1">
              <SidebarGroupLabel>{grp.label}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {items.map((item) => {
                    const active = isNavActive(item.href);
                    const Icon = item.icon;
                    return (
                      <SidebarMenuItem key={item.href}>
                        <SidebarMenuButton asChild isActive={active} tooltip={item.cleanTitle}>
                          <Link href={item.href} onClick={closeIfMobile}>
                            <Icon className="size-4 shrink-0" />
                            <span>{item.cleanTitle}</span>
                          </Link>
                        </SidebarMenuButton>
                        {item.badgeCount && item.badgeCount > 0 ? (
                          <SidebarMenuBadge className="bg-destructive text-destructive-foreground rounded-full px-1.5 text-[10px]">
                            {item.badgeCount}
                          </SidebarMenuBadge>
                        ) : null}
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          );
        })}
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton
                  size="lg"
                  className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                >
                  <Avatar className="h-8 w-8 rounded-lg">
                    <AvatarImage src={user?.profileImageUrl || undefined} alt={user?.firstName || "Admin"} />
                    <AvatarFallback className="rounded-lg bg-muted text-foreground font-semibold">
                      {user?.firstName?.[0] || "A"}
                    </AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-medium">{user?.firstName || "Administrator"}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {pendingManualCount > 0 ? `${pendingManualCount} pending manual` : "Admin Console"}
                    </span>
                  </div>
                  <ChevronUp className="ml-auto size-4" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                className="w-[--radix-dropdown-menu-trigger-width] min-w-56 rounded-lg"
                side={isMobile ? "bottom" : "right"}
                align="end"
                sideOffset={4}
              >
                <DropdownMenuLabel className="p-0 font-normal">
                  <div className="flex items-center gap-2 px-2 py-1.5 text-left text-sm">
                    <Avatar className="h-8 w-8 rounded-lg">
                      <AvatarImage src={user?.profileImageUrl || undefined} alt={user?.firstName || "Admin"} />
                      <AvatarFallback className="rounded-lg">{user?.firstName?.[0] || "A"}</AvatarFallback>
                    </Avatar>
                    <div className="grid flex-1 text-left text-sm leading-tight">
                      <span className="truncate font-medium">{user?.firstName || "Admin"}</span>
                      <span className="truncate text-xs text-muted-foreground">Administrator</span>
                    </div>
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem asChild>
                    <Link href="/imeshadmindashbord/profile" onClick={closeIfMobile} className="cursor-pointer">
                      <UserIcon className="mr-2 size-4" />
                      <span>Profile</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/imeshadmindashbord/settings" onClick={closeIfMobile} className="cursor-pointer">
                      <Settings className="mr-2 size-4" />
                      <span>Settings</span>
                    </Link>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => logout()} className="text-destructive cursor-pointer">
                  <LogOut className="mr-2 size-4" />
                  <span>Log out</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}

function BunduiSiteHeader({ navItems }: { navItems: AdminNavItem[] }) {
  const [location] = useLocation();
  const { setAdminTheme, isSavingTheme, superProColorMode, toggleSuperProColorMode } = useAdminTheme();

  const currentTitle = React.useMemo(() => {
    const match = navItems.find(
      (item) =>
        item.href === location ||
        (item.href === "/imeshadmindashbord/connected-stores" && location === "/imeshadmindashbord/api-store-tracker"),
    );
    return match?.cleanTitle || "Admin Console";
  }, [location, navItems]);

  return (
    <header className="sticky top-0 z-30 flex h-13 min-h-[3.25rem] shrink-0 items-center gap-2 border-b border-border bg-background/95 backdrop-blur px-4 lg:px-6">
      <div className="flex w-full items-center gap-2">
        <SidebarTrigger className="-ml-1" />
        <Separator orientation="vertical" className="mx-1 h-4" />
        <h1 className="text-sm sm:text-base font-semibold tracking-tight truncate">{currentTitle}</h1>

        <div className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={toggleSuperProColorMode}
            className="h-8 px-2.5 gap-1.5 text-xs"
            title={superProColorMode === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
          >
            {superProColorMode === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            <span className="hidden md:inline">{superProColorMode === "dark" ? "Light" : "Dark"}</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isSavingTheme}
            onClick={() => setAdminTheme("classic")}
            className="h-8 px-2.5 gap-1.5 text-xs font-medium"
            title="Switch back to Original Cyber Purple theme"
          >
            <Palette className="size-3.5" />
            <span className="hidden sm:inline">Switch to Classic UI</span>
            <span className="sm:hidden">Classic</span>
          </Button>
        </div>
      </div>
    </header>
  );
}
