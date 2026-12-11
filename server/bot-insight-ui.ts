import type TelegramBot from "node-telegram-bot-api";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import { apiKeys, orders, payments, products, referrals, telegramUsers } from "@shared/schema";
import { storage } from "./storage";
import { formatPriceInCurrency } from "./currency";
import { SUPPORTED_LANGUAGES, type Language } from "./i18n";

export const BOT_UI_THEME_KEY = "TELEGRAM_BOT_UI_THEME";
export type BotUiTheme = "classic" | "insight";

export const EMOJI = {
  fire: { id: "5962895073485002976", fallback: "🔥" },
  wave: { id: "5834660359482380973", fallback: "👋" },
  shop: { id: "5920332557466997677", fallback: "🏪" },
  wallet: { id: "5769126056262898415", fallback: "👛" },
  profile: { id: "5882260605850620296", fallback: "🔗" },
  support: { id: "5875397965371151542", fallback: "🤝" },
  refer: { id: "5987880246865565644", fallback: "💰" },
  moneybag: { id: "6325444137797554944", fallback: "💰" },
  id_at: { id: "4924805777304061337", fallback: "📱" },
  calendar: { id: "5274055917766202507", fallback: "🗓" },
  bell: { id: "5834588100952594301", fallback: "🔔" },
  red_dot: { id: "5318840353510408444", fallback: "🔴" },
  laptop_coin: { id: "5193177581888755275", fallback: "💻" },
  referral_user: { id: "5332724926216428039", fallback: "📇" },
  check_green: { id: "5206607081334906820", fallback: "✔️" },
  link: { id: "5271604874419647061", fallback: "🔗" },
  api_gear: { id: "5431849893780034357", fallback: "⛏️" },
  key: { id: "5307843983102204243", fallback: "🔑" },
  dollar: { id: "5409048419211682843", fallback: "💰" },
  stats: { id: "5231200819986047254", fallback: "📊" },
  check_status: { id: "5834512372089230429", fallback: "🟢" },
  box: { id: "5884479287171485878", fallback: "📦" },
  hourglass: { id: "5451732530048802485", fallback: "⏳" },
  stock_alerts: { id: "5834663185570866661", fallback: "📣" },
  info_alerts: { id: "5832401533102199568", fallback: "ℹ️" },
  referral_alerts: { id: "5832370613632635973", fallback: "🌿" },
  back: { id: "6165956278221806862", fallback: "⏪" },
  binance: { id: "5830054183151080524", fallback: "🔸" },
  trc20: { id: "5814643080283821212", fallback: "♦️" },
  bep20: { id: "5829978819359937589", fallback: "🪙" },
  copy: { id: "5895770017458294953", fallback: "📋" },
  transfer_wallet: { id: "5902056028513505203", fallback: "💳" },
  selling_price: { id: "5893365462837760511", fallback: "💱" },
  regen_key: { id: "5893368370530621889", fallback: "🔄" },
  api_docs: { id: "5902432207519093015", fallback: "📖" },
  user_profile: { id: "5902335789798265487", fallback: "👥" },
  language: { id: "5834537802590589490", fallback: "🌐" },
  flag_en: { id: "5224321781321442532", fallback: "🇺🇸" },
  flag_vi: { id: "5222359651282071925", fallback: "🇻🇳" },
  flag_zh: { id: "5224435456220868088", fallback: "🇨🇳" },
  flag_id: { id: "5224405893960969756", fallback: "🇮🇩" },
  flag_es: { id: "5222024776976970940", fallback: "🇪🇸" },
  flag_ru: { id: "5449408995691341691", fallback: "🇷🇺" },
  flag_ar: { id: "5202079966761590204", fallback: "🇸🇦" },
} as const;

export type EmojiKey = keyof typeof EMOJI;

let cachedTheme: { value: BotUiTheme; fetchedAt: number } | null = null;

export function invalidateBotUiThemeCache(): void {
  cachedTheme = null;
}

export async function getBotUiTheme(): Promise<BotUiTheme> {
  const now = Date.now();
  if (cachedTheme && now - cachedTheme.fetchedAt < 5000) {
    return cachedTheme.value;
  }
  try {
    const row = await storage.getSetting(BOT_UI_THEME_KEY);
    const val: BotUiTheme = row?.value === "insight" ? "insight" : "classic";
    cachedTheme = { value: val, fetchedAt: now };
    return val;
  } catch {
    return "classic";
  }
}

export async function isInsightUiTheme(): Promise<boolean> {
  return (await getBotUiTheme()) === "insight";
}

export function escHtml(str: unknown): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Converts {emoji_name} placeholders into Telegram <tg-emoji emoji-id="...">FALLBACK</tg-emoji> tags
 * and substitutes optional template variables safely.
 */
export function buildText(template: string, vars: Record<string, string | number> = {}): string {
  return template.replace(/\{([a-z0-9_]+)\}/gi, (match, token: string) => {
    if (token in EMOJI) {
      const entry = EMOJI[token as EmojiKey];
      return `<tg-emoji emoji-id="${entry.id}">${entry.fallback}</tg-emoji>`;
    }
    if (Object.prototype.hasOwnProperty.call(vars, token)) {
      return String(vars[token]);
    }
    return match;
  });
}

