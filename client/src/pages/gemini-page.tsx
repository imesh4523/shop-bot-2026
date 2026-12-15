import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { GeminiRealIcon } from "@/components/gemini-icon";
import {
  Key,
  Link2,
  Copy,
  Check,
  ExternalLink,
  RefreshCw,
  Plus,
  Trash2,
  Eye,
  EyeOff,
  GitMerge,
  Split,
  RotateCw,
  Send,
  Settings,
  CheckCircle2,
  XCircle,
  Clock,
  Activity,
  PauseCircle,
  PlayCircle,
  Ban,
  Search,
  Sparkles,
  ShieldCheck,
  Loader2,
  AlertTriangle,
  History as HistoryIcon,
  Snowflake,
  Lock,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const NEW_GEMINI_API_BASE = "https://bullshit.services/api/v1/gemini-3m";
const OLD_GEMINI_API_BASE = "https://subcription.online/api/v1/gemini-3m";

interface PartnerKey {
  id: number;
  label: string | null;
  keyHash?: string;
  keyMask: string;
  product: string;
  totalUses: number;
  usedUses: number;
  remainingUses: number;
  status: string;
  providerUrl?: string | null;
  notes: string | null;
  linkCount: number;
  lastCheckedAt: string | null;
  createdAt: string;
  latestTask?: GeminiTask | null;
}

interface LinkTimerInfo {
  enabled: boolean;
  paused: boolean;
  frozen: boolean;
  freeze_reason: string | null;
  limit_seconds: number | null;
  elapsed_seconds: number;
  remaining_seconds: number | null;
  sync_at: number;
}

interface ClientLink {
  id: number;
  partnerKeyId: number;
  accessKey: string;
  keyHash?: string;
  fullSlug: string;
  clientName: string | null;
  maxUses: number;
  usedUses: number;
  status: string;
  providerUrl?: string | null;
  isFrozen?: boolean;
  freezeReason?: string | null;
  frozenAt?: string | null;
  timer?: LinkTimerInfo;
  notes: string | null;
  lastAccessedAt: string | null;
  createdAt: string;
  partnerKey: PartnerKey | null;
  latestTask?: GeminiTask | null;
}

interface GeminiTask {
  id: number;
  publicId: string;
  upstreamTaskId: number | null;
  partnerKeyId: number | null;
  clientLinkId: number | null;
  keyMask: string;
  email: string;
  verificationMethod: string;
  status: string;
  statusText: string | null;
  errorCode: string | null;
  message: string | null;
  refunded: boolean;
  queuePosition: number | null;
  queueTotal: number | null;
  etaMinMinutes?: number | null;
  etaMaxMinutes?: number | null;
  createdAt: string;
  updatedAt: string;
}

interface BatchCheckResultItem {
  line: number;
  key?: string;
  keyMask?: string;
  key_mask?: string;
  label?: string | null;
  partnerKeyId?: number;
  ok: boolean;
  category: string;
  total?: number;
  used?: number;
  remaining?: number;
  task_count?: number;
  error_code?: string;
  message?: string;
  latest_task?: {
    task_id?: number | string;
    status?: string;
    email?: string;
    queue_position?: number | null;
    queue_total?: number | null;
    eta_min_minutes?: number | null;
    eta_max_minutes?: number | null;
  } | null;
}

interface BatchCheckResponse {
  total?: number;
  synced?: number;
  valid?: number;
  invalid?: number;
  has_active?: boolean;
  summary?: {
    total: number;
    available: number;
    refunded: number;
    active: number;
    used: number;
    disabled?: number;
    invalid: number;
  };
  results: BatchCheckResultItem[];
}

interface OverviewResponse {
  config: {
    apiBaseUrl: string;
    maintenance: boolean;
    accepting: boolean;
    noticeText: string;
    noticeId: string;
    storeDomain: string;
  };
  providerPresets?: {
    defaultUrl: string;
    legacyUrl: string;
  };
  queue: {
    queued: number;
    subscribing: number;
    updated_at?: number;
  } | null;
  upstreamMaintenance?: {
    enabled: boolean;
    reason: string | null;
    ordersPaused: boolean;
    pauseReason: string | null;
    pauseRemainingSeconds: number | null;
    pauseResumeAt: number | null;
    fetchedAt: number;
  } | null;
  serverTime?: number;
  stats: {
    partnerKeysCount: number;
    activePartnerKeysCount: number;
    totalRemainingUses: number;
    clientLinksCount: number;
    activeClientLinksCount: number;
    totalTasksCount: number;
    activeTasksCount: number;
    successTasksCount: number;
  };
  partnerKeys: PartnerKey[];
  clientLinks: ClientLink[];
  tasks: GeminiTask[];
  operations: any[];
}

export default function GeminiPage() {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("active_links");
  const [copiedText, setCopiedText] = useState<string | null>(null);

  // Instant Client Link Generator state
  const [genMode, setGenMode] = useState<"new" | "saved">("new");
  const [rawPartnerCdkInput, setRawPartnerCdkInput] = useState("");
  const [selectedPartnerKeyId, setSelectedPartnerKeyId] = useState<string>("");
  const [clientNameInput, setClientNameInput] = useState("");
  const [customTagInput, setCustomTagInput] = useState("");
  const [maxUsesInput, setMaxUsesInput] = useState("1");
  const [generatedResult, setGeneratedResult] = useState<{
    url: string;
    accessKey: string;
    maxUses: number;
    partnerMask: string;
  } | null>(null);

  // Add Partner Key Vault state
  const [addKeysText, setAddKeysText] = useState("");
  const [addKeyLabel, setAddKeyLabel] = useState("");
  const [revealedKeys, setRevealedKeys] = useState<Record<number, string>>({});
  const [selectedMergeIds, setSelectedMergeIds] = useState<number[]>([]);
  const [mergeLabel, setMergeLabel] = useState("");

  // Split Modal state
  const [splitTarget, setSplitTarget] = useState<PartnerKey | null>(null);
  const [splitMode, setSplitMode] = useState<"equal" | "custom">("equal");
  const [splitQty, setSplitQty] = useState("2");
  const [splitParts, setSplitParts] = useState("");
  const [splitOutputModal, setSplitOutputModal] = useState<Array<{ rawCdk: string; remaining: number }> | null>(null);

  // Search & category filters
  const [activeLinksSearch, setActiveLinksSearch] = useState("");
  const [linksSearch, setLinksSearch] = useState("");
  const [linksFilter, setLinksFilter] = useState<"all" | "active" | "in_progress" | "frozen" | "paused" | "exhausted" | "revoked">("all");
  const [historySearch, setHistorySearch] = useState("");
  const [historyFilter, setHistoryFilter] = useState<"all" | "active" | "in_progress" | "frozen" | "exhausted">("all");
  const [tasksSearch, setTasksSearch] = useState("");
  const [tasksFilter, setTasksFilter] = useState<"all" | "active" | "success" | "failed" | "cancelled">("all");
  const [partnerKeysSearch, setPartnerKeysSearch] = useState("");
  const [partnerKeysFilter, setPartnerKeysFilter] = useState<"all" | "active" | "in_progress" | "exhausted" | "disabled" | "transformed">("all");
  const [keyHashLookup, setKeyHashLookup] = useState<Record<string, string>>({});

  // Checking List / Batch Key Checker state
  const [batchCheckInput, setBatchCheckInput] = useState("");
  const [batchCheckData, setBatchCheckData] = useState<BatchCheckResponse | null>(null);
  const [batchCheckFilter, setBatchCheckFilter] = useState<"all" | "available" | "refunded" | "active" | "used" | "disabled" | "invalid">("all");
  const [batchCheckSearch, setBatchCheckSearch] = useState("");

  // Edit Link Modal
  const [editLink, setEditLink] = useState<ClientLink | null>(null);
  const [editLinkMaxUses, setEditLinkMaxUses] = useState("1");
  const [editLinkClientName, setEditLinkClientName] = useState("");

  // Direct Submit Task state
  const [taskKeyId, setTaskKeyId] = useState<string>("");
  const [taskManualKey, setTaskManualKey] = useState("");
  const [taskEmail, setTaskEmail] = useState("");
  const [taskPassword, setTaskPassword] = useState("");
  const [taskMethod, setTaskMethod] = useState<"authenticator" | "backup">("backup");
  const [taskTotp, setTaskTotp] = useState("");
  const [taskCode1, setTaskCode1] = useState("");
  const [taskCode2, setTaskCode2] = useState("");

  // Config state
  const [cfgApiBase, setCfgApiBase] = useState(NEW_GEMINI_API_BASE);
  const [cfgDomain, setCfgDomain] = useState("youuhost.com");
  const [cfgNotice, setCfgNotice] = useState("");
  const [cfgMaintenance, setCfgMaintenance] = useState(false);
  const [cfgAccepting, setCfgAccepting] = useState(true);

  const { data, isLoading, refetch } = useQuery<OverviewResponse>({
    queryKey: ["/api/admin/gemini/overview"],
    queryFn: async () => {
      const res = await fetch("/api/admin/gemini/overview");
      if (!res.ok) throw new Error("Failed to load Gemini overview");
      return res.json();
    },
    refetchInterval: (query) => {
      const um = query.state.data?.upstreamMaintenance;
      return um?.enabled || um?.ordersPaused ? 2500 : 6000;
    },
  });

  const [nowEpochSec, setNowEpochSec] = useState(() => Math.floor(Date.now() / 1000));
  const upstreamMaint = data?.upstreamMaintenance;
  const serverClockOffset = data?.serverTime ? data.serverTime - Math.floor(Date.now() / 1000) : 0;
  const upstreamRemainingSec =
    upstreamMaint?.ordersPaused && upstreamMaint?.pauseResumeAt
      ? Math.max(0, upstreamMaint.pauseResumeAt - (nowEpochSec + serverClockOffset))
      : upstreamMaint?.pauseRemainingSeconds ?? null;

  useEffect(() => {
    if (!upstreamMaint?.ordersPaused && !upstreamMaint?.enabled) return;
    setNowEpochSec(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => {
      setNowEpochSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [upstreamMaint?.ordersPaused, upstreamMaint?.enabled, upstreamMaint?.pauseResumeAt]);

  useEffect(() => {
    if (upstreamMaint?.ordersPaused && upstreamRemainingSec === 0) {
      const t = setTimeout(() => refetch(), 1200);
      return () => clearTimeout(t);
    }
  }, [upstreamMaint?.ordersPaused, upstreamRemainingSec, refetch]);

  useEffect(() => {
    if (data?.config) {
      setCfgApiBase(data.config.apiBaseUrl);
      setCfgDomain(data.config.storeDomain);
      setCfgNotice(data.config.noticeText || "");
      setCfgMaintenance(data.config.maintenance);
      setCfgAccepting(data.config.accepting);
    }
    if (data?.partnerKeys) {
      const currentExists = selectedPartnerKeyId && data.partnerKeys.some((k) => String(k.id) === selectedPartnerKeyId);
      if (!currentExists) {
        const firstActive = data.partnerKeys.find((k) => k.status === "active" && k.remainingUses > 0) || data.partnerKeys[0];
        setSelectedPartnerKeyId(firstActive ? String(firstActive.id) : "");
      }
      const taskKeyExists = taskKeyId && data.partnerKeys.some((k) => String(k.id) === taskKeyId);
      if (!taskKeyExists) {
        const firstActiveTaskKey = data.partnerKeys.find((k) => k.status === "active" && k.remainingUses > 0) || data.partnerKeys[0];
        setTaskKeyId(firstActiveTaskKey ? String(firstActiveTaskKey.id) : "");
      }
    }
  }, [data?.config?.apiBaseUrl, data?.config?.storeDomain, data?.config?.maintenance, data?.config?.accepting, data?.partnerKeys]);

  // Lookup exact keyHash on server when admin pastes a full G3M-... or YH-... key into any search bar
  useEffect(() => {
    const queries = [activeLinksSearch, linksSearch, historySearch, partnerKeysSearch, tasksSearch]
      .map((s) => s.trim())
      .filter((s) => s.length >= 10 && /(?:g3m|yh)-/i.test(s));
    const missing = queries.filter((q) => keyHashLookup[q] === undefined);
    if (!missing.length) return;
    let cancelled = false;
    Promise.all(
      missing.map(async (q) => {
        try {
          const res = await fetch("/api/admin/gemini/lookup-hash", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ query: q }),
          });
          const json = await res.json();
          return [q, json?.keyHash || ""] as const;
        } catch {
          return [q, ""] as const;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      setKeyHashLookup((prev) => {
        const next = { ...prev };
        for (const [k, v] of pairs) next[k] = v;
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [activeLinksSearch, linksSearch, historySearch, partnerKeysSearch, tasksSearch]);

  const isDirectHostOrigin = (host: string) =>
    host.includes("localhost") ||
    host.includes("127.0.0.1") ||
    /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/.test(host);

  const buildPublicPortalUrl = (slugOrEmpty?: string) => {
    const host = typeof window !== "undefined" ? window.location.host : "";
    const isDirect = isDirectHostOrigin(host);
    const proto = isDirect ? window.location.protocol : "https:";
    const domain = isDirect ? host : (data?.config?.storeDomain || host.replace(/^imeshmain2\./, "") || "youuhost.com");
    const cleanSlug = slugOrEmpty ? `/${slugOrEmpty.replace(/^\/+/, "")}` : "/service-activation-gemini-com";
    return `${proto}//${domain}${cleanSlug}`;
  };

  const copyToClipboard = (text: string, label: string) => {
    const fallbackCopy = () => {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-9999px";
      ta.style.left = "-9999px";
      ta.style.fontSize = "16px";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try {
        ta.setSelectionRange(0, text.length);
      } catch {}
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    };
    const finish = () => {
      setCopiedText(text);
      toast({ title: `${label} copied`, description: text });
      setTimeout(() => setCopiedText(null), 2000);
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(finish, () => {
        if (fallbackCopy()) finish();
        else toast({ title: "Copy failed", description: "Please copy manually", variant: "destructive" });
      });
    } else if (fallbackCopy()) {
      finish();
    } else {
      toast({ title: "Copy failed", description: "Please copy manually", variant: "destructive" });
    }
  };

  const invalidateOverview = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/admin/gemini/overview"] });
  };

  // Generate Client Link Mutation
  const generateLinkMutation = useMutation({
    mutationFn: async () => {
      const body: any = {
        clientName: clientNameInput.trim() || undefined,
        customTag: customTagInput.trim() || undefined,
        maxUses: Number(maxUsesInput) || 1,
      };
      if (genMode === "new") {
        body.rawPartnerCdk = rawPartnerCdkInput.trim();
        body.partnerLabel = clientNameInput.trim() || undefined;
      } else {
        body.partnerKeyId = Number(selectedPartnerKeyId);
      }
      const res = await fetch("/api/admin/gemini/client-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Failed to generate client link");
      return json;
    },
    onSuccess: (res) => {
      const url = buildPublicPortalUrl(res.link.fullSlug);
      setGeneratedResult({
        url,
        accessKey: res.link.accessKey,
        maxUses: res.link.maxUses,
        partnerMask: res.partnerKey?.keyMask || "",
      });
      setRawPartnerCdkInput("");
      setClientNameInput("");
      setCustomTagInput("");
      invalidateOverview();
      toast({ title: "Client Activation Link Generated", description: url });
    },
    onError: (err: any) => {
      toast({ title: "Generation Failed", description: err.message, variant: "destructive" });
    },
  });

  // Add Partner Keys Mutation
  const addPartnerKeysMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/gemini/partner-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cdks: addKeysText, label: addKeyLabel }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Failed to add partner key");
      return json;
    },
    onSuccess: (res) => {
      setAddKeysText("");
      setAddKeyLabel("");
      invalidateOverview();
      const pendingSync = Array.isArray(res.saved) && res.saved.some((k: any) => !k.lastCheckedAt);
      toast({
        title: `Saved ${res.saved?.length || 0} Partner Key(s)`,
        description: res.errors?.length
          ? `${res.errors.length} failed verification.`
          : pendingSync
            ? "Saved to PostgreSQL (upstream temporarily unavailable — balance will auto-sync)."
            : "Verified with Partner API.",
      });
    },
    onError: (err: any) => {
      toast({ title: "Partner Key Error", description: err.message, variant: "destructive" });
    },
  });

  const syncAllKeysMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/gemini/partner-keys/sync-all", { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Batch sync failed");
      return json as BatchCheckResponse;
    },
    onSuccess: (res) => {
      invalidateOverview();
      if (Array.isArray(res.results)) {
        setBatchCheckData(res);
        setBatchCheckFilter("all");
      }
      toast({ title: "Batch Check Complete", description: `Checked ${res.synced ?? res.results?.length ?? 0} partner key(s) via /batch/check.` });
    },
    onError: (err: any) => {
      toast({ title: "Batch Check Failed", description: err.message, variant: "destructive" });
    },
  });

  const batchCheckKeysMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/gemini/keys/batch-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keysText: batchCheckInput }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Batch key check failed");
      return json as BatchCheckResponse;
    },
    onSuccess: (res) => {
      setBatchCheckData(res);
      setBatchCheckFilter("all");
      toast({
        title: "Checking List Ready",
        description: `Checked ${res.total ?? res.results.length} key(s): ${res.summary?.available ?? 0} available, ${res.summary?.active ?? 0} active.`,
      });
    },
    onError: (err: any) => {
      toast({ title: "Batch Check Failed", description: err.message, variant: "destructive" });
    },
  });

  const syncSingleKeyMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/admin/gemini/partner-keys/${id}/sync`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Sync failed");
      return json;
    },
    onSuccess: () => {
      invalidateOverview();
      toast({ title: "Key Refreshed" });
    },
    onError: (err: any) => {
      toast({ title: "Refresh Failed", description: err.message, variant: "destructive" });
    },
  });

  const replaceKeyMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/admin/gemini/partner-keys/${id}/replace`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Replace failed");
      return json;
    },
    onSuccess: (res) => {
      invalidateOverview();
      toast({
        title: "CDK Replaced",
        description: `New key ${res.newKey.keyMask} issued (${res.migratedLinks} client link(s) migrated).`,
      });
    },
    onError: (err: any) => {
      toast({ title: "Replace Failed", description: err.message, variant: "destructive" });
    },
  });

  const mergeKeysMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/gemini/partner-keys/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: selectedMergeIds, label: mergeLabel }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Merge failed");
      return json;
    },
    onSuccess: (res) => {
      setSelectedMergeIds([]);
      setMergeLabel("");
      invalidateOverview();
      toast({
        title: "CDKs Merged Successfully",
        description: `New CDK ${res.newKey.keyMask} has ${res.totalRemaining} total uses.`,
      });
    },
    onError: (err: any) => {
      toast({ title: "Merge Failed", description: err.message, variant: "destructive" });
    },
  });

  const splitKeyMutation = useMutation({
    mutationFn: async () => {
      if (!splitTarget) throw new Error("No key selected");
      const body: any =
        splitMode === "equal"
          ? { quantity: Number(splitQty) }
          : {
              parts: splitParts
                .split(/[\s,]+/)
                .map((x) => Number(x.trim()))
                .filter((n) => Number.isInteger(n) && n > 0),
            };
      const res = await fetch(`/api/admin/gemini/partner-keys/${splitTarget.id}/split`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Split failed");
      return json;
    },
    onSuccess: (res) => {
      setSplitTarget(null);
      setSplitOutputModal(res.keys.map((k: any) => ({ rawCdk: k.rawCdk, remaining: k.remaining })));
      invalidateOverview();
      toast({ title: "CDK Split Complete", description: `Issued ${res.keys.length} new keys.` });
    },
    onError: (err: any) => {
      toast({ title: "Split Failed", description: err.message, variant: "destructive" });
    },
  });

  const deletePartnerKeyMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/admin/gemini/partner-keys/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Delete failed");
    },
    onSuccess: () => {
      invalidateOverview();
      toast({ title: "Partner Key Removed" });
    },
  });

  const updateClientLinkMutation = useMutation({
    mutationFn: async (args: { id: number; patch: any }) => {
      const res = await fetch(`/api/admin/gemini/client-links/${args.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(args.patch),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Failed to update link");
      return json;
    },
    onSuccess: () => {
      setEditLink(null);
      invalidateOverview();
      toast({ title: "Client Link Updated" });
    },
    onError: (err: any) => {
      toast({ title: "Update Failed", description: err.message, variant: "destructive" });
    },
  });

  const deleteClientLinkMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/admin/gemini/client-links/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Delete failed");
    },
    onSuccess: () => {
      invalidateOverview();
      toast({ title: "Client Link Deleted" });
    },
  });

  const cancelClientLinkMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/admin/gemini/client-links/${id}/cancel`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Cancel failed");
      return json;
    },
    onSuccess: (res: any) => {
      invalidateOverview();
      const extra = res?.cancelledTasks ? ` (${res.cancelledTasks} queued task cancelled & refunded)` : "";
      toast({ title: "Client Link Cancelled", description: `Link disabled immediately.${extra}` });
    },
    onError: (err: any) => {
      toast({ title: "Cancel Failed", description: err.message, variant: "destructive" });
    },
  });

  const toggleFreezeClientLinkMutation = useMutation({
    mutationFn: async (args: { id: number; freeze: boolean }) => {
      const action = args.freeze ? "freeze" : "unfreeze";
      const res = await fetch(`/api/admin/gemini/client-links/${args.id}/${action}`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || `Failed to ${action} link`);
      return { json, freeze: args.freeze };
    },
    onSuccess: (res) => {
      invalidateOverview();
      toast({
        title: res.freeze ? "Client Link Frozen" : "Client Link Unfrozen",
        description: res.freeze
          ? "Key remains visible, but customer input is locked."
          : "Customer input unlocked and timer resumed.",
      });
    },
    onError: (err: any) => {
      toast({ title: "Freeze Toggle Failed", description: err.message, variant: "destructive" });
    },
  });

  const submitAdminTaskMutation = useMutation({
    mutationFn: async () => {
      const body: any = {
        partnerKeyId: taskKeyId ? Number(taskKeyId) : undefined,
        key: taskManualKey.trim() || undefined,
        email: taskEmail.trim(),
        password: taskPassword,
        method: taskMethod === "backup" ? "backup" : "authenticator",
        totp: taskMethod === "authenticator" ? taskTotp.trim() : undefined,
        codes: taskMethod === "backup" ? [taskCode1.trim(), taskCode2.trim()] : undefined,
      };
      const res = await fetch("/api/admin/gemini/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Task submission failed");
      return json;
    },
    onSuccess: () => {
      setTaskEmail("");
      setTaskPassword("");
      setTaskTotp("");
      setTaskCode1("");
      setTaskCode2("");
      invalidateOverview();
      toast({ title: "Activation Submitted", description: "Task queued on partner service." });
    },
    onError: (err: any) => {
      toast({ title: "Submission Failed", description: err.message, variant: "destructive" });
    },
  });

  const syncTasksMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/gemini/tasks/sync", { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Failed to sync tasks");
      return json;
    },
    onSuccess: (res) => {
      invalidateOverview();
      toast({ title: "Tasks Refreshed", description: `Synced ${res.syncedCount} active task(s).` });
    },
  });

  const cancelTaskMutation = useMutation({
    mutationFn: async (publicId: string) => {
      const res = await fetch(`/api/admin/gemini/tasks/${encodeURIComponent(publicId)}/cancel`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Cancel failed");
      return json;
    },
    onSuccess: () => {
      invalidateOverview();
      toast({ title: "Task Cancelled & Refunded" });
    },
    onError: (err: any) => {
      toast({ title: "Cannot Cancel Task", description: err.message, variant: "destructive" });
    },
  });

  const saveConfigMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/gemini/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiBaseUrl: cfgApiBase,
          storeDomain: cfgDomain,
          noticeText: cfgNotice,
          maintenance: cfgMaintenance,
          accepting: cfgAccepting,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Failed to save settings");
      return json;
    },
    onSuccess: () => {
      invalidateOverview();
      toast({ title: "Gemini Portal Settings Saved" });
    },
    onError: (err: any) => {
      toast({ title: "Save Failed", description: err.message, variant: "destructive" });
    },
  });

  const handleToggleReveal = async (id: number) => {
    if (revealedKeys[id]) {
      setRevealedKeys((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      return;
    }
    try {
      const res = await fetch(`/api/admin/gemini/partner-keys/${id}/reveal`);
      const json = await res.json();
      if (res.ok && json.cdk) {
        setRevealedKeys((prev) => ({ ...prev, [id]: json.cdk }));
      }
    } catch {
      toast({ title: "Failed to decrypt key", variant: "destructive" });
    }
  };

  const handleCopyPartnerKey = async (id: number) => {
    if (revealedKeys[id]) {
      copyToClipboard(revealedKeys[id], "Entered Partner Key");
      return;
    }
    try {
      const res = await fetch(`/api/admin/gemini/partner-keys/${id}/reveal`);
      const json = await res.json();
      if (res.ok && json.cdk) {
        setRevealedKeys((prev) => ({ ...prev, [id]: json.cdk }));
        copyToClipboard(json.cdk, "Entered Partner Key");
      } else {
        toast({ title: "Failed to decrypt key", variant: "destructive" });
      }
    } catch {
      toast({ title: "Failed to decrypt key", variant: "destructive" });
    }
  };

  const formatTimestamp = (iso: string | null | undefined) => {
    if (!iso) return "—";
    try {
      return new Date(iso).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return String(iso);
    }
  };

  const parseSearchTokens = (raw: string) => {
    const trimmed = raw.trim();
    const q = trimmed.toLowerCase();
    const strippedSlug = q.replace(/^https?:\/\/[^/]+\//i, "").replace(/^\//, "");
    const extractedKey = strippedSlug.replace(/^service-activation-gemini-com-/i, "");
    const tail4 = /^(?:g3m|yh)-/i.test(extractedKey) && extractedKey.length > 8 ? extractedKey.slice(-4) : "";
    const resolvedHash = trimmed ? keyHashLookup[trimmed] || "" : "";
    return { q, strippedSlug, extractedKey, tail4, resolvedHash };
  };

  const matchesPartnerKeyQuery = (pk: PartnerKey, rawQuery: string) => {
    const { q, extractedKey, tail4, resolvedHash } = parseSearchTokens(rawQuery);
    if (!q) return true;
    if (resolvedHash && pk.keyHash && pk.keyHash === resolvedHash) return true;
    const revealedVal = (revealedKeys[pk.id] || "").toLowerCase();
    return (
      pk.keyMask.toLowerCase().includes(q) ||
      pk.keyMask.toLowerCase().includes(extractedKey) ||
      (!!tail4 && pk.keyMask.toLowerCase().endsWith(tail4)) ||
      (pk.label || "").toLowerCase().includes(q) ||
      (pk.notes || "").toLowerCase().includes(q) ||
      revealedVal.includes(q) ||
      revealedVal.includes(extractedKey) ||
      (pk.latestTask?.email || "").toLowerCase().includes(q) ||
      (pk.latestTask?.publicId || "").toLowerCase().includes(q)
    );
  };

  const matchesClientLinkQuery = (l: ClientLink, rawQuery: string) => {
    const { q, strippedSlug, extractedKey, tail4, resolvedHash } = parseSearchTokens(rawQuery);
    if (!q) return true;
    const portalUrl = buildPublicPortalUrl(l.fullSlug).toLowerCase();
    if (resolvedHash && (l.keyHash === resolvedHash || l.partnerKey?.keyHash === resolvedHash)) return true;
    const pkRevealed = l.partnerKeyId && revealedKeys[l.partnerKeyId] ? revealedKeys[l.partnerKeyId].toLowerCase() : "";
    return (
      l.accessKey.toLowerCase().includes(q) ||
      l.accessKey.toLowerCase().includes(extractedKey) ||
      l.fullSlug.toLowerCase().includes(q) ||
      l.fullSlug.toLowerCase().includes(strippedSlug) ||
      portalUrl.includes(q) ||
      (l.clientName || "").toLowerCase().includes(q) ||
      (l.notes || "").toLowerCase().includes(q) ||
      (l.partnerKey?.label || "").toLowerCase().includes(q) ||
      (l.partnerKey?.keyMask || "").toLowerCase().includes(q) ||
      (!!tail4 && (l.partnerKey?.keyMask || "").toLowerCase().endsWith(tail4)) ||
      (!!pkRevealed && (pkRevealed.includes(q) || pkRevealed.includes(extractedKey))) ||
      (l.latestTask?.email || "").toLowerCase().includes(q) ||
      (l.latestTask?.publicId || "").toLowerCase().includes(q)
    );
  };

  const activeProviderLabel = (() => {
    const url = data?.config?.apiBaseUrl || cfgApiBase;
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  })();

  const partnerKeys = data?.partnerKeys || [];
  const allClientLinks = data?.clientLinks || [];
  const activeTraceBaseLinks = allClientLinks.filter((l) => {
    const ltSt = String(l.latestTask?.status || "").toLowerCase();
    const isTaskInProgress = ltSt === "pending" || ltSt === "running" || ltSt === "queued" || ltSt === "unknown";
    const isAvailable = l.status === "active" && !l.isFrozen && l.usedUses < l.maxUses;
    return isAvailable || isTaskInProgress;
  });
  const activeTraceLinks = activeTraceBaseLinks.filter((l) => matchesClientLinkQuery(l, activeLinksSearch));

  const filteredPartnerKeys = partnerKeys.filter((pk) => {
    if (!matchesPartnerKeyQuery(pk, partnerKeysSearch)) {
      const childLinks = allClientLinks.filter((l) => l.partnerKeyId === pk.id);
      if (!childLinks.some((l) => matchesClientLinkQuery(l, partnerKeysSearch))) return false;
    }
    const ltSt = String(pk.latestTask?.status || "").toLowerCase();
    const isTaskActive = ltSt === "pending" || ltSt === "running" || ltSt === "queued";
    if (partnerKeysFilter === "active") return pk.status === "active" && pk.remainingUses > 0;
    if (partnerKeysFilter === "in_progress") return isTaskActive;
    if (partnerKeysFilter === "exhausted") return pk.status === "exhausted" || (pk.status === "active" && pk.remainingUses <= 0);
    if (partnerKeysFilter === "disabled") return pk.status === "disabled" || pk.status === "invalid";
    if (partnerKeysFilter === "transformed") return pk.status === "merged" || pk.status === "replaced" || pk.status === "split";
    return true;
  });
  const clientLinks = allClientLinks.filter((l) => {
    if (!matchesClientLinkQuery(l, linksSearch)) return false;
    const ltSt = String(l.latestTask?.status || "").toLowerCase();
    const isTaskActive = ltSt === "pending" || ltSt === "running" || ltSt === "queued";
    if (linksFilter === "active") return l.status === "active" && !l.isFrozen && l.usedUses < l.maxUses;
    if (linksFilter === "in_progress") return isTaskActive;
    if (linksFilter === "frozen") return Boolean(l.isFrozen);
    if (linksFilter === "paused") return l.status === "paused";
    if (linksFilter === "exhausted") return l.status === "exhausted" || l.usedUses >= l.maxUses;
    if (linksFilter === "revoked") return l.status === "revoked";
    return true;
  });
  const tasks = (data?.tasks || []).filter((t) => {
    const { q, extractedKey, resolvedHash } = parseSearchTokens(tasksSearch);
    const linkedLink = t.clientLinkId ? allClientLinks.find((l) => l.id === t.clientLinkId) : undefined;
    const linkedPk = t.partnerKeyId ? partnerKeys.find((pk) => pk.id === t.partnerKeyId) : undefined;
    const matchesSearch =
      !q ||
      t.email.toLowerCase().includes(q) ||
      t.publicId.toLowerCase().includes(q) ||
      (t.upstreamTaskId ? String(t.upstreamTaskId).includes(q) : false) ||
      t.status.toLowerCase().includes(q) ||
      t.keyMask.toLowerCase().includes(q) ||
      t.keyMask.toLowerCase().includes(extractedKey) ||
      (t.statusText || "").toLowerCase().includes(q) ||
      (t.errorCode || "").toLowerCase().includes(q) ||
      (!!linkedLink && matchesClientLinkQuery(linkedLink, tasksSearch)) ||
      (!!linkedPk && matchesPartnerKeyQuery(linkedPk, tasksSearch)) ||
      (!!resolvedHash && linkedPk?.keyHash === resolvedHash);
    if (!matchesSearch) return false;
    const st = String(t.status || "").toLowerCase();
    if (tasksFilter === "active") return st === "pending" || st === "running" || st === "queued" || st === "unknown";
    if (tasksFilter === "success") return st === "success";
    if (tasksFilter === "failed") return st === "failed";
    if (tasksFilter === "cancelled") return st === "cancelled";
    return true;
  });

  const statusBadge = (status: string) => {
    switch (status) {
      case "active":
      case "success":
        return <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-500/30">{status}</Badge>;
      case "pending":
      case "running":
      case "queued":
        return <Badge className="bg-sky-500/20 text-sky-300 border-sky-500/30">{status}</Badge>;
      case "paused":
      case "exhausted":
        return <Badge className="bg-amber-500/20 text-amber-300 border-amber-500/30">{status}</Badge>;
      case "revoked":
        return <Badge className="bg-rose-500/20 text-rose-300 border-rose-500/30">cancelled</Badge>;
      default:
        return <Badge className="bg-rose-500/20 text-rose-300 border-rose-500/30">{status}</Badge>;
    }
  };

  const formatDurationHHMM = (totalSec?: number | null) => {
    const s = Math.max(0, Math.floor(Number(totalSec || 0)));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  };

  const formatEtaText = (etaMin?: number | null, etaMax?: number | null) => {
    const hasMin = etaMin !== null && etaMin !== undefined && Number.isFinite(Number(etaMin));
    const hasMax = etaMax !== null && etaMax !== undefined && Number.isFinite(Number(etaMax));
    if (!hasMin && !hasMax) return null;
    const mn = Math.max(0, Math.round(Number(hasMin ? etaMin : etaMax)));
    const mx = Math.max(0, Math.round(Number(hasMax ? etaMax : etaMin)));
    return mn === mx ? `ETA ~${mn}m` : `ETA ${Math.min(mn, mx)}–${Math.max(mn, mx)}m`;
  };

  const renderLiveTaskBadge = (task?: GeminiTask | null) => {
    if (!task) return null;
    const st = String(task.status || "").toLowerCase();
    const eta = formatEtaText(task.etaMinMinutes, task.etaMaxMinutes);
    if (st === "pending" || st === "queued") {
      const qPos = task.queuePosition
        ? ` · Pos #${task.queuePosition}${task.queueTotal ? `/${task.queueTotal}` : ""}`
        : "";
      return (
        <span className="inline-flex items-center gap-1 flex-wrap">
          <Badge className="bg-sky-500/20 text-sky-300 border-sky-500/35 text-[10px]">
            <Clock className="w-3 h-3 mr-1" /> In Queue{qPos}
          </Badge>
          {eta && (
            <Badge className="bg-amber-500/15 text-amber-200 border-amber-500/30 text-[10px] font-mono">
              {eta}
            </Badge>
          )}
        </span>
      );
    }
    if (st === "running") {
      return (
        <span className="inline-flex items-center gap-1 flex-wrap">
          <Badge className="bg-indigo-500/25 text-indigo-200 border-indigo-400/40 text-[10px] animate-pulse">
            <Activity className="w-3 h-3 mr-1" /> Processing
          </Badge>
          {eta && (
            <Badge className="bg-amber-500/15 text-amber-200 border-amber-500/30 text-[10px] font-mono">
              {eta}
            </Badge>
          )}
        </span>
      );
    }
    if (st === "success") {
      return (
        <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-500/35 text-[10px]">
          <CheckCircle2 className="w-3 h-3 mr-1" /> Activated
        </Badge>
      );
    }
    if (st === "failed") {
      return (
        <Badge className="bg-rose-500/20 text-rose-300 border-rose-500/35 text-[10px]">
          <AlertTriangle className="w-3 h-3 mr-1" /> Failed{task.errorCode ? ` (${task.errorCode})` : ""}
        </Badge>
      );
    }
    if (st === "cancelled") {
      return (
        <Badge className="bg-white/10 text-white/60 border-white/20 text-[10px]">
          Cancelled
        </Badge>
      );
    }
    return (
      <Badge className="bg-amber-500/20 text-amber-200 border-amber-500/30 text-[10px]">
        {task.status}
      </Badge>
    );
  };

  const renderLinkStatusChips = (link: ClientLink) => {
    const t = link.timer;
    return (
      <>
        {link.isFrozen && (
          <Badge className="bg-cyan-500/20 text-cyan-200 border-cyan-400/40 text-[10px]">
            <Snowflake className="w-3 h-3 mr-1" /> Frozen{link.freezeReason === "expired" ? " (Expired)" : ""}
          </Badge>
        )}
        {renderLiveTaskBadge(link.latestTask)}
        {t?.enabled && (
          <span
            className={`text-[11px] font-mono px-2 py-0.5 rounded-full border ${
              link.isFrozen
                ? "bg-rose-500/10 text-rose-300 border-rose-500/30"
                : t.paused
                  ? "bg-sky-500/15 text-sky-200 border-sky-400/35"
                  : "bg-purple-500/15 text-purple-200 border-purple-400/30"
            }`}
            title={t.paused ? "Timer paused while order is in queue/processing" : "24h remaining validity"}
          >
            {t.paused ? `Paused ${formatDurationHHMM(t.remaining_seconds)}` : `Valid ${formatDurationHHMM(t.remaining_seconds)}`}
          </span>
        )}
      </>
    );
  };

  const renderClientLinkActions = (link: ClientLink, compact = false) => {
    const url = buildPublicPortalUrl(link.fullSlug);
    const btnCls = compact ? "h-8 px-2 text-xs" : "h-8 text-xs";
    return (
      <>
        <Button size="sm" variant="outline" className={`${btnCls} border-white/15 text-white`} onClick={() => copyToClipboard(link.accessKey, "Generated Key")}>
          <Copy className="w-3.5 h-3.5 mr-1 shrink-0" />
          <span className="truncate">Copy Key</span>
        </Button>
        <Button size="sm" variant="outline" className={`${btnCls} border-emerald-500/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20`} onClick={() => copyToClipboard(url, "Client Link")}>
          {copiedText === url ? <Check className="w-3.5 h-3.5 mr-1 shrink-0" /> : <Copy className="w-3.5 h-3.5 mr-1 shrink-0" />}
          <span className="truncate">Copy URL</span>
        </Button>
        <Button size="sm" variant="outline" className={`${btnCls} border-sky-500/35 text-sky-200`} onClick={() => window.open(url, "_blank")}>
          <ExternalLink className="w-3.5 h-3.5 mr-1 shrink-0" />
          <span className="truncate">Open</span>
        </Button>
        <Button
          size="sm"
          variant="outline"
          className={`${btnCls} border-white/15 text-white`}
          onClick={() => {
            setEditLink(link);
            setEditLinkMaxUses(String(link.maxUses));
            setEditLinkClientName(link.clientName || "");
          }}
        >
          <span className="truncate">Edit Quota</span>
        </Button>
        <Button
          size="sm"
          variant="outline"
          className={
            link.isFrozen
              ? `${btnCls} border-emerald-500/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20`
              : `${btnCls} border-cyan-500/35 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20`
          }
          onClick={() => toggleFreezeClientLinkMutation.mutate({ id: link.id, freeze: !link.isFrozen })}
          disabled={toggleFreezeClientLinkMutation.isPending}
        >
          {link.isFrozen ? (
            <>
              <Lock className="w-3.5 h-3.5 mr-1 shrink-0" />
              <span className="truncate">Unfreeze</span>
            </>
          ) : (
            <>
              <Snowflake className="w-3.5 h-3.5 mr-1 shrink-0" />
              <span className="truncate">Freeze</span>
            </>
          )}
        </Button>
        {link.status === "active" ? (
          <Button
            size="sm"
            variant="outline"
            className={`${btnCls} border-amber-500/30 text-amber-300`}
            onClick={() => updateClientLinkMutation.mutate({ id: link.id, patch: { status: "paused" } })}
            disabled={updateClientLinkMutation.isPending}
          >
            <PauseCircle className="w-3.5 h-3.5 mr-1 shrink-0" />
            <span className="truncate">Pause</span>
          </Button>
        ) : link.status === "paused" ? (
          <Button
            size="sm"
            variant="outline"
            className={`${btnCls} border-emerald-500/30 text-emerald-300`}
            onClick={() => updateClientLinkMutation.mutate({ id: link.id, patch: { status: "active" } })}
            disabled={updateClientLinkMutation.isPending}
          >
            <PlayCircle className="w-3.5 h-3.5 mr-1 shrink-0" />
            <span className="truncate">Resume</span>
          </Button>
        ) : null}
        {link.status !== "revoked" ? (
          <Button
            size="sm"
            variant="outline"
            className={`${btnCls} border-rose-500/35 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20`}
            onClick={() => {
              if (window.confirm(`Cancel link "${link.clientName || link.accessKey}"? It will stop working immediately and any queued orders will be cancelled.`)) {
                cancelClientLinkMutation.mutate(link.id);
              }
            }}
            disabled={cancelClientLinkMutation.isPending}
          >
            <XCircle className="w-3.5 h-3.5 mr-1 shrink-0" />
            <span className="truncate">Cancel Link</span>
          </Button>
        ) : link.usedUses < link.maxUses ? (
          <Button
            size="sm"
            variant="outline"
            className={`${btnCls} border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/15`}
            onClick={() => updateClientLinkMutation.mutate({ id: link.id, patch: { status: "active" } })}
            disabled={updateClientLinkMutation.isPending}
          >
            <RotateCw className="w-3.5 h-3.5 mr-1 shrink-0" />
            <span className="truncate">Reactivate</span>
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          className="h-8 px-2 text-rose-400 hover:text-rose-300 hover:bg-rose-500/10"
          title="Delete Link"
          onClick={() => {
            if (window.confirm(`Permanently delete link "${link.clientName || link.accessKey}"?`)) {
              deleteClientLinkMutation.mutate(link.id);
            }
          }}
          disabled={deleteClientLinkMutation.isPending}
        >
          <Trash2 className="w-3.5 h-3.5" />
        </Button>
      </>
    );
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-16 animate-in overflow-x-hidden">
      {/* Top Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-white/10 pb-6">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-blue-500/20 via-purple-500/20 to-pink-500/20 border border-white/15 flex items-center justify-center shadow-2xl shrink-0">
            <GeminiRealIcon className="w-8 h-8" />
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
                Gemini AI Pro · Activation Hub
              </h1>
              <Badge className="bg-gradient-to-r from-blue-500/25 via-purple-500/25 to-pink-500/25 text-white border-white/20">
                6 Months Reseller API
              </Badge>
            </div>
            <p className="text-xs sm:text-sm text-white/50 mt-1">
              Manage partner CDKs, generate client-ready <span className="font-mono text-purple-300">/service-activation-gemini-com-YH-...</span> links, and monitor live activations.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center gap-1.5 text-xs">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span className="text-white/60">Provider:</span>
            <b className="text-emerald-300 font-mono">{activeProviderLabel}</b>
          </div>
          <div className="px-3.5 py-2 rounded-xl bg-white/[0.04] border border-white/10 flex items-center gap-3 text-xs">
            <span className="flex items-center gap-1.5 text-white/70">
              <Clock className="w-3.5 h-3.5 text-amber-400" />
              Queue: <b className="text-white font-mono">{data?.queue?.queued ?? "—"}</b>
            </span>
            <span className="text-white/20">|</span>
            <span className="flex items-center gap-1.5 text-white/70">
              <Activity className="w-3.5 h-3.5 text-sky-400" />
              Processing: <b className="text-white font-mono">{data?.queue?.subscribing ?? "—"}</b>
            </span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => refetch()}
            className="border-white/15 bg-white/5 hover:bg-white/10 text-white"
          >
            <RefreshCw className="w-4 h-4 mr-1.5" /> Refresh
          </Button>
          <Button
            size="sm"
            onClick={() => window.open(buildPublicPortalUrl(), "_blank")}
            className="bg-gradient-to-r from-blue-600 via-purple-600 to-pink-600 hover:opacity-90 text-white border-0 shadow-lg"
          >
            <ExternalLink className="w-4 h-4 mr-1.5" /> Open Client Portal
          </Button>
        </div>
      </div>

      {/* Upstream Maintenance / Queue Pause Live Banner */}
      {(upstreamMaint?.enabled || upstreamMaint?.ordersPaused) && (
        <div
          className={`rounded-2xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
            upstreamMaint.enabled
              ? "bg-rose-500/10 border-rose-500/30 text-rose-200"
              : "bg-amber-500/10 border-amber-500/30 text-amber-200"
          }`}
        >
          <div className="flex items-start sm:items-center gap-2.5 text-xs sm:text-sm">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 sm:mt-0" />
            <div>
              <span className="font-bold">
                {upstreamMaint.enabled ? "Provider Maintenance Active" : "Provider Temporarily Paused New Orders"}
              </span>
              {(upstreamMaint.enabled ? upstreamMaint.reason : upstreamMaint.pauseReason) && (
                <span className="text-white/80 ml-2">
                  — {upstreamMaint.enabled ? upstreamMaint.reason : upstreamMaint.pauseReason}
                </span>
              )}
            </div>
          </div>
          {upstreamMaint.ordersPaused && upstreamRemainingSec !== null && (
            <div className="font-mono text-xs font-bold px-2.5 py-1 rounded-lg bg-black/30 border border-white/10 shrink-0 self-start sm:self-center">
              {upstreamRemainingSec > 0
                ? `Resumes in ${Math.floor(upstreamRemainingSec / 60)}:${String(upstreamRemainingSec % 60).padStart(2, "0")}`
                : "Checking recovery…"}
            </div>
          )}
        </div>
      )}

      {/* Summary Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="glass-card border-white/10 bg-white/[0.03]">
          <CardContent className="p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-white/40">Remaining Partner Credits</p>
            <p className="text-3xl font-black text-white font-mono mt-1">{data?.stats.totalRemainingUses ?? 0}</p>
            <p className="text-xs text-emerald-400 mt-1">{data?.stats.activePartnerKeysCount ?? 0} active partner CDK(s)</p>
          </CardContent>
        </Card>
        <Card className="glass-card border-white/10 bg-white/[0.03]">
          <CardContent className="p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-white/40">Client Activation Links</p>
            <p className="text-3xl font-black text-white font-mono mt-1">{data?.stats.clientLinksCount ?? 0}</p>
            <p className="text-xs text-purple-300 mt-1">{data?.stats.activeClientLinksCount ?? 0} active links</p>
          </CardContent>
        </Card>
        <Card className="glass-card border-white/10 bg-white/[0.03]">
          <CardContent className="p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-white/40">Live Running Tasks</p>
            <p className="text-3xl font-black text-white font-mono mt-1">{data?.stats.activeTasksCount ?? 0}</p>
            <p className="text-xs text-sky-300 mt-1">Pending &amp; subscribing</p>
          </CardContent>
        </Card>
        <Card className="glass-card border-white/10 bg-white/[0.03]">
          <CardContent className="p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-white/40">Completed Activations</p>
            <p className="text-3xl font-black text-white font-mono mt-1">{data?.stats.successTasksCount ?? 0}</p>
            <p className="text-xs text-white/50 mt-1">Out of {data?.stats.totalTasksCount ?? 0} total tasks</p>
          </CardContent>
        </Card>
      </div>

      {/* HERO FEATURE: Instant Partner API Key -> Client Activation Link Generator */}
      <Card className="border border-purple-500/30 bg-gradient-to-br from-blue-950/35 via-purple-950/30 to-pink-950/25 shadow-2xl overflow-hidden">
        <CardHeader className="pb-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl bg-white/10 border border-white/15">
                <Link2 className="w-5 h-5 text-purple-300" />
              </div>
              <div>
                <CardTitle className="text-lg font-black text-white">
                  Generate Branded Client Activation Link
                </CardTitle>
                <CardDescription className="text-white/60 text-xs">
                  Paste your Partner CDK (or pick a saved key) to mint a client-safe{" "}
                  <code className="text-purple-300">/service-activation-gemini-com-YH-...</code> link.
                </CardDescription>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 self-start">
              <div className="flex items-center gap-1.5 bg-black/30 p-1 rounded-xl border border-white/10">
                <Button
                  type="button"
                  size="sm"
                  variant={genMode === "new" ? "default" : "ghost"}
                  onClick={() => setGenMode("new")}
                  className={genMode === "new" ? "bg-purple-600 text-white h-8 text-xs" : "text-white/60 h-8 text-xs"}
                >
                  Paste Partner Key
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={genMode === "saved" ? "default" : "ghost"}
                  onClick={() => setGenMode("saved")}
                  className={genMode === "saved" ? "bg-purple-600 text-white h-8 text-xs" : "text-white/60 h-8 text-xs"}
                >
                  Use Saved Key ({partnerKeys.length})
                </Button>
              </div>
              {(() => {
                const prevLabel =
                  (data?.clientLinks || []).find((l) => l.clientName && l.clientName.trim())?.clientName?.trim() ||
                  partnerKeys.find((k) => k.label && k.label.trim())?.label?.trim() ||
                  "";
                if (!prevLabel) return null;
                const computeNextLabel = (raw: string) => {
                  const m = raw.match(/^(.*?)(\d+)([^\d]*)$/);
                  if (!m) return `${raw} 2`;
                  const [, prefix, digits, suffix] = m;
                  const nextNum = String(Number(digits) + 1).padStart(digits.length, "0");
                  return `${prefix}${nextNum}${suffix}`;
                };
                const nextLabel = computeNextLabel(prevLabel);
                return (
                  <>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-purple-500/10 border border-purple-500/25 text-[11px] text-white/75">
                      <span className="text-white/45">Prev Label:</span>
                      <b className="font-mono text-purple-200">{prevLabel}</b>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setClientNameInput(nextLabel);
                        toast({ title: "Client Label Set", description: `Auto-filled next label: ${nextLabel}` });
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/35 hover:bg-emerald-500/25 active:scale-95 transition text-[11px] text-emerald-200 cursor-pointer"
                      title={`Click to auto-fill Client Label as "${nextLabel}"`}
                    >
                      <Plus className="w-3 h-3 shrink-0" />
                      <span className="text-emerald-200/80">Next:</span>
                      <b className="font-mono text-white">{nextLabel}</b>
                    </button>
                  </>
                );
              })()}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-12">
            <div className="md:col-span-5 space-y-1.5">
              <Label className="text-xs font-bold text-white/70">
                {genMode === "new" ? "Partner API Key (G3M-...)" : "Select Saved Partner Key"}
              </Label>
              {genMode === "new" ? (
                <Input
                  value={rawPartnerCdkInput}
                  onChange={(e) => setRawPartnerCdkInput(e.target.value)}
                  placeholder="G3M-XXXXXXXXXXXXXXXXXXXX"
                  className="font-mono bg-black/40 border-white/15 text-white"
                />
              ) : (
                <select
                  value={selectedPartnerKeyId}
                  onChange={(e) => setSelectedPartnerKeyId(e.target.value)}
                  className="w-full h-10 px-3 rounded-md bg-black/40 border border-white/15 text-white text-sm font-mono"
                >
                  <option value="">-- Select Partner Key --</option>
                  {partnerKeys.map((pk) => (
                    <option key={pk.id} value={pk.id}>
                      {pk.keyMask} {pk.label ? `(${pk.label})` : ""} — {pk.remainingUses}/{pk.totalUses} uses [{pk.status}]
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="md:col-span-3 space-y-1.5">
              <Label className="text-xs font-bold text-white/70">Client Label (optional)</Label>
              <Input
                value={clientNameInput}
                onChange={(e) => setClientNameInput(e.target.value)}
                placeholder="e.g. Kamal / Order #104"
                className="bg-black/40 border-white/15 text-white"
              />
            </div>

            <div className="md:col-span-2 space-y-1.5">
              <Label className="text-xs font-bold text-white/70">Link Tag (optional)</Label>
              <Input
                value={customTagInput}
                onChange={(e) => setCustomTagInput(e.target.value)}
                placeholder="partner-key"
                className="font-mono bg-black/40 border-white/15 text-white"
              />
            </div>

            <div className="md:col-span-2 space-y-1.5">
              <Label className="text-xs font-bold text-white/70">Allowed Uses</Label>
              <Input
                type="number"
                min={1}
                max={1000}
                value={maxUsesInput}
                onChange={(e) => setMaxUsesInput(e.target.value)}
                className="font-mono bg-black/40 border-white/15 text-white"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-white/50">
              Your real Partner CDK stays encrypted in PostgreSQL — clients only see the generated <code className="text-white/80">YH-...</code> link &amp; key.
            </p>
            <Button
              onClick={() => generateLinkMutation.mutate()}
              disabled={generateLinkMutation.isPending}
              className="bg-gradient-to-r from-blue-500 via-purple-600 to-pink-500 text-white font-bold px-6 shadow-xl"
            >
              {generateLinkMutation.isPending ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4 mr-2" />
              )}
              Verify &amp; Generate Client Link
            </Button>
          </div>

          {generatedResult && (
            <div className="mt-4 p-4 rounded-2xl bg-emerald-950/35 border border-emerald-500/35 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 text-emerald-300 font-bold text-sm">
                  <CheckCircle2 className="w-4 h-4" />
                  Client Activation Link Ready ({generatedResult.maxUses} use{generatedResult.maxUses > 1 ? "s" : ""})
                </div>
                <span className="text-xs font-mono text-white/50">Backed by {generatedResult.partnerMask}</span>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <Input readOnly value={generatedResult.url} className="font-mono text-xs bg-black/50 border-emerald-500/30 text-emerald-200" />
                <div className="flex gap-2 shrink-0">
                  <Button size="sm" onClick={() => copyToClipboard(generatedResult.url, "Client URL")} className="bg-emerald-600 hover:bg-emerald-500 text-white">
                    {copiedText === generatedResult.url ? <Check className="w-4 h-4 mr-1" /> : <Copy className="w-4 h-4 mr-1" />}
                    Copy Link
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => window.open(generatedResult.url, "_blank")} className="border-white/20 text-white">
                    <ExternalLink className="w-4 h-4 mr-1" /> Open
                  </Button>
                </div>
              </div>
              <div className="flex items-center gap-2 text-xs text-white/70">
                <span>Client Key:</span>
                <code className="px-2 py-0.5 rounded bg-black/40 font-mono text-purple-200">{generatedResult.accessKey}</code>
                <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-white/70 hover:text-white" onClick={() => copyToClipboard(generatedResult.accessKey, "Client Key")}>
                  <Copy className="w-3 h-3 mr-1" /> Copy Key
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Main Feature Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList className="bg-white/[0.04] border border-white/10 p-1.5 rounded-2xl grid grid-cols-2 sm:flex sm:flex-wrap h-auto gap-1.5 w-full">
          <TabsTrigger value="active_links" className="rounded-xl data-[state=active]:bg-emerald-600 data-[state=active]:text-white text-xs font-bold py-2 justify-center sm:justify-start">
            <Activity className="w-3.5 h-3.5 mr-1.5 shrink-0" /> Active Links ({activeTraceBaseLinks.length})
          </TabsTrigger>
          <TabsTrigger value="history" className="rounded-xl data-[state=active]:bg-purple-600 data-[state=active]:text-white text-xs font-bold py-2 justify-center sm:justify-start">
            <HistoryIcon className="w-3.5 h-3.5 mr-1.5 shrink-0" /> Key History ({partnerKeys.length})
          </TabsTrigger>
          <TabsTrigger value="links" className="rounded-xl data-[state=active]:bg-purple-600 data-[state=active]:text-white text-xs font-bold py-2 justify-center sm:justify-start">
            <Link2 className="w-3.5 h-3.5 mr-1.5 shrink-0" /> Client Links ({allClientLinks.length})
          </TabsTrigger>
          <TabsTrigger value="keys" className="rounded-xl data-[state=active]:bg-purple-600 data-[state=active]:text-white text-xs font-bold py-2 justify-center sm:justify-start">
            <Key className="w-3.5 h-3.5 mr-1.5 shrink-0" /> Partner Keys ({partnerKeys.length})
          </TabsTrigger>
          <TabsTrigger value="tasks" className="rounded-xl data-[state=active]:bg-purple-600 data-[state=active]:text-white text-xs font-bold py-2 justify-center sm:justify-start">
            <Activity className="w-3.5 h-3.5 mr-1.5 shrink-0" /> Tasks ({data?.tasks?.length ?? 0})
          </TabsTrigger>
          <TabsTrigger value="settings" className="rounded-xl data-[state=active]:bg-purple-600 data-[state=active]:text-white text-xs font-bold py-2 justify-center sm:justify-start">
            <Settings className="w-3.5 h-3.5 mr-1.5 shrink-0" /> Settings
          </TabsTrigger>
        </TabsList>

        {/* TAB: ACTIVE LINKS TRACE VIEW (MOBILE-FIRST, ZERO ACTION BUTTONS) */}
        <TabsContent value="active_links" className="space-y-4">
          <Card className="glass-card border-emerald-500/20 bg-gradient-to-br from-emerald-950/20 via-white/[0.02] to-black/40">
            <CardHeader className="p-4 sm:p-6 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <CardTitle className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                      Active Links Trace
                    </CardTitle>
                    <Badge className="bg-emerald-500/15 text-emerald-300 border-emerald-500/30 text-[11px] font-mono">
                      {activeProviderLabel}
                    </Badge>
                    <Badge className="bg-white/10 text-white/80 border-white/15 text-[11px] font-mono">
                      {activeTraceLinks.length} Active
                    </Badge>
                  </div>
                  <CardDescription className="text-xs text-white/55 mt-1">
                    Clean read-only view for mobile tracing — only live links from the currently saved provider URL.
                  </CardDescription>
                </div>

                <div className="relative w-full sm:w-72">
                  <Search className="w-4 h-4 absolute left-3 top-2.5 text-white/40 pointer-events-none" />
                  <Input
                    value={activeLinksSearch}
                    onChange={(e) => setActiveLinksSearch(e.target.value)}
                    placeholder="Find label, key, link URL, email..."
                    className="pl-9 pr-8 bg-black/40 border-white/15 text-white text-xs h-9"
                  />
                  {activeLinksSearch && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setActiveLinksSearch("")}
                      className="absolute right-2.5 top-2.5 text-white/40 hover:text-white"
                    >
                      <XCircle className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-3 sm:p-6 pt-0">
              {isLoading ? (
                <div className="py-10 text-center text-white/40 text-sm">Loading active links...</div>
              ) : activeTraceLinks.length === 0 ? (
                <div className="py-10 text-center text-white/40 text-sm">
                  {activeLinksSearch.trim()
                    ? `No active links match "${activeLinksSearch.trim()}".`
                    : `No active links found for ${activeProviderLabel}.`}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {activeTraceLinks.map((link) => {
                    const linkUrl = buildPublicPortalUrl(link.fullSlug);
                    const remaining = Math.max(0, link.maxUses - link.usedUses);
                    const ltSt = String(link.latestTask?.status || "").toLowerCase();
                    const isOrderLive = ltSt === "pending" || ltSt === "running" || ltSt === "queued" || ltSt === "unknown";
                    return (
                      <div
                        key={link.id}
                        className={`p-3.5 sm:p-4 rounded-2xl border space-y-2.5 min-w-0 ${
                          isOrderLive
                            ? "bg-sky-950/25 border-sky-400/35"
                            : "bg-black/45 border-emerald-500/25"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {statusBadge(link.status)}
                              <span className="font-extrabold text-sm text-white break-words">
                                {link.clientName || "Unnamed Client"}
                              </span>
                            </div>
                          </div>
                          <span className="shrink-0 text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                            {remaining}/{link.maxUses} left
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 flex-wrap">
                          {renderLinkStatusChips(link)}
                        </div>

                        {link.latestTask && (
                          <div className="p-2.5 rounded-xl bg-white/[0.04] border border-white/10 space-y-1 text-xs">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <span className="font-mono text-white/90 break-all">{link.latestTask.email}</span>
                              {formatEtaText(link.latestTask.etaMinMinutes, link.latestTask.etaMaxMinutes) && (
                                <span className="text-amber-300 font-mono text-[11px]">
                                  {formatEtaText(link.latestTask.etaMinMinutes, link.latestTask.etaMaxMinutes)}
                                </span>
                              )}
                            </div>
                            {(link.latestTask.queuePosition || link.latestTask.statusText) && (
                              <div className="flex items-center gap-2 flex-wrap text-[11px] text-white/55 font-mono">
                                {link.latestTask.queuePosition ? (
                                  <span className="text-sky-300">
                                    Queue #{link.latestTask.queuePosition}{link.latestTask.queueTotal ? `/${link.latestTask.queueTotal}` : ""}
                                  </span>
                                ) : null}
                                {link.latestTask.statusText && (
                                  <span className="break-words">{link.latestTask.statusText}</span>
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        <div className="space-y-1.5 pt-0.5">
                          <div className="p-2 rounded-xl bg-black/50 border border-white/10">
                            <div className="text-[10px] uppercase tracking-wider text-white/40 mb-0.5">Client Key</div>
                            <code className="block font-mono text-xs text-purple-200 break-all select-all">
                              {link.accessKey}
                            </code>
                          </div>
                          <div className="p-2 rounded-xl bg-black/50 border border-white/10">
                            <div className="text-[10px] uppercase tracking-wider text-white/40 mb-0.5">Active Link</div>
                            <code className="block font-mono text-[11px] text-sky-300 break-all select-all">
                              {linkUrl}
                            </code>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-white/10 text-[11px] text-white/50 font-mono">
                          <span className="truncate">
                            Partner: {link.partnerKey ? `${link.partnerKey.label ? `#${link.partnerKey.label} · ` : ""}${link.partnerKey.keyMask}` : "—"}
                          </span>
                          <span className="shrink-0">{formatTimestamp(link.createdAt)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 0: KEY & GENERATED LINK HISTORY (MOBILE-OPTIMIZED) */}
        <TabsContent value="history" className="space-y-4">
          <Card className="glass-card border-white/10 bg-white/[0.02]">
            <CardHeader className="flex flex-col gap-3 p-4 sm:p-6">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <CardTitle className="text-base font-bold text-white flex items-center gap-2">
                    <HistoryIcon className="w-4 h-4 text-purple-300 shrink-0" />
                    Entered Keys &amp; Generated Client Links History
                  </CardTitle>
                  <CardDescription className="text-xs text-white/50 mt-0.5">
                    View each entered Partner Key (<code className="text-purple-300">G3M-...</code>) alongside its minted Client Keys &amp; Links (<code className="text-sky-300">YH-...</code>), formatted cleanly for mobile &amp; desktop.
                  </CardDescription>
                </div>
                <div className="relative w-full sm:w-64">
                  <Search className="w-4 h-4 absolute left-3 top-2.5 text-white/40 pointer-events-none" />
                  <Input
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="Search key, link URL, label, email..."
                    className="pl-9 pr-8 bg-black/30 border-white/10 text-white text-xs"
                  />
                  {historySearch && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setHistorySearch("")}
                      className="absolute right-2.5 top-2.5 text-white/40 hover:text-white"
                    >
                      <XCircle className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {([
                  { id: "all", label: "All" },
                  { id: "active", label: "Available" },
                  { id: "in_progress", label: "In Queue / Processing" },
                  { id: "frozen", label: "Frozen / Expired" },
                  { id: "exhausted", label: "Used Up" },
                ] as const).map((chip) => (
                  <Button
                    key={chip.id}
                    type="button"
                    size="sm"
                    variant={historyFilter === chip.id ? "default" : "outline"}
                    onClick={() => setHistoryFilter(chip.id)}
                    className={
                      historyFilter === chip.id
                        ? "h-7 px-2.5 text-[11px] bg-purple-600 text-white"
                        : "h-7 px-2.5 text-[11px] border-white/15 bg-black/25 text-white/70 hover:text-white"
                    }
                  >
                    {chip.label}
                  </Button>
                ))}
              </div>
            </CardHeader>
            <CardContent className="p-3 sm:p-6 pt-0 space-y-4">
              {isLoading ? (
                <div className="py-10 text-center text-white/40 text-sm">Loading history...</div>
              ) : (() => {
                const allLinks = data?.clientLinks || [];
                const matchesLinkFilter = (l: ClientLink) => {
                  const ltSt = String(l.latestTask?.status || "").toLowerCase();
                  const isActiveTask = ltSt === "pending" || ltSt === "running" || ltSt === "queued";
                  if (historyFilter === "active") return l.status === "active" && !l.isFrozen && l.usedUses < l.maxUses;
                  if (historyFilter === "in_progress") return isActiveTask;
                  if (historyFilter === "frozen") return Boolean(l.isFrozen);
                  if (historyFilter === "exhausted") return l.status === "exhausted" || l.usedUses >= l.maxUses;
                  return true;
                };
                const hasQuery = historySearch.trim().length > 0;
                const filteredGroups = partnerKeys
                  .map((pk) => {
                    const childLinks = allLinks.filter((l) => l.partnerKeyId === pk.id);
                    const pkTaskSt = String(pk.latestTask?.status || "").toLowerCase();
                    const pkTaskActive = pkTaskSt === "pending" || pkTaskSt === "running" || pkTaskSt === "queued";
                    const matchesPkSearch = matchesPartnerKeyQuery(pk, historySearch);
                    const matchesPkFilter =
                      historyFilter === "all" ||
                      (historyFilter === "active" && pk.status === "active" && pk.remainingUses > 0) ||
                      (historyFilter === "in_progress" && pkTaskActive) ||
                      (historyFilter === "exhausted" && (pk.status === "exhausted" || pk.remainingUses <= 0));
                    const matchingLinks = childLinks.filter(
                      (l) => matchesLinkFilter(l) && matchesClientLinkQuery(l, historySearch),
                    );
                    if (matchingLinks.length > 0) return { pk, childLinks: matchingLinks };
                    if (historyFilter === "all" && matchesPkSearch) {
                      return { pk, childLinks: hasQuery ? childLinks : childLinks };
                    }
                    if (matchesPkSearch && matchesPkFilter) {
                      return { pk, childLinks: childLinks.filter(matchesLinkFilter) };
                    }
                    return null;
                  })
                  .filter(Boolean) as Array<{ pk: PartnerKey; childLinks: ClientLink[] }>;

                if (filteredGroups.length === 0) {
                  return (
                    <div className="py-10 text-center text-white/40 text-sm">
                      No partner keys or generated links found matching your filter.
                    </div>
                  );
                }

                return (
                  <div className="space-y-4">
                    {filteredGroups.map(({ pk, childLinks }) => {
                      const revealed = revealedKeys[pk.id];
                      return (
                        <div
                          key={pk.id}
                          className="rounded-2xl border border-white/10 bg-gradient-to-br from-white/[0.04] to-black/40 p-3.5 sm:p-4 space-y-3"
                        >
                          {/* Entered Partner Key Block */}
                          <div className="space-y-2.5">
                            <div className="flex items-start justify-between gap-2 flex-wrap">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {statusBadge(pk.status)}
                                {renderLiveTaskBadge(pk.latestTask)}
                                {!pk.lastCheckedAt && (
                                  <Badge className="bg-sky-500/15 text-sky-300 border-sky-500/25 text-[10px]">
                                    Pending Sync
                                  </Badge>
                                )}
                                <span className="text-xs font-bold text-white">
                                  {pk.label || "Entered Partner Key"}
                                </span>
                              </div>
                              <span className="text-[11px] font-mono text-white/45">
                                {formatTimestamp(pk.createdAt)}
                              </span>
                            </div>

                            {/* Entered G3M Key Display + Reveal/Copy */}
                            <div className="p-2.5 rounded-xl bg-black/50 border border-purple-500/25 space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-purple-300/80">
                                  Entered Partner Key
                                </span>
                                <span className="text-[11px] font-mono text-white/50">
                                  Remaining <b className="text-emerald-400">{pk.remainingUses}</b>/{pk.totalUses}
                                </span>
                              </div>
                              <code className="block font-mono text-xs sm:text-sm text-white font-semibold break-all select-all">
                                {revealed || pk.keyMask}
                              </code>
                              <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 pt-0.5">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-8 text-xs border-white/15 bg-white/[0.03] text-white"
                                  onClick={() => handleToggleReveal(pk.id)}
                                >
                                  {revealed ? <EyeOff className="w-3.5 h-3.5 mr-1.5" /> : <Eye className="w-3.5 h-3.5 mr-1.5" />}
                                  {revealed ? "Hide Key" : "Show Key"}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-8 text-xs border-purple-500/35 bg-purple-500/10 text-purple-200 hover:bg-purple-500/20"
                                  onClick={() => handleCopyPartnerKey(pk.id)}
                                >
                                  <Copy className="w-3.5 h-3.5 mr-1.5" />
                                  Copy Key
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-8 text-xs border-white/15 text-white col-span-2 sm:col-span-1"
                                  onClick={() => {
                                    setGenMode("saved");
                                    setSelectedPartnerKeyId(String(pk.id));
                                    window.scrollTo({ top: 0, behavior: "smooth" });
                                  }}
                                >
                                  <Plus className="w-3.5 h-3.5 mr-1" /> New Client Link
                                </Button>
                              </div>
                            </div>
                          </div>

                          {/* Generated Client Keys & Links Under This Partner Key */}
                          <div className="space-y-2 pl-2 sm:pl-3 border-l-2 border-purple-500/30">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-sky-300/80">
                              Generated Client Keys ({childLinks.length})
                            </p>
                            {childLinks.length === 0 ? (
                              <p className="text-xs text-white/40 italic py-1">
                                No generated client links yet for this partner key.
                              </p>
                            ) : (
                              <div className="space-y-2.5">
                                {childLinks.map((link) => {
                                  const linkUrl = buildPublicPortalUrl(link.fullSlug);
                                  return (
                                    <div
                                      key={link.id}
                                      className="p-3 rounded-xl bg-black/45 border border-white/10 space-y-2"
                                    >
                                      <div className="flex items-center justify-between gap-2 flex-wrap">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                          {statusBadge(link.status)}
                                          <span className="text-xs font-bold text-white">
                                            {link.clientName || "Client Link"}
                                          </span>
                                          <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-white/5 text-white/80 border border-white/10">
                                            Uses {link.usedUses}/{link.maxUses}
                                          </span>
                                          {renderLinkStatusChips(link)}
                                        </div>
                                        <span className="text-[11px] font-mono text-white/45">
                                          {formatTimestamp(link.createdAt)}
                                        </span>
                                      </div>
                                      {link.latestTask && (
                                        <div className="text-[11px] text-white/65 flex flex-wrap items-center gap-x-3 gap-y-1 bg-white/[0.03] px-2.5 py-1.5 rounded-lg border border-white/10">
                                          <span className="font-mono text-white/80">{link.latestTask.email}</span>
                                          {link.latestTask.queuePosition ? (
                                            <span className="text-sky-300 font-mono">
                                              Queue #{link.latestTask.queuePosition}{link.latestTask.queueTotal ? `/${link.latestTask.queueTotal}` : ""}
                                            </span>
                                          ) : null}
                                          {formatEtaText(link.latestTask.etaMinMinutes, link.latestTask.etaMaxMinutes) && (
                                            <span className="text-amber-300 font-mono">
                                              {formatEtaText(link.latestTask.etaMinMinutes, link.latestTask.etaMaxMinutes)}
                                            </span>
                                          )}
                                          {link.latestTask.statusText && (
                                            <span className="text-white/45 truncate max-w-[260px]">{link.latestTask.statusText}</span>
                                          )}
                                        </div>
                                      )}

                                      <div className="space-y-1">
                                        <div className="text-[10px] uppercase tracking-wider text-white/40">Generated Key</div>
                                        <code className="block font-mono text-xs text-purple-200 break-all select-all">
                                          {link.accessKey}
                                        </code>
                                      </div>

                                      <div className="space-y-1">
                                        <div className="text-[10px] uppercase tracking-wider text-white/40">Client Portal Link</div>
                                        <code className="block font-mono text-[11px] text-sky-300 break-all select-all">
                                          {linkUrl}
                                        </code>
                                      </div>

                                      <div className="flex flex-wrap gap-1.5 pt-1">
                                        {renderClientLinkActions(link, true)}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 1: GENERATED CLIENT LINKS */}
        <TabsContent value="links" className="space-y-4">
          <Card className="glass-card border-white/10 bg-white/[0.02]">
            <CardHeader className="flex flex-col gap-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <CardTitle className="text-base font-bold text-white">Generated Client Links</CardTitle>
                  <CardDescription className="text-xs text-white/50">
                    Every client URL opens <code className="text-purple-300">/service-activation-gemini-com-YH-...</code> and auto-verifies their assigned quota.
                  </CardDescription>
                </div>
                <div className="relative w-full sm:w-64">
                  <Search className="w-4 h-4 absolute left-3 top-2.5 text-white/40 pointer-events-none" />
                  <Input
                    value={linksSearch}
                    onChange={(e) => setLinksSearch(e.target.value)}
                    placeholder="Search client, YH key, link URL..."
                    className="pl-9 pr-8 bg-black/30 border-white/10 text-white text-xs"
                  />
                  {linksSearch && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setLinksSearch("")}
                      className="absolute right-2.5 top-2.5 text-white/40 hover:text-white"
                    >
                      <XCircle className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {([
                  { id: "all", label: "All" },
                  { id: "active", label: "Available" },
                  { id: "in_progress", label: "In Queue / Processing" },
                  { id: "frozen", label: "Frozen / Expired" },
                  { id: "paused", label: "Paused" },
                  { id: "exhausted", label: "Used Up" },
                  { id: "revoked", label: "Cancelled" },
                ] as const).map((chip) => (
                  <Button
                    key={chip.id}
                    type="button"
                    size="sm"
                    variant={linksFilter === chip.id ? "default" : "outline"}
                    onClick={() => setLinksFilter(chip.id)}
                    className={
                      linksFilter === chip.id
                        ? "h-7 px-2.5 text-[11px] bg-purple-600 text-white"
                        : "h-7 px-2.5 text-[11px] border-white/15 bg-black/25 text-white/70 hover:text-white"
                    }
                  >
                    {chip.label}
                  </Button>
                ))}
              </div>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <div className="py-10 text-center text-white/40 text-sm">Loading client links...</div>
              ) : clientLinks.length === 0 ? (
                <div className="py-10 text-center text-white/40 text-sm">
                  No client links generated yet. Use the generator above to create your first link!
                </div>
              ) : (
                <div className="space-y-3">
                  {clientLinks.map((link) => {
                    const url = buildPublicPortalUrl(link.fullSlug);
                    return (
                      <div
                        key={link.id}
                        className="p-4 rounded-2xl bg-black/30 border border-white/10 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                      >
                        <div className="space-y-1.5 min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            {statusBadge(link.status)}
                            <span className="font-bold text-white text-sm">
                              {link.clientName || "Unnamed Client"}
                            </span>
                            <span className="text-xs font-mono text-white/50">
                              Uses: <b className="text-white">{link.usedUses}/{link.maxUses}</b>
                            </span>
                            {renderLinkStatusChips(link)}
                            {link.partnerKey && (
                              <span className="text-xs font-mono text-purple-300/80">
                                Partner: {link.partnerKey.keyMask} ({link.partnerKey.remainingUses} left)
                              </span>
                            )}
                          </div>
                          {link.latestTask && (
                            <div className="text-xs text-white/60 font-mono flex flex-wrap gap-3">
                              <span>Order: {link.latestTask.email}</span>
                              {link.latestTask.queuePosition ? <span className="text-sky-300">Queue #{link.latestTask.queuePosition}{link.latestTask.queueTotal ? `/${link.latestTask.queueTotal}` : ""}</span> : null}
                              {formatEtaText(link.latestTask.etaMinMinutes, link.latestTask.etaMaxMinutes) && (
                                <span className="text-amber-300">{formatEtaText(link.latestTask.etaMinMinutes, link.latestTask.etaMaxMinutes)}</span>
                              )}
                            </div>
                          )}
                          <div className="space-y-1">
                            <div className="text-[11px] font-mono text-purple-200/90 break-all">
                              Key: <span className="select-all">{link.accessKey}</span>
                            </div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <code className="text-xs font-mono text-sky-300 break-all select-all">{url}</code>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {renderClientLinkActions(link, false)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 2: PARTNER KEYS VAULT + CHECKING LIST + REPLACE / MERGE / SPLIT */}
        <TabsContent value="keys" className="space-y-4">
          {/* Batch Key Checker & Filterable Checking List */}
          <Card className="glass-card border-purple-500/25 bg-gradient-to-br from-purple-950/20 via-black/30 to-blue-950/20">
            <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3">
              <div>
                <CardTitle className="text-base font-bold text-white flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  Key Checking List &amp; Live ETA Inspector
                </CardTitle>
                <CardDescription className="text-xs text-white/50">
                  Paste up to 200 <code className="text-purple-300">G3M-...</code> or <code className="text-sky-300">YH-...</code> keys (or click <b>Batch Check All</b> below) to inspect balances, active tasks, queue positions, and estimated completion times, and filter by category.
                </CardDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="border-white/15 text-white text-xs"
                  onClick={() => syncAllKeysMutation.mutate()}
                  disabled={syncAllKeysMutation.isPending}
                >
                  <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${syncAllKeysMutation.isPending ? "animate-spin" : ""}`} />
                  Check All Saved Keys
                </Button>
                <Button
                  size="sm"
                  className="bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold"
                  onClick={() => batchCheckKeysMutation.mutate()}
                  disabled={batchCheckKeysMutation.isPending || !batchCheckInput.trim()}
                >
                  {batchCheckKeysMutation.isPending ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : <Search className="w-3.5 h-3.5 mr-1.5" />}
                  Check Pasted Keys
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <Textarea
                rows={3}
                value={batchCheckInput}
                onChange={(e) => setBatchCheckInput(e.target.value)}
                placeholder={"Paste 1–200 G3M-... or YH-... keys here (one per line or space/comma separated)..."}
                className="font-mono text-xs bg-black/40 border-white/10 text-white"
              />

              {batchCheckData && (
                <div className="space-y-3 pt-2 border-t border-white/10">
                  {(() => {
                    const results = batchCheckData.results || [];
                    const counts = {
                      all: results.length,
                      available: results.filter((r) => r.category === "available").length,
                      refunded: results.filter((r) => r.category === "refunded").length,
                      active: results.filter((r) => r.category === "active").length,
                      used: results.filter((r) => r.category === "used").length,
                      disabled: results.filter((r) => r.category === "disabled").length,
                      invalid: results.filter((r) => r.category === "invalid").length,
                    };
                    const { q, extractedKey } = parseSearchTokens(batchCheckSearch);
                    const filteredResults = results.filter((r) => {
                      if (batchCheckFilter !== "all" && r.category !== batchCheckFilter) return false;
                      if (!q) return true;
                      return (
                        (r.key || "").toLowerCase().includes(q) ||
                        (r.key || "").toLowerCase().includes(extractedKey) ||
                        (r.keyMask || r.key_mask || "").toLowerCase().includes(q) ||
                        (r.keyMask || r.key_mask || "").toLowerCase().includes(extractedKey) ||
                        (r.label || "").toLowerCase().includes(q) ||
                        (r.latest_task?.email || "").toLowerCase().includes(q) ||
                        (r.category || "").toLowerCase().includes(q)
                      );
                    });

                    const copyableKeys = filteredResults
                      .map((r) => r.key || r.keyMask || r.key_mask || "")
                      .filter((k) => k && !k.includes("…"));

                    const categoryBadge = (cat: string) => {
                      switch (cat) {
                        case "available":
                          return <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-500/35 text-[10px]">Available</Badge>;
                        case "refunded":
                          return <Badge className="bg-teal-500/20 text-teal-300 border-teal-500/35 text-[10px]">Refunded</Badge>;
                        case "active":
                          return <Badge className="bg-sky-500/20 text-sky-300 border-sky-500/35 text-[10px]">Active Task</Badge>;
                        case "used":
                          return <Badge className="bg-amber-500/20 text-amber-300 border-amber-500/35 text-[10px]">Used Up</Badge>;
                        case "disabled":
                          return <Badge className="bg-rose-500/20 text-rose-300 border-rose-500/35 text-[10px]">Disabled</Badge>;
                        default:
                          return <Badge className="bg-rose-500/20 text-rose-300 border-rose-500/35 text-[10px]">Invalid</Badge>;
                      }
                    };

                    return (
                      <>
                        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {([
                              { id: "all", label: "All", count: counts.all },
                              { id: "available", label: "Available", count: counts.available },
                              { id: "refunded", label: "Refunded", count: counts.refunded },
                              { id: "active", label: "Active", count: counts.active },
                              { id: "used", label: "Used", count: counts.used },
                              { id: "disabled", label: "Disabled", count: counts.disabled },
                              { id: "invalid", label: "Invalid", count: counts.invalid },
                            ] as const).map((f) => (
                              <Button
                                key={f.id}
                                type="button"
                                size="sm"
                                variant={batchCheckFilter === f.id ? "default" : "outline"}
                                onClick={() => setBatchCheckFilter(f.id)}
                                className={
                                  batchCheckFilter === f.id
                                    ? "h-7 px-2.5 text-[11px] bg-purple-600 text-white"
                                    : "h-7 px-2.5 text-[11px] border-white/15 bg-black/25 text-white/75 hover:text-white"
                                }
                              >
                                {f.label}
                                <span className="ml-1.5 px-1.5 py-0.2 rounded-full bg-black/30 font-mono text-[10px]">{f.count}</span>
                              </Button>
                            ))}
                          </div>
                          <div className="flex items-center gap-2">
                            <div className="relative flex-1 sm:w-52">
                              <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-white/40 pointer-events-none" />
                              <Input
                                value={batchCheckSearch}
                                onChange={(e) => setBatchCheckSearch(e.target.value)}
                                placeholder="Filter checking list..."
                                className="h-8 pl-8 pr-7 bg-black/30 border-white/10 text-white text-xs"
                              />
                              {batchCheckSearch && (
                                <button
                                  type="button"
                                  aria-label="Clear search"
                                  onClick={() => setBatchCheckSearch("")}
                                  className="absolute right-2 top-2 text-white/40 hover:text-white"
                                >
                                  <XCircle className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                            {copyableKeys.length > 0 && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-8 text-xs border-emerald-500/35 text-emerald-300"
                                onClick={() => copyToClipboard(copyableKeys.join("\n"), `${copyableKeys.length} Filtered Key(s)`)}
                              >
                                <Copy className="w-3.5 h-3.5 mr-1" /> Copy ({copyableKeys.length})
                              </Button>
                            )}
                          </div>
                        </div>

                        {filteredResults.length === 0 ? (
                          <div className="py-6 text-center text-white/40 text-xs">No keys match the selected filter.</div>
                        ) : (
                          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                            {filteredResults.map((item, idx) => {
                              const displayKey = item.key || item.keyMask || item.key_mask || "Unknown";
                              const etaBadge = formatEtaText(item.latest_task?.eta_min_minutes, item.latest_task?.eta_max_minutes);
                              return (
                                <div
                                  key={`${displayKey}-${item.line}-${idx}`}
                                  className="p-2.5 rounded-xl bg-black/35 border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                                >
                                  <div className="space-y-1 min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="text-[11px] font-mono text-white/40">#{item.line}</span>
                                      {categoryBadge(item.category)}
                                      <code className="font-mono text-xs text-white font-semibold break-all">{displayKey}</code>
                                      {item.label && <span className="text-xs text-white/55">· {item.label}</span>}
                                    </div>
                                    <div className="flex items-center gap-3 text-[11px] font-mono text-white/60 flex-wrap">
                                      {item.ok ? (
                                        <span>
                                          Remaining: <b className="text-emerald-400">{item.remaining ?? 0}</b> / {item.total ?? 0}
                                          {typeof item.used === "number" ? ` (Used: ${item.used})` : ""}
                                        </span>
                                      ) : (
                                        <span className="text-rose-300">{item.message || item.error_code || "Invalid key"}</span>
                                      )}
                                      {item.latest_task && (
                                        <span className="text-sky-300 flex items-center gap-2 flex-wrap">
                                          {item.latest_task.email ? <span>{item.latest_task.email}</span> : null}
                                          <span>[{item.latest_task.status}]</span>
                                          {item.latest_task.queue_position ? (
                                            <span>
                                              Queue #{item.latest_task.queue_position}
                                              {item.latest_task.queue_total ? `/${item.latest_task.queue_total}` : ""}
                                            </span>
                                          ) : null}
                                          {etaBadge && (
                                            <Badge className="bg-amber-500/15 text-amber-200 border-amber-500/30 text-[10px]">
                                              {etaBadge}
                                            </Badge>
                                          )}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  {item.key && (
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="h-7 px-2 text-xs text-white/70 hover:text-white shrink-0"
                                      onClick={() => copyToClipboard(item.key!, "Checked Key")}
                                    >
                                      <Copy className="w-3.5 h-3.5 mr-1" /> Copy
                                    </Button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="glass-card border-white/10 bg-white/[0.02] lg:col-span-1">
              <CardHeader>
                <CardTitle className="text-base font-bold text-white">Add Partner API Keys</CardTitle>
                <CardDescription className="text-xs text-white/50">
                  Paste one or multiple <code className="text-purple-300">G3M-...</code> CDKs (one per line). Balances are verified automatically.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <Input
                  value={addKeyLabel}
                  onChange={(e) => setAddKeyLabel(e.target.value)}
                  placeholder="Optional batch label (e.g. Reseller Stock #1)"
                  className="bg-black/30 border-white/10 text-white text-xs"
                />
                <Textarea
                  rows={5}
                  value={addKeysText}
                  onChange={(e) => setAddKeysText(e.target.value)}
                  placeholder={"G3M-XXXX-XXXX-XXXX\nG3M-YYYY-YYYY-YYYY"}
                  className="font-mono text-xs bg-black/30 border-white/10 text-white"
                />
                <Button
                  className="w-full bg-purple-600 hover:bg-purple-500 text-white font-bold"
                  onClick={() => addPartnerKeysMutation.mutate()}
                  disabled={addPartnerKeysMutation.isPending || !addKeysText.trim()}
                >
                  {addPartnerKeysMutation.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Plus className="w-4 h-4 mr-2" />}
                  Verify &amp; Save Partner Key(s)
                </Button>
              </CardContent>
            </Card>

            <Card className="glass-card border-white/10 bg-white/[0.02] lg:col-span-2">
              <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <CardTitle className="text-base font-bold text-white">Saved Partner Keys &amp; CDK Management</CardTitle>
                  <CardDescription className="text-xs text-white/50">
                    Check balances in bulk (<code className="text-white/70">/batch/check</code>), replace, split, or select 2–100 keys to merge.
                  </CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-white/15 text-white text-xs"
                    onClick={() => syncAllKeysMutation.mutate()}
                    disabled={syncAllKeysMutation.isPending}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${syncAllKeysMutation.isPending ? "animate-spin" : ""}`} />
                    Batch Check All
                  </Button>
                  {selectedMergeIds.length >= 2 && (
                    <Button
                      size="sm"
                      className="bg-gradient-to-r from-indigo-600 to-purple-600 text-white text-xs"
                      onClick={() => mergeKeysMutation.mutate()}
                      disabled={mergeKeysMutation.isPending}
                    >
                      <GitMerge className="w-3.5 h-3.5 mr-1.5" />
                      Merge {selectedMergeIds.length} Keys
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {([
                      { id: "all", label: "All" },
                      { id: "active", label: "Available" },
                      { id: "in_progress", label: "In Queue / Running" },
                      { id: "exhausted", label: "Used Up" },
                      { id: "disabled", label: "Disabled / Invalid" },
                      { id: "transformed", label: "Merged / Split" },
                    ] as const).map((chip) => (
                      <Button
                        key={chip.id}
                        type="button"
                        size="sm"
                        variant={partnerKeysFilter === chip.id ? "default" : "outline"}
                        onClick={() => setPartnerKeysFilter(chip.id)}
                        className={
                          partnerKeysFilter === chip.id
                            ? "h-7 px-2.5 text-[11px] bg-purple-600 text-white"
                            : "h-7 px-2.5 text-[11px] border-white/15 bg-black/25 text-white/70 hover:text-white"
                        }
                      >
                        {chip.label}
                      </Button>
                    ))}
                  </div>
                  <div className="relative w-full sm:w-56">
                    <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-white/40 pointer-events-none" />
                    <Input
                      value={partnerKeysSearch}
                      onChange={(e) => setPartnerKeysSearch(e.target.value)}
                      placeholder="Find G3M / YH key, label..."
                      className="h-8 pl-8 pr-7 bg-black/30 border-white/10 text-white text-xs"
                    />
                    {partnerKeysSearch && (
                      <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => setPartnerKeysSearch("")}
                        className="absolute right-2 top-2 text-white/40 hover:text-white"
                      >
                        <XCircle className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {selectedMergeIds.length >= 2 && (
                  <div className="p-3 rounded-xl bg-purple-950/35 border border-purple-500/30 flex flex-col sm:flex-row items-center gap-2">
                    <Input
                      value={mergeLabel}
                      onChange={(e) => setMergeLabel(e.target.value)}
                      placeholder="Label for merged CDK (optional)"
                      className="bg-black/40 border-white/15 text-white text-xs"
                    />
                    <span className="text-xs text-purple-200 whitespace-nowrap">
                      Irreversible: input keys will be consolidated into 1 new CDK.
                    </span>
                  </div>
                )}

                {filteredPartnerKeys.length === 0 ? (
                  <div className="py-10 text-center text-white/40 text-sm">
                    {partnerKeys.length === 0
                      ? "No partner CDKs saved yet. Add one on the left or via the link generator above."
                      : "No partner keys match the current filter."}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {filteredPartnerKeys.map((pk) => {
                      const canSelectMerge = pk.status === "active" || pk.status === "exhausted";
                      const isChecked = selectedMergeIds.includes(pk.id);
                      const revealed = revealedKeys[pk.id];
                      return (
                        <div
                          key={pk.id}
                          className="p-3.5 rounded-2xl bg-black/30 border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div className="flex items-start gap-3 min-w-0">
                            {canSelectMerge && (
                              <Checkbox
                                checked={isChecked}
                                onCheckedChange={(checked) => {
                                  setSelectedMergeIds((prev) =>
                                    checked ? [...prev, pk.id] : prev.filter((x) => x !== pk.id),
                                  );
                                }}
                                className="mt-1 border-white/30"
                              />
                            )}
                            <div className="space-y-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                {statusBadge(pk.status)}
                                {renderLiveTaskBadge(pk.latestTask)}
                                <code className="font-mono text-xs text-white font-bold break-all">
                                  {revealed || pk.keyMask}
                                </code>
                                {pk.label && <span className="text-xs text-white/60">· {pk.label}</span>}
                              </div>
                              <div className="flex items-center gap-3 text-xs font-mono text-white/50 flex-wrap">
                                <span>
                                  Remaining: <b className="text-emerald-400">{pk.remainingUses}</b> / {pk.totalUses}
                                </span>
                                <span>Used: {pk.usedUses}</span>
                                <span>Client links: {pk.linkCount}</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-8 px-2 text-white/70 hover:text-white"
                              onClick={() => handleToggleReveal(pk.id)}
                              title="Reveal / Hide CDK"
                            >
                              {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </Button>
                            {revealed && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-8 px-2 text-white/70 hover:text-white"
                                onClick={() => copyToClipboard(revealed, "Partner CDK")}
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-8 text-xs border-white/15 text-white"
                              onClick={() => syncSingleKeyMutation.mutate(pk.id)}
                            >
                              <RefreshCw className="w-3.5 h-3.5 mr-1" /> Check
                            </Button>
                            {pk.status === "active" && pk.remainingUses >= 2 && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-8 text-xs border-sky-500/30 text-sky-300"
                                onClick={() => {
                                  setSplitTarget(pk);
                                  setSplitMode("equal");
                                  setSplitQty("2");
                                  setSplitParts("");
                                }}
                              >
                                <Split className="w-3.5 h-3.5 mr-1" /> Split
                              </Button>
                            )}
                            {(pk.status === "active" || pk.status === "exhausted") && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-8 text-xs border-amber-500/30 text-amber-300"
                                onClick={() => replaceKeyMutation.mutate(pk.id)}
                              >
                                <RotateCw className="w-3.5 h-3.5 mr-1" /> Replace
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-8 px-2 text-rose-400 hover:text-rose-300 hover:bg-rose-500/10"
                              onClick={() => deletePartnerKeyMutation.mutate(pk.id)}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* TAB 3: TASKS & DIRECT ACTIVATION CONSOLE */}
        <TabsContent value="tasks" className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="glass-card border-white/10 bg-white/[0.02] lg:col-span-1">
              <CardHeader>
                <CardTitle className="text-base font-bold text-white">Direct Task Submission</CardTitle>
                <CardDescription className="text-xs text-white/50">
                  Submit a Google account activation directly using <code className="text-white/70">POST /tasks</code>. Passwords &amp; 2FA secrets are never stored.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1">
                  <Label className="text-xs text-white/70">Partner Key (or enter manual key below)</Label>
                  <select
                    value={taskKeyId}
                    onChange={(e) => setTaskKeyId(e.target.value)}
                    className="w-full h-9 px-3 rounded-md bg-black/40 border border-white/15 text-white text-xs font-mono"
                  >
                    <option value="">-- Select Saved Partner Key --</option>
                    {partnerKeys
                      .filter((k) => k.status === "active" && k.remainingUses > 0)
                      .map((pk) => (
                        <option key={pk.id} value={pk.id}>
                          {pk.keyMask} ({pk.remainingUses} left)
                        </option>
                      ))}
                  </select>
                </div>
                <Input
                  value={taskManualKey}
                  onChange={(e) => setTaskManualKey(e.target.value)}
                  placeholder="Or paste G3M-... / YH-... key"
                  className="font-mono text-xs bg-black/30 border-white/10 text-white"
                />
                <Input
                  type="email"
                  value={taskEmail}
                  onChange={(e) => setTaskEmail(e.target.value)}
                  placeholder="account@gmail.com"
                  className="text-xs bg-black/30 border-white/10 text-white"
                />
                <Input
                  type="password"
                  value={taskPassword}
                  onChange={(e) => setTaskPassword(e.target.value)}
                  placeholder="Google password"
                  className="text-xs bg-black/30 border-white/10 text-white"
                />
                <div className="space-y-1">
                  <Label className="text-xs text-white/70">Backup Codes (Two 8-digit Google backup codes)</Label>
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      value={taskCode1}
                      onChange={(e) => setTaskCode1(e.target.value)}
                      placeholder="12345678"
                      className="font-mono text-xs bg-black/30 border-white/10 text-white"
                    />
                    <Input
                      value={taskCode2}
                      onChange={(e) => setTaskCode2(e.target.value)}
                      placeholder="87654321"
                      className="font-mono text-xs bg-black/30 border-white/10 text-white"
                    />
                  </div>
                </div>
                <Button
                  className="w-full bg-gradient-to-r from-blue-600 to-purple-600 text-white font-bold"
                  onClick={() => submitAdminTaskMutation.mutate()}
                  disabled={submitAdminTaskMutation.isPending}
                >
                  {submitAdminTaskMutation.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}
                  Submit Activation
                </Button>
              </CardContent>
            </Card>

            <Card className="glass-card border-white/10 bg-white/[0.02] lg:col-span-2">
              <CardHeader className="flex flex-col gap-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <CardTitle className="text-base font-bold text-white">Live &amp; Recent Tasks</CardTitle>
                    <CardDescription className="text-xs text-white/50">
                      Tracks all tasks submitted via client links or admin console.
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-2 w-full sm:w-auto">
                    <div className="relative flex-1 sm:w-56">
                      <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-white/40 pointer-events-none" />
                      <Input
                        value={tasksSearch}
                        onChange={(e) => setTasksSearch(e.target.value)}
                        placeholder="Search email, key, ID, status..."
                        className="h-8 pl-8 pr-7 bg-black/30 border-white/10 text-white text-xs"
                      />
                      {tasksSearch && (
                        <button
                          type="button"
                          aria-label="Clear search"
                          onClick={() => setTasksSearch("")}
                          className="absolute right-2 top-2 text-white/40 hover:text-white"
                        >
                          <XCircle className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-white/15 text-white text-xs shrink-0"
                      onClick={() => syncTasksMutation.mutate()}
                      disabled={syncTasksMutation.isPending}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 mr-1 ${syncTasksMutation.isPending ? "animate-spin" : ""}`} /> Sync
                    </Button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {([
                    { id: "all", label: "All" },
                    { id: "active", label: "In Queue / Running" },
                    { id: "success", label: "Activated" },
                    { id: "failed", label: "Failed" },
                    { id: "cancelled", label: "Cancelled" },
                  ] as const).map((chip) => (
                    <Button
                      key={chip.id}
                      type="button"
                      size="sm"
                      variant={tasksFilter === chip.id ? "default" : "outline"}
                      onClick={() => setTasksFilter(chip.id)}
                      className={
                        tasksFilter === chip.id
                          ? "h-7 px-2.5 text-[11px] bg-purple-600 text-white"
                          : "h-7 px-2.5 text-[11px] border-white/15 bg-black/25 text-white/70 hover:text-white"
                      }
                    >
                      {chip.label}
                    </Button>
                  ))}
                </div>
              </CardHeader>
              <CardContent>
                {tasks.length === 0 ? (
                  <div className="py-10 text-center text-white/40 text-sm">No Gemini activation tasks recorded yet.</div>
                ) : (
                  <div className="space-y-2.5 max-h-[540px] overflow-y-auto pr-1">
                    {tasks.map((t) => {
                      const etaBadge = ["pending", "running", "queued"].includes(String(t.status || "").toLowerCase())
                        ? formatEtaText(t.etaMinMinutes, t.etaMaxMinutes)
                        : null;
                      return (
                      <div key={t.id} className="p-3.5 rounded-2xl bg-black/30 border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            {statusBadge(t.status)}
                            <span className="font-bold text-white text-sm truncate">{t.email}</span>
                            <span className="text-[11px] font-mono text-white/40">#{t.publicId}</span>
                            {t.upstreamTaskId && (
                              <span className="text-[11px] font-mono text-purple-300/70">Upstream #{t.upstreamTaskId}</span>
                            )}
                            {etaBadge && (
                              <Badge className="bg-amber-500/15 text-amber-200 border-amber-500/30 text-[10px] font-mono">
                                {etaBadge}
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-3 text-xs text-white/50 flex-wrap">
                            <span className="font-mono">{t.keyMask}</span>
                            <span>Method: {t.verificationMethod}</span>
                            {t.queuePosition ? (
                              <span>Queue pos: #{t.queuePosition}{t.queueTotal ? `/${t.queueTotal}` : ""}</span>
                            ) : null}
                            {t.refunded && <Badge className="bg-emerald-500/15 text-emerald-300 border-emerald-500/20 text-[10px]">Refunded</Badge>}
                          </div>
                          {(t.errorCode || t.message) && (
                            <p className="text-xs text-rose-300/90 font-mono">
                              {t.errorCode ? `[${t.errorCode}] ` : ""}{t.message}
                            </p>
                          )}
                        </div>
                        {["pending", "queued"].includes(t.status) && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-8 text-xs border-rose-500/30 text-rose-300 shrink-0"
                            onClick={() => cancelTaskMutation.mutate(t.publicId)}
                            disabled={cancelTaskMutation.isPending}
                          >
                            <XCircle className="w-3.5 h-3.5 mr-1" /> Cancel &amp; Refund
                          </Button>
                        )}
                      </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* TAB 4: OPERATIONS LOG & SETTINGS */}
        <TabsContent value="settings" className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="glass-card border-white/10 bg-white/[0.02]">
              <CardHeader>
                <CardTitle className="text-base font-bold text-white">Portal &amp; API Integration Settings</CardTitle>
                <CardDescription className="text-xs text-white/50">
                  Configure the partner API upstream URL, public store domain for generated links, and portal maintenance controls.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <Label className="text-xs text-white/70">Partner API Base URL</Label>
                    <a
                      href="https://bullshit.services/g3m/api-docs"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-sky-300 hover:underline inline-flex items-center gap-1"
                    >
                      New API Docs <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={cfgApiBase === (data?.providerPresets?.defaultUrl || NEW_GEMINI_API_BASE) ? "default" : "outline"}
                      onClick={() => setCfgApiBase(data?.providerPresets?.defaultUrl || NEW_GEMINI_API_BASE)}
                      className={
                        cfgApiBase === (data?.providerPresets?.defaultUrl || NEW_GEMINI_API_BASE)
                          ? "h-7 px-2.5 text-[11px] bg-emerald-600 hover:bg-emerald-500 text-white"
                          : "h-7 px-2.5 text-[11px] border-white/15 bg-black/25 text-white/75"
                      }
                    >
                      New Provider (Default): bullshit.services
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={cfgApiBase === (data?.providerPresets?.legacyUrl || OLD_GEMINI_API_BASE) ? "default" : "outline"}
                      onClick={() => setCfgApiBase(data?.providerPresets?.legacyUrl || OLD_GEMINI_API_BASE)}
                      className={
                        cfgApiBase === (data?.providerPresets?.legacyUrl || OLD_GEMINI_API_BASE)
                          ? "h-7 px-2.5 text-[11px] bg-amber-600 hover:bg-amber-500 text-white"
                          : "h-7 px-2.5 text-[11px] border-white/15 bg-black/25 text-white/75"
                      }
                    >
                      Old Provider (Legacy): subcription.online
                    </Button>
                  </div>
                  <Input
                    value={cfgApiBase}
                    onChange={(e) => setCfgApiBase(e.target.value)}
                    className="font-mono text-xs bg-black/30 border-white/10 text-white"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-white/70">Public Store Domain (used for copied client links)</Label>
                  <Input
                    value={cfgDomain}
                    onChange={(e) => setCfgDomain(e.target.value)}
                    placeholder="youuhost.com"
                    className="font-mono text-xs bg-black/30 border-white/10 text-white"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-white/70">Public Announcement Banner (optional)</Label>
                  <Input
                    value={cfgNotice}
                    onChange={(e) => setCfgNotice(e.target.value)}
                    placeholder="Leave empty for no notice banner"
                    className="text-xs bg-black/30 border-white/10 text-white"
                  />
                </div>
                <div className="flex items-center justify-between p-3 rounded-xl bg-black/25 border border-white/10">
                  <div>
                    <p className="text-xs font-bold text-white">Accepting New Activations</p>
                    <p className="text-[11px] text-white/50">Allow clients to submit orders on the portal</p>
                  </div>
                  <Switch checked={cfgAccepting} onCheckedChange={setCfgAccepting} />
                </div>
                <div className="flex items-center justify-between p-3 rounded-xl bg-black/25 border border-white/10">
                  <div>
                    <p className="text-xs font-bold text-white">Gemini Portal Maintenance Mode</p>
                    <p className="text-[11px] text-white/50">Temporarily show service issue / maintenance on portal</p>
                  </div>
                  <Switch checked={cfgMaintenance} onCheckedChange={setCfgMaintenance} />
                </div>
                <Button
                  className="w-full bg-purple-600 hover:bg-purple-500 text-white font-bold"
                  onClick={() => saveConfigMutation.mutate()}
                  disabled={saveConfigMutation.isPending}
                >
                  {saveConfigMutation.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <ShieldCheck className="w-4 h-4 mr-2" />}
                  Save Gemini Settings
                </Button>
              </CardContent>
            </Card>

            <Card className="glass-card border-white/10 bg-white/[0.02]">
              <CardHeader>
                <CardTitle className="text-base font-bold text-white">CDK Operations History (Replace / Merge / Split)</CardTitle>
                <CardDescription className="text-xs text-white/50">
                  Audit log of all irreversible CDK transformations stored in PostgreSQL.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {(data?.operations || []).length === 0 ? (
                  <div className="py-10 text-center text-white/40 text-sm">No CDK operations logged yet.</div>
                ) : (
                  <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                    {data!.operations.map((op: any) => (
                      <div key={op.id} className="p-3 rounded-xl bg-black/30 border border-white/10 text-xs space-y-1">
                        <div className="flex items-center justify-between">
                          <Badge className="bg-purple-500/20 text-purple-200 border-purple-500/30 uppercase">
                            {op.operationType}
                          </Badge>
                          <span className="font-mono text-white/50">
                            Total Remaining: <b className="text-emerald-400">{op.totalRemaining}</b> · by {op.performedBy}
                          </span>
                        </div>
                        <p className="font-mono text-white/70">
                          In: {Array.isArray(op.sourceKeysJson) ? op.sourceKeysJson.map((s: any) => s.keyMask).join(", ") : ""}
                        </p>
                        <p className="font-mono text-emerald-300">
                          Out: {Array.isArray(op.outputKeysJson) ? op.outputKeysJson.map((o: any) => `${o.keyMask} (${o.remaining})`).join(", ") : ""}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      {/* SPLIT CDK MODAL */}
      <Dialog open={!!splitTarget} onOpenChange={(o) => !o && setSplitTarget(null)}>
        <DialogContent className="bg-[#120d24] border-white/15 text-white">
          <DialogHeader>
            <DialogTitle>Split Partner CDK ({splitTarget?.keyMask})</DialogTitle>
            <DialogDescription className="text-white/60 text-xs">
              Remaining uses: <b>{splitTarget?.remainingUses}</b>. Input key will be rotated into the first output key.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex gap-2">
              <Button
                type="button"
                variant={splitMode === "equal" ? "default" : "outline"}
                onClick={() => setSplitMode("equal")}
                className="flex-1 text-xs"
              >
                Equal Split
              </Button>
              <Button
                type="button"
                variant={splitMode === "custom" ? "default" : "outline"}
                onClick={() => setSplitMode("custom")}
                className="flex-1 text-xs"
              >
                Custom Parts
              </Button>
            </div>
            {splitMode === "equal" ? (
              <div className="space-y-1.5">
                <Label className="text-xs text-white/70">Number of keys (2–100)</Label>
                <Input
                  type="number"
                  min={2}
                  max={100}
                  value={splitQty}
                  onChange={(e) => setSplitQty(e.target.value)}
                  className="bg-black/40 border-white/15 text-white font-mono"
                />
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label className="text-xs text-white/70">
                  Custom distribution (comma-separated, must sum to {splitTarget?.remainingUses})
                </Label>
                <Input
                  value={splitParts}
                  onChange={(e) => setSplitParts(e.target.value)}
                  placeholder="e.g. 2, 3, 5"
                  className="bg-black/40 border-white/15 text-white font-mono"
                />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setSplitTarget(null)}>Cancel</Button>
            <Button onClick={() => splitKeyMutation.mutate()} disabled={splitKeyMutation.isPending} className="bg-purple-600 text-white">
              {splitKeyMutation.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Split className="w-4 h-4 mr-2" />}
              Confirm Split
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* SPLIT RESULT MODAL */}
      <Dialog open={!!splitOutputModal} onOpenChange={(o) => !o && setSplitOutputModal(null)}>
        <DialogContent className="bg-[#120d24] border-white/15 text-white max-w-lg">
          <DialogHeader>
            <DialogTitle>Split Keys Issued &amp; Saved</DialogTitle>
            <DialogDescription className="text-white/60 text-xs">
              All newly created CDKs have been saved in your Partner Keys Vault.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {(splitOutputModal || []).map((k, idx) => (
              <div key={idx} className="p-2.5 rounded-xl bg-black/40 border border-white/10 flex items-center justify-between gap-2">
                <code className="font-mono text-xs text-emerald-300 break-all">{k.rawCdk}</code>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge className="bg-white/10 text-white">{k.remaining} uses</Badge>
                  <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => copyToClipboard(k.rawCdk, "Split CDK")}>
                    <Copy className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button onClick={() => setSplitOutputModal(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* EDIT CLIENT LINK QUOTA MODAL */}
      <Dialog open={!!editLink} onOpenChange={(o) => !o && setEditLink(null)}>
        <DialogContent className="bg-[#120d24] border-white/15 text-white">
          <DialogHeader>
            <DialogTitle>Edit Client Link Quota</DialogTitle>
            <DialogDescription className="text-xs font-mono text-white/60">{editLink?.accessKey}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs text-white/70">Client Label</Label>
              <Input
                value={editLinkClientName}
                onChange={(e) => setEditLinkClientName(e.target.value)}
                className="bg-black/40 border-white/15 text-white"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-white/70">Max Uses (already used: {editLink?.usedUses ?? 0})</Label>
              <Input
                type="number"
                min={editLink?.usedUses || 1}
                value={editLinkMaxUses}
                onChange={(e) => setEditLinkMaxUses(e.target.value)}
                className="bg-black/40 border-white/15 text-white font-mono"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditLink(null)}>Cancel</Button>
            <Button
              className="bg-purple-600 text-white"
              onClick={() =>
                editLink &&
                updateClientLinkMutation.mutate({
                  id: editLink.id,
                  patch: { clientName: editLinkClientName, maxUses: Number(editLinkMaxUses) },
                })
              }
            >
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
