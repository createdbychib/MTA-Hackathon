/**
 * Supabase database types for MTA, matching supabase/migrations/*.
 * Hand-written to mirror `supabase gen types typescript` output. After
 * changing the schema you can regenerate with:
 *   npx supabase gen types typescript --project-id <ref> --schema public > src/types/database.ts
 */
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type PreferredLanguage = "en" | "pcm" | "yo";
export type BusinessRole = "owner";
export type MessageRole = "user" | "assistant" | "system";
export type LedgerStatus = "confirmed" | "reversed";
export type PaymentMethod = "cash" | "transfer" | "pos" | "other";
export type ExpenseCategory = "stock_purchase" | "transport" | "rent" | "electricity" | "staff" | "packaging" | "other";
export type PaymentStatus = "paid" | "partial" | "unpaid" | "reversed";

/** One row of rpc("get_transaction_history"). */
export type HistoryRow = {
  kind: "sale" | "repayment" | "expense";
  id: string;
  reference_number: string;
  occurred_on: string;
  created_at: string;
  customer_id: string | null;
  customer_name: string | null;
  description: string | null;
  category: ExpenseCategory | null;
  payment_method: PaymentMethod | null;
  amount_kobo: number;
  amount_paid_kobo: number | null;
  outstanding_kobo: number | null;
  payment_status: PaymentStatus | null;
  status: LedgerStatus;
  related_transaction_id: string | null;
  related_reference: string | null;
  item_count: number | null;
};

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          full_name: string;
          phone_number: string | null;
          preferred_language: PreferredLanguage;
          created_at: string;
          updated_at: string;
        };
        Insert: never; // created by the on_auth_user_created trigger
        Update: {
          full_name?: string;
          phone_number?: string | null;
          preferred_language?: PreferredLanguage;
        };
        Relationships: [];
      };
      businesses: {
        Row: {
          id: string;
          owner_id: string;
          business_name: string;
          business_type: string | null;
          currency: "NGN";
          created_at: string;
          updated_at: string;
        };
        Insert: never; // created only through rpc("create_business")
        Update: {
          business_name?: string;
          business_type?: string | null;
        };
        Relationships: [];
      };
      business_members: {
        Row: {
          id: string;
          business_id: string;
          user_id: string;
          role: BusinessRole;
          created_at: string;
        };
        Insert: never; // never writable by clients
        Update: never;
        Relationships: [
          {
            foreignKeyName: "business_members_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
        ];
      };
      customers: {
        Row: {
          id: string;
          business_id: string;
          name: string;
          phone_number: string | null;
          notes: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          business_id: string;
          name: string;
          phone_number?: string | null;
          notes?: string | null;
        };
        Update: {
          name?: string;
          phone_number?: string | null;
          notes?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "customers_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
        ];
      };
      products: {
        Row: {
          id: string;
          business_id: string;
          name: string;
          unit: string | null;
          selling_price_kobo: number | null;
          purchase_cost_kobo: number | null;
          quantity_in_stock: number | null;
          low_stock_threshold: number | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          business_id: string;
          name: string;
          unit?: string | null;
          selling_price_kobo?: number | null;
          purchase_cost_kobo?: number | null;
          quantity_in_stock?: number | null;
          low_stock_threshold?: number | null;
        };
        Update: {
          name?: string;
          unit?: string | null;
          selling_price_kobo?: number | null;
          purchase_cost_kobo?: number | null;
          quantity_in_stock?: number | null;
          low_stock_threshold?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "products_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
        ];
      };
      assistant_conversations: {
        Row: {
          id: string;
          business_id: string;
          user_id: string;
          title: string | null;
          /** Migration 17. */
          mode: "assistant" | "interpreter";
          created_at: string;
          updated_at: string;
        };
        Insert: {
          business_id: string;
          user_id: string;
          title?: string | null;
          mode?: "assistant" | "interpreter";
        };
        Update: {
          title?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "assistant_conversations_business_id_fkey";
            columns: ["business_id"];
            isOneToOne: false;
            referencedRelation: "businesses";
            referencedColumns: ["id"];
          },
        ];
      };
      assistant_messages: {
        Row: {
          id: string;
          conversation_id: string;
          role: MessageRole;
          content: string;
          structured_data: Json | null;
          created_at: string;
        };
        Insert: {
          conversation_id: string;
          role: "user"; // clients may only insert user messages (RLS)
          content: string;
        };
        Update: never;
        Relationships: [
          {
            foreignKeyName: "assistant_messages_conversation_id_fkey";
            columns: ["conversation_id"];
            isOneToOne: false;
            referencedRelation: "assistant_conversations";
            referencedColumns: ["id"];
          },
        ];
      };
      transactions: {
        Row: {
          id: string;
          business_id: string;
          customer_id: string | null;
          transaction_type: "sale";
          reference_number: string;
          total_amount_kobo: number;
          amount_paid_kobo: number;
          transaction_date: string;
          description: string | null;
          status: LedgerStatus;
          reversed_at: string | null;
          reversed_by: string | null;
          reversal_reason: string | null;
          idempotency_key: string;
          created_by: string;
          created_at: string;
          updated_at: string;
        };
        Insert: never; // write via rpc("record_sale") only
        Update: never;
        Relationships: [];
      };
      transaction_items: {
        Row: {
          id: string;
          transaction_id: string;
          line_number: number;
          product_id: string | null;
          description: string;
          quantity: number;
          unit_price_kobo: number;
          line_total_kobo: number;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      repayments: {
        Row: {
          id: string;
          business_id: string;
          customer_id: string;
          transaction_id: string;
          amount_kobo: number;
          payment_method: PaymentMethod | null;
          payment_date: string;
          reference_number: string | null;
          status: LedgerStatus;
          reversed_at: string | null;
          reversed_by: string | null;
          reversal_reason: string | null;
          idempotency_key: string;
          created_by: string;
          created_at: string;
          updated_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      expenses: {
        Row: {
          id: string;
          business_id: string;
          reference_number: string;
          category: ExpenseCategory;
          description: string | null;
          amount_kobo: number;
          expense_date: string;
          payment_method: PaymentMethod | null;
          status: LedgerStatus;
          reversed_at: string | null;
          reversed_by: string | null;
          reversal_reason: string | null;
          idempotency_key: string;
          created_by: string;
          created_at: string;
          updated_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      assistant_pending_operations: {
        Row: {
          id: string; business_id: string; user_id: string; conversation_id: string | null; kind: "sale" | "repayment" | "expense" | "customer";
          params: Json; preview: Json; language: "en" | "pcm" | "yo"; status: "pending" | "confirmed" | "cancelled" | "expired";
          idempotency_key: string; result: Json | null; expires_at: string; created_at: string; resolved_at: string | null;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      assistant_turns: {
        Row: {
          user_id: string; client_turn_id: string; business_id: string; conversation_id: string; kind: "voice" | "text" | "decision";
          status: "processing" | "completed" | "failed"; attempts: number; response: Json | null; created_at: string; updated_at: string;
          stage: string; seq: number; events: Json;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      agent_tasks: {
        // Migration 13. Own rows only (RLS); written only by the agent RPCs.
        Row: {
          id: string; user_id: string; business_id: string; conversation_id: string | null; client_task_id: string; request: string; kind: string; params: Json;
          status: string; control: "none" | "pause" | "cancel"; plan: Json; steps_done: Json; current_step: string | null; results: Json; pending_actions: Json;
          confirmations: Json; error: string | null; events: Json; seq: number; queue_after: string | null; metrics: Json; lease_until: string | null;
          created_at: string; updated_at: string; finished_at: string | null;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      user_preferences: {
        // Migration 10. Own row only (RLS).
        Row: {
          user_id: string;
          ui_language: "en" | "pcm" | "yo" | "ig" | "ha";
          assistant_name: string;
          reply_language: "auto" | "en" | "pcm" | "yo";
          voice_replies: "auto" | "on" | "off";
          vad_profile: Json;
          onboarding_completed: boolean;
          sleep_after: string;
          wake_sensitivity: string;
          /** Migration 17. */
          auto_save: boolean;
          business_context: string | null;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          ui_language?: "en" | "pcm" | "yo" | "ig" | "ha";
          assistant_name?: string;
          reply_language?: "auto" | "en" | "pcm" | "yo";
          voice_replies?: "auto" | "on" | "off";
          vad_profile?: Json;
          onboarding_completed?: boolean;
          sleep_after?: string;
          wake_sensitivity?: string;
          auto_save?: boolean;
          business_context?: string | null;
        };
        Update: {
          ui_language?: "en" | "pcm" | "yo" | "ig" | "ha";
          assistant_name?: string;
          reply_language?: "auto" | "en" | "pcm" | "yo";
          voice_replies?: "auto" | "on" | "off";
          vad_profile?: Json;
          onboarding_completed?: boolean;
          sleep_after?: string;
          wake_sensitivity?: string;
          auto_save?: boolean;
          business_context?: string | null;
        };
        Relationships: [];
      };
      agent_activity: {
        Row: {
          id: string;
          business_id: string;
          user_id: string;
          action: string;
          action_reference: string | null;
          status: "pending" | "succeeded" | "failed" | "cancelled";
          metadata: Json;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
    Functions: {
      /** Migration 17: the trader's conversations with counts of saved records (SECURITY INVOKER, RLS applies). */
      list_conversations: {
        Args: { p_business_id: string; p_limit?: number };
        Returns: Json;
      };
      create_business: {
        Args: { p_full_name: string; p_business_name: string; p_business_type?: string | null };
        Returns: string;
      };
      record_sale: {
        Args: {
          p_business_id: string;
          p_idempotency_key: string;
          p_items: Json;
          p_amount_paid_kobo: number;
          p_customer_id?: string | null;
          p_new_customer_name?: string | null;
          p_new_customer_phone?: string | null;
          p_description?: string | null;
          p_transaction_date?: string | null;
        };
        Returns: Json;
      };
      record_repayment: {
        Args: {
          p_business_id: string;
          p_idempotency_key: string;
          p_transaction_id: string;
          p_amount_kobo: number;
          p_payment_method?: PaymentMethod | null;
          p_payment_date?: string | null;
          p_customer_id?: string | null;
        };
        Returns: Json;
      };
      record_expense: {
        Args: {
          p_business_id: string;
          p_idempotency_key: string;
          p_category: ExpenseCategory;
          p_amount_kobo: number;
          p_description?: string | null;
          p_payment_method?: PaymentMethod | null;
          p_expense_date?: string | null;
        };
        Returns: Json;
      };
      reverse_sale: { Args: { p_business_id: string; p_transaction_id: string; p_reason: string }; Returns: Json };
      reverse_repayment: { Args: { p_business_id: string; p_repayment_id: string; p_reason: string }; Returns: Json };
      reverse_expense: { Args: { p_business_id: string; p_expense_id: string; p_reason: string }; Returns: Json };
      get_customer_balance: { Args: { p_business_id: string; p_customer_id: string }; Returns: Json };
      get_customer_balances: {
        Args: { p_business_id: string };
        Returns: {
          customer_id: string;
          name: string;
          phone_number: string | null;
          notes: string | null;
          outstanding_kobo: number;
          open_sales_count: number;
          total_sales_kobo: number;
          created_at: string;
        }[];
      };
      agent_task_control: { Args: { p_task_id: string; p_action: "pause" | "resume" | "cancel" }; Returns: Json };
      get_business_financial_summary: { Args: { p_business_id: string; p_as_of?: string | null }; Returns: Json };
      analytics_overview: { Args: { p_business_id: string; p_from: string; p_to: string; p_customer_id?: string | null; p_product_id?: string | null }; Returns: Json };
      analytics_timeseries: { Args: { p_business_id: string; p_from: string; p_to: string; p_bucket?: string; p_customer_id?: string | null; p_product_id?: string | null }; Returns: Json };
      analytics_products: { Args: { p_business_id: string; p_from: string; p_to: string; p_customer_id?: string | null }; Returns: Json };
      analytics_customers: { Args: { p_business_id: string; p_from: string; p_to: string; p_customer_id?: string | null; p_product_id?: string | null }; Returns: Json };
      analytics_inventory: { Args: { p_business_id: string }; Returns: Json };
      analytics_transactions: { Args: { p_business_id: string; p_from: string; p_to: string; p_kind?: string; p_customer_id?: string | null; p_product_id?: string | null; p_limit?: number; p_offset?: number }; Returns: Json };
      analytics_save_report: { Args: { p_business_id: string; p_idempotency_key: string; p_title: string; p_description: string | null; p_definition: Json; p_refresh?: string }; Returns: Json };
      analytics_update_report: { Args: { p_business_id: string; p_report_id: string; p_title?: string | null; p_description?: string | null; p_refresh?: string | null }; Returns: Json };
      analytics_refresh_snapshot: { Args: { p_business_id: string; p_report_id: string }; Returns: Json };
      analytics_delete_report: { Args: { p_business_id: string; p_report_id: string }; Returns: Json };
      analytics_list_reports: { Args: { p_business_id: string }; Returns: Json };
      analytics_run_report: { Args: { p_business_id: string; p_report_id: string }; Returns: Json };
      analytics_run_definition: { Args: { p_business_id: string; p_definition: Json }; Returns: Json };
      // Migration 16 (Prototype 1.3/1.4)
      provider_status: { Args: Record<string, never>; Returns: Json };
      get_stock_overview: { Args: { p_business_id: string }; Returns: Json };
      agent_task_redirect: { Args: { p_task_id: string; p_expected_version: number; p_kind: string; p_params: Json; p_plan: Json; p_request: string }; Returns: Json };
      get_transaction_history: {
        Args: {
          p_business_id: string;
          p_kind?: "all" | "sale" | "repayment" | "expense";
          p_customer_id?: string | null;
          p_only_outstanding?: boolean;
          p_limit?: number;
          p_offset?: number;
        };
        Returns: HistoryRow[];
      };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};

type PublicTables = Database["public"]["Tables"];
export type Tables<T extends keyof PublicTables> = PublicTables[T]["Row"];

export type Profile = Tables<"profiles">;
export type Business = Tables<"businesses">;
export type Customer = Tables<"customers">;
export type Product = Tables<"products">;