export type BotButtonStyle = "success" | "primary" | "danger" | null;

export interface InsightButtonSpec {
  text: string;
  callback_data?: string;
  url?: string;
  copy_text?: { text: string };
  style?: "success" | "primary" | "danger";
  icon_custom_emoji_id?: string;
}

/**
 * Helper matching the spec signature: btn(text, callback, style=None, icon=None, extra=None)
 */
export function btn(
  text: string,
  callback?: string | null,
  style?: BotButtonStyle,
  icon?: EmojiKey | string | null,
  extra?: { url?: string; copy_text?: string },
): InsightButtonSpec {
  const out: InsightButtonSpec = { text };
  if (extra?.url) {
    out.url = extra.url;
  } else if (extra?.copy_text) {
    out.copy_text = { text: extra.copy_text };
  } else if (callback) {
    out.callback_data = callback;
  }
  if (style === "success" || style === "primary" || style === "danger") {
    out.style = style;
  }
  if (icon) {
    if (icon in EMOJI) {
      out.icon_custom_emoji_id = EMOJI[icon as EmojiKey].id;
    } else if (/^\d{10,}$/.test(icon)) {
      out.icon_custom_emoji_id = icon;
    }
  }
  return out;
}

/**
 * Edits the current message in place when possible (text messages), and transparently falls back
 * to sending a fresh message if the source message is missing, uneditable, or is a Classic photo banner.
 */
export async function editOrSendInsightScreen(
  targetBot: TelegramBot,
  chatId: number,
  htmlText: string,
  inline_keyboard: InsightButtonSpec[][],
  messageId?: number,
): Promise<TelegramBot.Message | void> {
  const reply_markup = { inline_keyboard } as any;
  if (messageId) {
    try {
      const edited = await targetBot.editMessageText(htmlText, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: "HTML",
        reply_markup,
        disable_web_page_preview: true,
      });
      return edited as any;
    } catch (err: any) {
      const msg = String(err?.message || err?.response?.body?.description || "").toLowerCase();
      if (msg.includes("message is not modified")) {
        return;
      }
      // If user clicked from a Classic photo banner message, remove the old photo card when transitioning cleanly
      if (msg.includes("there is no text in the message")) {
        targetBot.deleteMessage(chatId, messageId).catch(() => {});
      }
    }
  }

  return await targetBot.sendMessage(chatId, htmlText, {
    parse_mode: "HTML",
    reply_markup,
    disable_web_page_preview: true,
  });
}

function getCategoryEmojiId(category: string, fallbackProductEmojiId?: string | null): string {
  if (fallbackProductEmojiId) return fallbackProductEmojiId;
  const low = category.toLowerCase();
  if (low.includes("aws")) return "5785025630055700143";
  if (low.includes("digital ocean") || low.includes("digitalocean")) return "5785345544989710932";
  if (low.includes("linode")) return "5787285044846399857";
  if (low.includes("azure")) return "5785185643357279341";
  if (low.includes("gcp") || low.includes("google cloud")) return "5785061312643994750";
  if (low.includes("kamatera")) return "5785070770161980265";
  if (low.includes("gemini")) return "5377660214096974712";
  if (low.includes("chatgpt") || low.includes("openai") || low.includes("grok")) return "5404617696589390973";
  return EMOJI.box.id;
}

async function resolveStoreBranding(targetBot: TelegramBot): Promise<{
  storeName: string;
  botUsername: string;
  supportUsername: string;
  channelUrl: string | null;
  apiBaseUrl: string;
  apiDocsUrl: string;
}> {
  const [
    storeNameRow,
    supportUserRow,
    reviewsChannelRow,
    apiBaseRow,
    apiDocsRow,
    me,
  ] = await Promise.all([
    storage.getSetting("STORE_NAME"),
    storage.getSetting("SUPPORT_USERNAME"),
    storage.getSetting("REVIEWS_CHANNEL_URL"),
    storage.getSetting("API_BASE_URL"),
    storage.getSetting("API_DOCS_URL"),
    targetBot.getMe().catch(() => ({ username: "Imesh_cloud_bot" })),
  ]);

  const storeName = (storeNameRow?.value || "YouuHost").trim() || "YouuHost";
  const botUsername = (me as any)?.username || "Imesh_cloud_bot";
  const supportUsername = (supportUserRow?.value || "creativesStudios").replace(/^@/, "").trim() || "creativesStudios";
  const rawChannel = (reviewsChannelRow?.value || "").trim();
  const channelUrl = rawChannel && /^https?:\/\//i.test(rawChannel) ? rawChannel : null;

  let apiBaseUrl = (apiBaseRow?.value || "").trim();
  if (!apiBaseUrl || apiBaseUrl.endsWith("/custom")) {
    const appBase = (process.env.BASE_URL || "https://youuhost.com").replace(/\/+$/, "");
    apiBaseUrl = appBase.includes("youuhost.com") ? "https://api.youuhost.com" : `${appBase}/api/v1`;
  }
  const apiDocsUrl = (apiDocsRow?.value || "").trim() || `${apiBaseUrl.replace(/\/api\/v1$/, "")}/docs`;

  return { storeName, botUsername, supportUsername, channelUrl, apiBaseUrl, apiDocsUrl };
}

