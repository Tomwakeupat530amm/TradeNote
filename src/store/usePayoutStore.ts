import { create } from "zustand";
import { supabase } from "@/lib/supabase";
import { useAuthStore } from "./useAuthStore";

export interface AccountPayout {
  id: string;
  accountId: string;
  amount: number;
  date: string;
  note?: string;
  createdAt?: string;
}

export interface NewPayoutInput {
  accountId: string;
  amount: number;
  date?: string;
  note?: string;
}

export type PayoutValidationCode = "INVALID_ACCOUNT" | "INVALID_AMOUNT" | "INVALID_DATE";

export class PayoutValidationError extends Error {
  readonly code: PayoutValidationCode;
  constructor(code: PayoutValidationCode) {
    super(code);
    this.name = "PayoutValidationError";
    this.code = code;
  }
}

interface PayoutState {
  payouts: AccountPayout[];
  isLoading: boolean;
  /** True once a portfolio-wide (all accounts) payout query has completed for this session. */
  allPayoutsLoaded: boolean;
  /** True when the database does not yet have public.account_payouts (patch 110 pending). */
  schemaUnavailable: boolean;
  lastError: string | null;
  fetchPayouts: (accountId?: string) => Promise<void>;
  /** Explicitly fetches payouts across ALL user accounts (used by portfolio cashflow summary). */
  fetchAllPayouts: () => Promise<void>;
  addPayout: (input: NewPayoutInput) => Promise<AccountPayout | null>;
  deletePayout: (id: string) => Promise<void>;
  clearPayouts: () => void;
}

function isMissingTableError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  const code = typeof error.code === "string" ? error.code : "";
  if (code === "42P01" || code === "PGRST205") return true;
  const msg = typeof error.message === "string" ? error.message.toLowerCase() : "";
  return msg.includes("account_payouts") && (msg.includes("does not exist") || msg.includes("could not find the table"));
}

function sortPayoutsDesc(list: readonly AccountPayout[]): AccountPayout[] {
  return [...list].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}

function validatePayoutInput(input: NewPayoutInput): {
  accountId: string;
  amount: number;
  date: string;
  note: string | null;
} {
  const accountId = typeof input.accountId === "string" ? input.accountId.trim() : "";
  if (!accountId) throw new PayoutValidationError("INVALID_ACCOUNT");

  if (typeof input.amount !== "number" || !Number.isFinite(input.amount) || input.amount <= 0) {
    throw new PayoutValidationError("INVALID_AMOUNT");
  }

  let dateIso: string;
  if (input.date !== undefined && input.date.trim() !== "") {
    const parsed = new Date(input.date);
    if (Number.isNaN(parsed.getTime())) throw new PayoutValidationError("INVALID_DATE");
    dateIso = parsed.toISOString();
  } else {
    dateIso = new Date().toISOString();
  }

  const trimmedNote = typeof input.note === "string" ? input.note.trim() : "";
  return {
    accountId,
    amount: input.amount,
    date: dateIso,
    note: trimmedNote !== "" ? trimmedNote : null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapPayoutRow(row: any): AccountPayout {
  return {
    id: String(row.id),
    accountId: String(row.account_id),
    amount: Number(row.amount),
    date: String(row.date),
    note: typeof row.note === "string" && row.note.trim() !== "" ? row.note : undefined,
    createdAt: row.created_at ? String(row.created_at) : undefined,
  };
}

export const usePayoutStore = create<PayoutState>((set, get) => ({
  payouts: [],
  isLoading: false,
  allPayoutsLoaded: false,
  schemaUnavailable: false,
  lastError: null,

  fetchAllPayouts: async () => {
    await get().fetchPayouts();
  },

  fetchPayouts: async (accountId) => {
    const user = useAuthStore.getState().user;
    if (!user) return;

    set({ isLoading: true });
    try {
      let query = supabase
        .from("account_payouts")
        .select("id, account_id, amount, date, note, created_at")
        .order("date", { ascending: false });

      if (accountId) {
        query = query.eq("account_id", accountId);
      }

      const { data, error } = await query;

      if (error) {
        if (isMissingTableError(error)) {
          console.warn("[usePayoutStore] public.account_payouts is unavailable (apply patch 110):", error.message);
          set({
            payouts: [],
            schemaUnavailable: true,
            lastError: error.message ?? "SCHEMA_UNAVAILABLE",
            isLoading: false,
          });
          return;
        }
        console.error("Error fetching payouts:", error);
        set({
          lastError: error.message ?? "FETCH_FAILED",
          isLoading: false,
        });
        return;
      }

      const mapped = sortPayoutsDesc((data ?? []).map(mapPayoutRow));
      if (accountId) {
        const others = get().payouts.filter((p) => p.accountId !== accountId);
        set({
          payouts: sortPayoutsDesc([...others, ...mapped]),
          schemaUnavailable: false,
          lastError: null,
          isLoading: false,
        });
      } else {
        set({
          payouts: mapped,
          allPayoutsLoaded: true,
          schemaUnavailable: false,
          lastError: null,
          isLoading: false,
        });
      }
    } catch (err) {
      console.error("Unexpected error fetching payouts:", err);
      set({
        lastError: err instanceof Error ? err.message : "FETCH_FAILED",
        isLoading: false,
      });
    }
  },

  addPayout: async (input) => {
    const validated = validatePayoutInput(input);
    const user = useAuthStore.getState().user;
    if (!user) return null;

    const { data, error } = await supabase
      .from("account_payouts")
      .insert([
        {
          user_id: user.id,
          account_id: validated.accountId,
          amount: validated.amount,
          date: validated.date,
          note: validated.note,
        },
      ])
      .select("id, account_id, amount, date, note, created_at")
      .single();

    if (error) {
      if (isMissingTableError(error)) {
        console.warn("[usePayoutStore] public.account_payouts is unavailable (apply patch 110):", error.message);
        set({ schemaUnavailable: true, lastError: error.message ?? "SCHEMA_UNAVAILABLE" });
      } else {
        console.error("Error adding payout:", error);
        set({ lastError: error.message ?? "INSERT_FAILED" });
      }
      throw error;
    }

    if (!data) return null;
    const created = mapPayoutRow(data);
    set({
      payouts: sortPayoutsDesc([created, ...get().payouts]),
      schemaUnavailable: false,
      lastError: null,
    });
    return created;
  },

  deletePayout: async (id) => {
    const { error } = await supabase.from("account_payouts").delete().eq("id", id);
    if (error) {
      if (isMissingTableError(error)) {
        set({ schemaUnavailable: true, lastError: error.message ?? "SCHEMA_UNAVAILABLE" });
      } else {
        console.error("Error deleting payout:", error);
        set({ lastError: error.message ?? "DELETE_FAILED" });
      }
      throw error;
    }
    set({
      payouts: get().payouts.filter((p) => p.id !== id),
      lastError: null,
    });
  },

  clearPayouts: () => {
    set({ payouts: [], allPayoutsLoaded: false, schemaUnavailable: false, lastError: null, isLoading: false });
  },
}));

// Reset payouts when user signs out so state never leaks across sessions.
useAuthStore.subscribe((state, prev) => {
  if (prev.user && !state.user) {
    usePayoutStore.getState().clearPayouts();
  }
});
