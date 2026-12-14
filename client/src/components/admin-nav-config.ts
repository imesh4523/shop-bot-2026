import {
  LayoutDashboard,
  Package,
  ShoppingCart,
  Settings,
  User,
  Users,
  Megaphone,
  ShieldCheck,
  ShieldAlert,
  Tag,
  Send,
  Share2,
  Smile,
  Ticket,
  LifeBuoy,
  Database,
  Clock,
  Key,
  ShoppingBag,
  Globe,
  Network,
  CreditCard,
  Layers,
  Puzzle,
  Mail,
  Sparkles,
  Flame,
  AlertOctagon,
  Smartphone,
} from "lucide-react";
import { GeminiRealIcon } from "./gemini-icon";

export interface AdminNavItem {
  name: string;
  cleanTitle: string;
  href: string;
  icon: any;
  group: "core" | "catalog" | "partners" | "system";
  highlight?: boolean;
  isGemini?: boolean;
  badgeCount?: number;
}

export function getAdminNavigation(pendingManualCount = 0): AdminNavItem[] {
  return [
    { name: "Gemini", cleanTitle: "Gemini Activation", href: "/imeshadmindashbord/gemini", icon: GeminiRealIcon, group: "core", highlight: true, isGemini: true },
    { name: "Dashboard", cleanTitle: "Dashboard", href: "/imeshadmindashbord", icon: LayoutDashboard, group: "core" },
    { name: "📱 Live Store & Mobile Editor", cleanTitle: "Live Store Editor", href: "/imeshadmindashbord/live-store", icon: Smartphone, group: "core", highlight: true },
    {
      name: "Manual Orders (Canva & YT)",
      cleanTitle: "Manual Orders",
      href: "/imeshadmindashbord/manual-orders",
      icon: Mail,
      group: "core",
      highlight: pendingManualCount > 0,
      badgeCount: pendingManualCount,
    },
    { name: "All Orders", cleanTitle: "All Orders", href: "/imeshadmindashbord/all-orders", icon: Layers, group: "core" },
    { name: "Orders", cleanTitle: "Store Orders", href: "/imeshadmindashbord/orders", icon: ShoppingCart, group: "core" },
    { name: "Pre-Orders", cleanTitle: "Pre-Orders", href: "/imeshadmindashbord/preorders", icon: Clock, group: "core" },
    { name: "Payments", cleanTitle: "Payments", href: "/imeshadmindashbord/payments", icon: User, group: "core" },
    { name: "PayHere Gateway", cleanTitle: "PayHere Gateway", href: "/imeshadmindashbord/payhere", icon: CreditCard, group: "core" },

    { name: "Products", cleanTitle: "Products", href: "/imeshadmindashbord/products", icon: Package, group: "catalog" },
    { name: "🔗 Product URLs / Slugs", cleanTitle: "Product URLs & Slugs", href: "/imeshadmindashbord/product-slugs", icon: Globe, group: "catalog", highlight: true },
    { name: "🏷️ API Catalog & Pricing", cleanTitle: "API Catalog & Pricing", href: "/imeshadmindashbord/api-catalog", icon: Tag, group: "catalog", highlight: true },
    { name: "Inventory", cleanTitle: "Inventory", href: "/imeshadmindashbord/inventory", icon: Package, group: "catalog" },
    { name: "Hero Banners & Slider", cleanTitle: "Hero Banners", href: "/imeshadmindashbord/hero-banners", icon: Sparkles, group: "catalog" },
    { name: "Best Sellers & Hot Deals", cleanTitle: "Best Sellers", href: "/imeshadmindashbord/best-sellers", icon: Flame, group: "catalog" },
    { name: "Categories & Badges", cleanTitle: "Categories & Badges", href: "/imeshadmindashbord/categories-manager", icon: Tag, group: "catalog" },
    { name: "Special Offers", cleanTitle: "Special Offers", href: "/imeshadmindashbord/special-offers", icon: Tag, group: "catalog" },
    { name: "Promo Codes", cleanTitle: "Promo Codes", href: "/imeshadmindashbord/promo-codes", icon: Ticket, group: "catalog" },

    { name: "⚡ API Store Tracker", cleanTitle: "API Store Tracker", href: "/imeshadmindashbord/connected-stores", icon: Network, group: "partners", highlight: true },
    { name: "TunVN MMO Partner", cleanTitle: "TunVN MMO", href: "/imeshadmindashbord/tunvn", icon: Globe, group: "partners" },
    { name: "N1Panel SMM", cleanTitle: "N1Panel SMM", href: "/imeshadmindashbord/n1panel", icon: Share2, group: "partners" },
    { name: "SocialPanel.pro SMM", cleanTitle: "SocialPanel.pro", href: "/imeshadmindashbord/socialpanel", icon: Share2, group: "partners" },
    { name: "Sandromania Shop", cleanTitle: "Sandromania Shop", href: "/imeshadmindashbord/sandromania", icon: ShoppingBag, group: "partners" },
    { name: "Reseller API (CSxStore)", cleanTitle: "Reseller API", href: "/imeshadmindashbord/cssx-api", icon: Puzzle, group: "partners" },
    { name: "Store Mesh Connect", cleanTitle: "Store Mesh", href: "/imeshadmindashbord/store-mesh", icon: Network, group: "partners" },
    { name: "API Keys", cleanTitle: "API Keys", href: "/imeshadmindashbord/api-keys", icon: Key, group: "partners" },
    { name: "Domain Automation", cleanTitle: "Domain Automation", href: "/imeshadmindashbord/domain-automation", icon: Globe, group: "partners" },

    { name: "Users", cleanTitle: "Users", href: "/imeshadmindashbord/users", icon: Users, group: "system" },
    { name: "Support Tickets", cleanTitle: "Support Tickets", href: "/imeshadmindashbord/support-tickets", icon: LifeBuoy, group: "system" },
    { name: "Email Hub & Receipts", cleanTitle: "Email Hub", href: "/imeshadmindashbord/email-hub", icon: Mail, group: "system" },
    { name: "Referral Program", cleanTitle: "Referral Program", href: "/imeshadmindashbord/referrals", icon: Users, group: "system" },
    { name: "Broadcast", cleanTitle: "Broadcast", href: "/imeshadmindashbord/broadcast", icon: Megaphone, group: "system" },
    { name: "🛠️ Maintenance Mode", cleanTitle: "Maintenance Mode", href: "/imeshadmindashbord/maintenance", icon: ShieldAlert, group: "system", highlight: true },
    { name: "Customer Audit & Fix", cleanTitle: "Customer Audit & Fix", href: "/imeshadmindashbord/customer-tracker", icon: ShieldCheck, group: "system" },
    { name: "🚨 Advanced Error Checker", cleanTitle: "Error Checker", href: "/imeshadmindashbord/error-checker", icon: AlertOctagon, group: "system", highlight: true },
    { name: "Update Reports & Trace", cleanTitle: "Update Reports", href: "/imeshadmindashbord/software-updates", icon: Sparkles, group: "system", highlight: true },
    { name: "AWS Checker", cleanTitle: "AWS Checker", href: "/imeshadmindashbord/aws-checker", icon: ShieldCheck, group: "system" },
    { name: "Spam Protector", cleanTitle: "Spam Protector", href: "/imeshadmindashbord/spam-protector", icon: ShieldAlert, group: "system" },
    { name: "Telegram Inspector", cleanTitle: "Telegram Inspector", href: "/imeshadmindashbord/telegram-inspector", icon: Smile, group: "system" },
    { name: "Telegram AI", cleanTitle: "Telegram AI", href: "/imeshadmindashbord/telegram-client", icon: Send, group: "system" },
    { name: "Auto Forward", cleanTitle: "Auto Forward", href: "/imeshadmindashbord/forward", icon: Share2, group: "system" },
    { name: "Database Backup", cleanTitle: "Database Backup", href: "/imeshadmindashbord/backups", icon: Database, group: "system" },
    { name: "Settings", cleanTitle: "Settings", href: "/imeshadmindashbord/settings", icon: Settings, group: "system" },
  ];
}