/**
 * [1] MAIN MENU (/start and main_menu)
 */
export async function sendInsightMainMenu(
  targetBot: TelegramBot,
  chatId: number,
  firstName: string,
  messageId?: number,
): Promise<void> {
  const { storeName, channelUrl } = await resolveStoreBranding(targetBot);
  const text = buildText(
    `<b>Welcome to {storeName}</b> {fire}\n\n` +
      `Hey {firstName} {wave}\n\n` +
      `We offer premium digital products at the best prices. Fast, secure, and fully automated delivery.\n\n` +
      `<blockquote>` +
      `{shop} Shop — Browse &amp; buy products\n` +
      `{wallet} Deposit — Add funds to your wallet\n` +
      `{profile} My Profile — Balance, orders &amp; settings\n` +
      `{support} Support — Get help\n` +
      `{refer} Refer &amp; Earn — Invite friends &amp; earn rewards` +
      `</blockquote>`,
    {
      storeName: escHtml(storeName),
      firstName: escHtml(firstName || "Friend"),
    },
  );

  const channelButton = channelUrl
    ? btn("Channel", null, null, "link", { url: channelUrl })
    : btn("Channel", "channel", null, "link");

  const keyboard: InsightButtonSpec[][] = [
    [btn("Shop", "buy", null, "shop")],
    [
      btn("Deposit", "add_funds", "success", "wallet"),
      btn("My Profile", "profile", "primary", "profile"),
    ],
    [btn("Support", "support", null, "support")],
    [btn("Refer & Earn", "referral_program", "primary", "refer")],
    [btn("API Key", "dev_api_menu", null, "api_gear")],
    [channelButton],
  ];

  await editOrSendInsightScreen(targetBot, chatId, text, keyboard, messageId);
}

/**
 * [2] SHOP — Available Products :
 * Categories with 2+ products -> 2-column grid "Category (N)"
 * Standalone categories (1 product) -> single row "Name — $price (Stock: N)"
 */
export async function sendInsightShopMenu(
  targetBot: TelegramBot,
  chatId: number,
  catalogData: { products: any[]; credCounts: Map<number, number> },
  messageId?: number,
): Promise<void> {
  const showOutOfStockSetting = await storage.getSetting("SHOW_OUT_OF_STOCK_PRODUCTS");
  const showOutOfStock = showOutOfStockSetting?.value === "true";

  const visibleByCat = new Map<string, any[]>();
  for (const p of catalogData.products) {
    if (p.status !== "available") continue;
    if ((p as any).showOnTelegram === false) continue;

    const stock = catalogData.credCounts.get(p.id) || 0;
    const preQuota =
      p.isPreorderEnabled || (p.preorderQuota && p.preorderQuota > 0)
        ? p.preorderQuota && p.preorderQuota > 0
          ? p.preorderQuota
          : 50
        : 0;
    if (stock === 0 && preQuota === 0 && !p.isPreorderEnabled && !showOutOfStock && (p as any).showOnTelegram !== true) {
      continue;
    }

    const cat = String(p.type || "Other").trim() || "Other";
    const list = visibleByCat.get(cat) || [];
    list.push({ product: p, stock, preQuota });
    visibleByCat.set(cat, list);
  }

  const categoryButtons: InsightButtonSpec[] = [];
  const singleProductRows: InsightButtonSpec[][] = [];

  for (const [cat, items] of visibleByCat.entries()) {
    if (items.length >= 2) {
      const catEmoji = getCategoryEmojiId(cat, items[0]?.product?.customEmojiId);
      categoryButtons.push(btn(`${cat} (${items.length})`, `cat_${cat}`, null, catEmoji));
    } else if (items.length === 1) {
      const { product: p, stock, preQuota } = items[0];
      const priceUsd = (p.price / 100) % 1 === 0 ? (p.price / 100).toFixed(0) : (p.price / 100).toFixed(2);
      const stockLabel = stock > 0 ? `Stock: ${stock}` : preQuota > 0 ? `Pre-Order: ${preQuota}` : `Stock: 0`;
      const prodEmoji = getCategoryEmojiId(cat, p.customEmojiId);
      singleProductRows.push([
        btn(`${p.name} — $${priceUsd} (${stockLabel})`, `prod_${p.id}`, null, prodEmoji),
      ]);
    }
  }

  const keyboard: InsightButtonSpec[][] = [];
  for (let i = 0; i < categoryButtons.length; i += 2) {
    keyboard.push(categoryButtons.slice(i, i + 2));
  }
  keyboard.push(...singleProductRows);

  if (keyboard.length === 0) {
    keyboard.push([btn("No products currently available", "insight_shop_refresh")]);
  }
  keyboard.push([btn("Refresh", "insight_shop_refresh", null, "regen_key"), btn("Back", "main_menu", null, "back")]);

  const text = `💼 <b>Available Products :</b>`;
  await editOrSendInsightScreen(targetBot, chatId, text, keyboard, messageId);
}

/**
 * [2b] SHOP Category drilldown (lists items inside selected category)
 */
export async function sendInsightCategoryMenu(
  targetBot: TelegramBot,
  chatId: number,
  category: string,
  catalogData: { products: any[]; credCounts: Map<number, number> },
  messageId?: number,
): Promise<void> {
  const showOutOfStock = (await storage.getSetting("SHOW_OUT_OF_STOCK_PRODUCTS"))?.value === "true";
  const keyboard: InsightButtonSpec[][] = [];

  for (const p of catalogData.products) {
    if (p.type !== category || p.status !== "available" || (p as any).showOnTelegram === false) continue;
    const stock = catalogData.credCounts.get(p.id) || 0;
    const preQuota =
      p.isPreorderEnabled || (p.preorderQuota && p.preorderQuota > 0)
        ? p.preorderQuota && p.preorderQuota > 0
          ? p.preorderQuota
          : 50
        : 0;
    if (stock === 0 && preQuota === 0 && !p.isPreorderEnabled && !showOutOfStock && (p as any).showOnTelegram !== true) {
      continue;
    }

    const priceUsd = (p.price / 100) % 1 === 0 ? (p.price / 100).toFixed(0) : (p.price / 100).toFixed(2);
    const stockLabel = stock > 0 ? `Stock: ${stock}` : preQuota > 0 ? `Pre-Order: ${preQuota}` : `Stock: 0`;
    const prodEmoji = getCategoryEmojiId(category, p.customEmojiId);
    keyboard.push([
      btn(`${p.name} — $${priceUsd} (${stockLabel})`, `prod_${p.id}`, null, prodEmoji),
    ]);
  }

  if (keyboard.length === 0) {
    keyboard.push([btn("No products available", "buy")]);
  }
  keyboard.push([btn("Refresh", `cat_${category}`, null, "regen_key"), btn("Back", "buy", null, "back")]);

  const text = buildText(`{box} <b>{cat}</b>\n\nSelect a product below:`, { cat: escHtml(category) });
  await editOrSendInsightScreen(targetBot, chatId, text, keyboard, messageId);
}

/**
 * Stock alert broadcast formatter matching Screen [2]
 */
export function buildInsightStockAlertPayload(
  product: { id: number; name: string; price: number; type?: string | null; customEmojiId?: string | null },
  addedCount: number,
  totalStock: number,
): { text: string; reply_markup: { inline_keyboard: InsightButtonSpec[][] } } {
  const priceUsdt = (product.price / 100).toFixed(2);
  const lowName = product.name.toLowerCase();
  const style: BotButtonStyle = lowName.includes("year") || lowName.includes("1y") || lowName.includes("12m")
    ? "success"
    : "primary";

  const text = `📣 ${addedCount} new stock added for <b>${escHtml(product.name)}</b>`;
  const button = btn(
    `${product.name} - ${priceUsdt} USDT (Stock: ${totalStock})`,
    `prod_${product.id}`,
    style,
    getCategoryEmojiId(product.type || product.name, product.customEmojiId),
  );
  return { text, reply_markup: { inline_keyboard: [[button]] } };
}

/**
 * [3] DEPOSIT
 */
export async function sendInsightDepositMenu(
  targetBot: TelegramBot,
  chatId: number,
  messageId?: number,
): Promise<void> {
  const text = buildText(
    `{moneybag} <b>How much amount do you want to add?</b>\n\n` +
      `Pick a preset below or choose Custom Amount.`,
  );
  const keyboard: InsightButtonSpec[][] = [
    [
      btn("$1", "insight_dep_1"),
      btn("$5", "insight_dep_5"),
      btn("$10", "insight_dep_10"),
      btn("$15", "insight_dep_15"),
    ],
    [btn("$20", "insight_dep_20"), btn("$25", "insight_dep_25")],
    [btn("✍️ Custom Amount", "insight_dep_custom")],
    [btn("Back", "main_menu", null, "back")],
  ];
  await editOrSendInsightScreen(targetBot, chatId, text, keyboard, messageId);
}

export async function sendInsightDepositMethodMenu(
  targetBot: TelegramBot,
  chatId: number,
  amountUsd: number,
  messageId?: number,
): Promise<void> {
  const cleanAmt = amountUsd % 1 === 0 ? amountUsd.toFixed(0) : amountUsd.toFixed(2);
  const text = buildText(
    `{moneybag} <b>Deposit $${cleanAmt} USDT</b>\n\n` +
      `Select your preferred payment method below:`,
  );
  const keyboard: InsightButtonSpec[][] = [
    [btn("Binance Pay / UID", `binance_amount_${cleanAmt}`, "success", "binance")],
    [
      btn("USDT • BEP-20", `bep20_amount_${cleanAmt}`, "primary", "bep20"),
      btn("USDT • TRC-20", `trc20_amount_${cleanAmt}`, "primary", "trc20"),
    ],
    [btn("Back", "add_funds", null, "back")],
  ];
  await editOrSendInsightScreen(targetBot, chatId, text, keyboard, messageId);
}

/**
 * [4] USER PROFILE
 */
export async function sendInsightProfileMenu(
  targetBot: TelegramBot,
  chatId: number,
  userId: string,
  msgFrom?: any,
  messageId?: number,
): Promise<void> {
  let tgUser = await storage.getTelegramUser(userId);
  if (!tgUser) {
    tgUser = await storage.createTelegramUser({
      telegramId: userId,
      username: msgFrom?.username || null,
      firstName: msgFrom?.first_name || "User",
      lastName: msgFrom?.last_name || null,
      balance: 0,
      lastAction: null,
    });
  }

  const balance = ((tgUser.balance || 0) / 100).toFixed(2);
  const joined = tgUser.createdAt
    ? new Date(tgUser.createdAt).toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);

  const formattedText = buildText(
    `{user_profile} <b>User profile</b>\n\n` +
      `{id_at} ID: <code>{uid}</code>\n` +
      `{moneybag} Balance: $${balance} USDT\n` +
      `{calendar} Joined: {joined}`,
    {
      uid: escHtml(tgUser.telegramId),
      joined: escHtml(joined),
    },
  );

  const keyboard: InsightButtonSpec[][] = [
    [btn("My Stats", "insight_stats", null, "stats")],
    [btn("Notifications", "insight_notifications", null, "bell")],
    [btn("My Orders", "purchase_history", null, "box")],
    [btn("Language", "change_language", null, "language")],
    [btn("Back", "main_menu", null, "back")],
  ];

  await editOrSendInsightScreen(targetBot, chatId, formattedText, keyboard, messageId);
}

/**
 * [5] MY STATS
 */
export async function sendInsightStatsMenu(
  targetBot: TelegramBot,
  chatId: number,
  userId: string,
  messageId?: number,
): Promise<void> {
  const tgUser = await storage.getTelegramUser(userId);
  if (!tgUser) return;

  const [userOrders, userPayments, userReferrals] = await Promise.all([
    db
      .select({
        id: orders.id,
        amountPaid: orders.amountPaid,
        price: products.price,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .leftJoin(products, eq(orders.productId, products.id))
      .where(eq(orders.telegramUserId, tgUser.id))
      .orderBy(desc(orders.createdAt)),
    db
      .select({
        amount: payments.amount,
        status: payments.status,
        paymentMethod: payments.paymentMethod,
      })
      .from(payments)
      .where(eq(payments.telegramUserId, tgUser.id))
      .catch(() => [] as any[]),
    db
      .select()
      .from(referrals)
      .where(eq(referrals.referrerTelegramId, userId))
      .catch(() => [] as any[]),
  ]);

  const orderCount = userOrders.length;
  const itemsBought = orderCount;
  const totalSpentCents = userOrders.reduce((sum, o) => sum + (o.amountPaid ?? o.price ?? 0), 0);
  const lastOrderDate =
    userOrders[0]?.createdAt ? new Date(userOrders[0].createdAt).toISOString().slice(0, 10) : "N/A";

  const depositsCount = userPayments.filter((p) => p.status === "completed").length;
  const pendingWithdrawals = userPayments.filter(
    (p) => p.status === "pending" && String(p.paymentMethod || "").includes("withdraw"),
  ).length;
  const withdrawnCents = userPayments
    .filter((p) => p.status === "completed" && String(p.paymentMethod || "").includes("withdraw"))
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

  const referralCount = userReferrals.length;
  const referralEarnedCents = userReferrals
    .filter((r) => r.status === "confirmed")
    .reduce((sum, r) => sum + (Number(r.rewardAmount) || 0), 0);
  const refBalanceUsd = (((tgUser as any).referralBalance || 0) / 100).toFixed(2);

  const text = buildText(
    `{stats} <b>My Stats</b>\n\n` +
      `{shop} Orders: ${orderCount}\n` +
      `{box} Items Bought: ${itemsBought}\n` +
      `{dollar} Total Spent: $${(totalSpentCents / 100).toFixed(2)}\n` +
      `{calendar} Last Order: ${escHtml(lastOrderDate)}\n\n` +
      `{wallet} Deposits: ${depositsCount}\n` +
      `{moneybag} Withdrawn: $${(withdrawnCents / 100).toFixed(2)}\n` +
      `{hourglass} Pending Withdrawals: ${pendingWithdrawals}\n\n` +
      `{referral_user} Referrals: ${referralCount}\n` +
      `{refer} Referral Earned: $${(referralEarnedCents / 100).toFixed(2)}\n` +
      `{wallet} Referral Balance: $${refBalanceUsd}`,
  );

  const keyboard: InsightButtonSpec[][] = [
    [btn("Refresh", "insight_stats", null, "regen_key")],
    [btn("Back", "profile", null, "back")],
  ];

  await editOrSendInsightScreen(targetBot, chatId, text, keyboard, messageId);
}

/**
 * [6] NOTIFICATIONS
 */
export async function sendInsightNotificationsMenu(
  targetBot: TelegramBot,
  chatId: number,
  userId: string,
  messageId?: number,
): Promise<void> {
  const tgUser = await storage.getTelegramUser(userId);
  if (!tgUser) return;

  const stockOn = (tgUser as any).notifyStockAlerts !== false;
  const infoOn = (tgUser as any).notifyInfoAlerts !== false;
  const refOn = (tgUser as any).notifyReferralBonus !== false;

  const text = buildText(`{bell} <b>Notifications :</b>`);
  const keyboard: InsightButtonSpec[][] = [
    [btn(`Stock Alerts: ${stockOn ? "ON" : "OFF"}`, "insight_notif_stock", stockOn ? "success" : "danger", "stock_alerts")],
    [btn(`Info Alerts: ${infoOn ? "ON" : "OFF"}`, "insight_notif_info", infoOn ? "success" : "danger", "info_alerts")],
    [btn(`Referral Bonus: ${refOn ? "ON" : "OFF"}`, "insight_notif_ref", refOn ? "success" : "danger", "referral_alerts")],
    [btn("Back", "profile", null, "back")],
  ];

  await editOrSendInsightScreen(targetBot, chatId, text, keyboard, messageId);
}

/**
 * [7] SELECT LANGUAGE
 */
export async function sendInsightLanguageMenu(
  targetBot: TelegramBot,
  chatId: number,
  userId: string,
  messageId?: number,
): Promise<void> {
  const tgUser = await storage.getTelegramUser(userId);
  const currLang = ((tgUser as any)?.selectedLanguage || "en") as Language;
  const currName = SUPPORTED_LANGUAGES[currLang]?.nativeName || "English";

  const text = buildText(
    `{language} <b>Select Your Language</b>\n\n` +
      `Choose your preferred language below:\n` +
      `<i>Current: ${escHtml(currName)}</i>`,
  );

  const keyboard: InsightButtonSpec[][] = [
    [
      btn(currLang === "en" ? "English ✓" : "English", "set_lang_en", null, "flag_en"),
      btn(currLang === "vi" ? "Tiếng Việt ✓" : "Tiếng Việt", "set_lang_vi", null, "flag_vi"),
    ],
    [
      btn(currLang === "zh" ? "中文 ✓" : "中文", "set_lang_zh", null, "flag_zh"),
      btn(currLang === "id" ? "Indonesia ✓" : "Indonesia", "set_lang_id", null, "flag_id"),
    ],
    [
      btn(currLang === "es" ? "Español ✓" : "Español", "set_lang_es", null, "flag_es"),
      btn(currLang === "ru" ? "Русский ✓" : "Русский", "set_lang_ru", null, "flag_ru"),
    ],
    [btn(currLang === "ar" ? "العربية ✓" : "العربية", "set_lang_ar", null, "flag_ar")],
    [btn("Back", "profile", null, "back")],
  ];

  await editOrSendInsightScreen(targetBot, chatId, text, keyboard, messageId);
}

/**
 * [8] SUPPORT
 */
export async function sendInsightSupportMenu(
  targetBot: TelegramBot,
  chatId: number,
  messageId?: number,
): Promise<void> {
  await storage.updateTelegramUserByChatId(chatId.toString(), { lastAction: null }).catch(() => {});
  const { supportUsername } = await resolveStoreBranding(targetBot);

  const text = buildText(
    `{red_dot} <b>Need Help?</b>\n\n` +
      `Contact our support team for assistance.\n` +
      `We are here to help 24/7 {support}`,
  );

  const keyboard: InsightButtonSpec[][] = [
    [btn("Contact Support", null, null, "support", { url: `https://t.me/${supportUsername}` })],
    [btn("Back", "main_menu", null, "back")],
  ];

  await editOrSendInsightScreen(targetBot, chatId, text, keyboard, messageId);
}

/**
 * [9] REFER & EARN
 */
export async function sendInsightReferralMenu(
  targetBot: TelegramBot,
  chatId: number,
  userId: string,
  messageId?: number,
): Promise<void> {
  const tgUser = await storage.getTelegramUser(userId);
  const { botUsername } = await resolveStoreBranding(targetBot);
  const refLink = `https://t.me/${botUsername}?start=ref_${userId}`;

  const now = Date.now();
  const h24 = now - 24 * 60 * 60 * 1000;
  const d7 = now - 7 * 24 * 60 * 60 * 1000;

  const userRefs = await db
    .select()
    .from(referrals)
    .where(eq(referrals.referrerTelegramId, userId))
    .catch(() => [] as any[]);

  const ref24h = userRefs.filter((r) => r.createdAt && new Date(r.createdAt).getTime() >= h24).length;
  const ref7d = userRefs.filter((r) => r.createdAt && new Date(r.createdAt).getTime() >= d7).length;
  const refTotal = userRefs.length;

  const availableCents = (tgUser as any)?.referralBalance || 0;
  const totalEarnedCents = userRefs
    .filter((r) => r.status === "confirmed")
    .reduce((sum, r) => sum + (Number(r.rewardAmount) || 0), 0);
  const transferredCents = Math.max(0, totalEarnedCents - availableCents);

  const text = buildText(
    `{laptop_coin} <b>Refer &amp; Earn</b>\n\n` +
      `{referral_user} Referred (24h): ${ref24h}\n` +
      `{referral_user} Referred (7d): ${ref7d}\n` +
      `{referral_user} Referred (Total): ${refTotal}\n\n` +
      `{moneybag} Total Earned: $${(totalEarnedCents / 100).toFixed(2)}\n` +
      `{wallet} Available: ${(availableCents / 100).toFixed(2)}\n` +
      `{check_green} Transferred: ${(transferredCents / 100).toFixed(2)}\n\n` +
      `<blockquote>Earn 2% of every purchase your referred users make above $2.\n` +
      `Only first-time users count.\n\n` +
      `Transfer earnings to wallet anytime.</blockquote>\n` +
      `{link} <b>Your Referral Link:</b>\n` +
      `<code>${escHtml(refLink)}</code>`,
  );

  const keyboard: InsightButtonSpec[][] = [
    [btn("Copy Referral Link", null, null, "copy", { copy_text: refLink })],
    [btn("Transfer to Wallet", "convert_ref_to_bal", null, "transfer_wallet")],
    [btn("Invite Stats", "insight_invite_stats", null, "stats")],
    [btn("Back", "main_menu", null, "back")],
  ];

  await editOrSendInsightScreen(targetBot, chatId, text, keyboard, messageId);
}

export async function sendInsightInviteStatsMenu(
  targetBot: TelegramBot,
  chatId: number,
  userId: string,
  messageId?: number,
): Promise<void> {
  const userRefs = await db
    .select()
    .from(referrals)
    .where(eq(referrals.referrerTelegramId, userId))
    .orderBy(desc(referrals.createdAt))
    .limit(10)
    .catch(() => [] as any[]);

  const confirmed = userRefs.filter((r) => r.status === "confirmed").length;
  const pending = userRefs.filter((r) => r.status !== "confirmed").length;

  const lines = userRefs.length
    ? userRefs
        .map(
          (r, i) =>
            `${i + 1}. User <code>${escHtml(r.referredTelegramId)}</code> · ${r.status === "confirmed" ? "✅ Confirmed" : "⏳ Pending"} ($${((Number(r.rewardAmount) || 0) / 100).toFixed(2)})`,
        )
        .join("\n")
    : "No invites yet. Share your referral link to start earning!";

  const text = buildText(
    `{stats} <b>Invite Stats</b>\n\n` +
      `Confirmed: <b>${confirmed}</b> · Pending: <b>${pending}</b>\n\n` +
      `<blockquote>${lines}</blockquote>`,
  );

  await editOrSendInsightScreen(
    targetBot,
    chatId,
    text,
    [[btn("Refresh", "insight_invite_stats", null, "regen_key")], [btn("Back", "referral_program", null, "back")]],
    messageId,
  );
}

/**
 * [10] DEVELOPER API DASHBOARD
 */
export async function sendInsightDeveloperApiMenu(
  targetBot: TelegramBot,
  chatId: number,
  userId: string,
  messageId?: number,
): Promise<void> {
  const tgUser = await storage.getTelegramUserByChatId(userId);
  if (!tgUser) {
    await targetBot.sendMessage(chatId, "⚠️ Please send /start first.").catch(() => {});
    return;
  }

  const { apiBaseUrl, apiDocsUrl } = await resolveStoreBranding(targetBot);
  const apiKey = await storage.getApiKeyByTelegramUser(tgUser.id);

  if (!apiKey || apiKey.status === "revoked") {
    const text = buildText(
      `{api_gear} <b>Developer API Dashboard</b>\n\n` +
        `<blockquote>{key} <b>Status:</b> No active API key yet\n` +
        `{dollar} <b>Balance:</b> $${((tgUser.balance || 0) / 100).toFixed(2)} USDT\n` +
        `🌐 <b>Base URL:</b> <code>${escHtml(apiBaseUrl)}</code></blockquote>\n\n` +
        `Generate your personal API key below to start integrating.`,
    );
    const kb: InsightButtonSpec[][] = [
      [btn("Create API Key", "create_api_key", "primary", "key")],
      [btn("API Documentation", null, null, "api_docs", { url: apiDocsUrl })],
      [btn("Back", "main_menu", null, "back")],
    ];
    await editOrSendInsightScreen(targetBot, chatId, text, kb, messageId);
    return;
  }

  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  const todayRows = await db
    .select({ amountPaid: orders.amountPaid })
    .from(orders)
    .where(and(eq(orders.apiKeyId, apiKey.id), gte(orders.createdAt, startOfDay)))
    .catch(() => [] as any[]);

  const todayOrdersCount = todayRows.length;
  const todayRevenueUsd = (
    todayRows.reduce((sum, r) => sum + (Number(r.amountPaid) || 0), 0) / 100
  ).toFixed(2);
  const allTimeOrders = apiKey.totalOrders || 0;
  const lastOrderText = apiKey.lastUsedAt
    ? new Date(apiKey.lastUsedAt).toISOString().slice(0, 16).replace("T", " ")
    : "—";
  const statusDisplay = apiKey.status === "active" ? `{check_status} ACTIVE` : `{red_dot} ${escHtml(apiKey.status.toUpperCase())}`;

  const text = buildText(
    `{api_gear} <b>Developer API Dashboard</b>\n\n` +
      `<blockquote>` +
      `{key} <b>Key:</b> <code>${escHtml(apiKey.key)}</code>\n` +
      `{dollar} <b>Balance:</b> $${((tgUser.balance || 0) / 100).toFixed(2)} USDT\n` +
      `{stats} <b>Status:</b> ${statusDisplay}\n` +
      `🌐 <b>Base URL:</b> <code>${escHtml(apiBaseUrl)}</code>` +
      `</blockquote>\n\n` +
      `<blockquote>` +
      `{stats} <b>Today</b> · ${todayOrdersCount} orders · <b>$${todayRevenueUsd}</b>\n` +
      `{box} <b>All time</b> · ${allTimeOrders} orders\n` +
      `{hourglass} <b>Last order</b> · ${escHtml(lastOrderText)}` +
      `</blockquote>`,
  );

  const keyboard: InsightButtonSpec[][] = [
    [
      btn("API Balance", "insight_api_balance", null, "wallet"),
      btn("API Orders", "insight_api_orders", null, "box"),
    ],
    [btn("My Selling Price", "insight_api_prices", null, "selling_price")],
    [btn("Regenerate Key", "insight_api_regen", null, "regen_key")],
    [btn("API Documentation", null, null, "api_docs", { url: apiDocsUrl })],
    [btn("Back", "main_menu", null, "back")],
  ];

  await editOrSendInsightScreen(targetBot, chatId, text, keyboard, messageId);
}

export async function sendInsightApiBalanceScreen(
  targetBot: TelegramBot,
  chatId: number,
  userId: string,
  messageId?: number,
): Promise<void> {
  const tgUser = await storage.getTelegramUserByChatId(userId);
  if (!tgUser) return;
  const apiKey = await storage.getApiKeyByTelegramUser(tgUser.id);

  const balUsd = ((tgUser.balance || 0) / 100).toFixed(2);
  const revUsd = (((apiKey?.revenue || 0) as number) / 100).toFixed(2);
  const text = buildText(
    `{wallet} <b>API Balance</b>\n\n` +
      `<blockquote>{dollar} <b>Wallet Balance:</b> $${balUsd} USDT\n` +
      `{stats} <b>API Spent:</b> $${revUsd} USDT\n` +
      `{key} <b>Status:</b> ${apiKey?.status === "active" ? "{check_status} ACTIVE" : "{red_dot} INACTIVE"}</blockquote>\n\n` +
      `Your API orders automatically deduct from your main USDT wallet balance.`,
  );
  await editOrSendInsightScreen(
    targetBot,
    chatId,
    text,
    [[btn("Deposit", "add_funds", "success", "wallet")], [btn("Back", "dev_api_menu", null, "back")]],
    messageId,
  );
}

export async function sendInsightApiOrdersScreen(
  targetBot: TelegramBot,
  chatId: number,
  userId: string,
  messageId?: number,
): Promise<void> {
  const tgUser = await storage.getTelegramUserByChatId(userId);
  if (!tgUser) return;
  const apiKey = await storage.getApiKeyByTelegramUser(tgUser.id);
  const recent = apiKey ? (await storage.getApiKeyOrders(apiKey.id)).slice(0, 10) : [];

  const body = recent.length
    ? recent
        .map((o) => {
          const dt = o.createdAt ? new Date(o.createdAt).toISOString().slice(0, 10) : "";
          const price = ((o.amountPaid ?? o.product?.price ?? 0) / 100).toFixed(2);
          return `#${o.id} · <b>${escHtml(o.product?.name || "Product")}</b> · $${price} (${escHtml(dt)})`;
        })
        .join("\n")
    : "No API orders placed yet.";

  const text = buildText(
    `{box} <b>Recent API Orders</b>\n\n<blockquote>${body}</blockquote>`,
  );
  await editOrSendInsightScreen(
    targetBot,
    chatId,
    text,
    [[btn("Refresh", "insight_api_orders", null, "regen_key")], [btn("Back", "dev_api_menu", null, "back")]],
    messageId,
  );
}

export async function sendInsightApiSellingPriceScreen(
  targetBot: TelegramBot,
  chatId: number,
  messageId?: number,
): Promise<void> {
  const allProducts = await db
    .select()
    .from(products)
    .where(and(eq(products.status, "available"), eq(products.isApiEnabled, true)))
    .limit(15)
    .catch(() => [] as any[]);

  const lines = allProducts.length
    ? allProducts
        .map((p) => {
          const cents = p.apiPrice ?? p.price;
          return `• <b>${escHtml(p.name)}</b> — <code>$${(cents / 100).toFixed(2)} USDT</code>`;
        })
        .join("\n")
    : "No API-enabled products listed right now.";

  const text = buildText(
    `{dollar} <b>My Selling Price (API Rates)</b>\n\n<blockquote>${lines}</blockquote>`,
  );
  await editOrSendInsightScreen(targetBot, chatId, text, [[btn("Back", "dev_api_menu", null, "back")]], messageId);
}
