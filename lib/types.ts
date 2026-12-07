export type ChargeMode = 'proportional' | 'equal';
export type SessionStatus = 'preorder' | 'open' | 'locked' | 'settled';
export type AuditStatus = 'ok' | 'mismatch' | 'unchecked';
export type ChargeKind = 'tax' | 'service' | 'tip' | 'delivery' | 'discount' | 'roundoff';
export type ItemTag =
  | 'alcohol'
  | 'beverage'
  | 'dessert'
  | 'starter'
  | 'main'
  | 'veg'
  | 'non_veg';

export type ParticipantTag = 'non_drinker' | 'vegetarian' | 'claims_ready' | string;

export const CLAIMS_READY_TAG = 'claims_ready' as const;

export function isParticipantReady(participant: Pick<Participant, 'tags'>): boolean {
  return participant.tags.includes(CLAIMS_READY_TAG);
}

export function withParticipantReadyTag(tags: string[], ready: boolean): string[] {
  const cleaned = tags.filter((t) => t !== CLAIMS_READY_TAG);
  return ready ? [...cleaned, CLAIMS_READY_TAG] : cleaned;
}

export interface Session {
  id: string;
  host_token_hash: string;
  share_slug: string;
  title: string | null;
  currency: string;
  tax_mode: ChargeMode;
  tip_mode: ChargeMode;
  discount_mode: ChargeMode;
  round_up_display: boolean;
  round_off_mode: 'payer' | 'spread';
  exclude_off_receipt_from_tax: boolean;
  audit_overridden: boolean;
  status: SessionStatus;
  payer_participant_id: string | null;
  fun_stats: boolean;
  created_at: string;
  locked_at: string | null;
  expires_at: string;
}

export type PublicSession = Omit<Session, 'host_token_hash'>;

export interface Participant {
  id: string;
  session_id: string;
  name: string;
  aliases: string[];
  tags: ParticipantTag[];
  upi_id: string | null;
  paid: boolean;
  paid_at: string | null;
  paid_source: 'host' | 'self' | null;
  stats_opt_out: boolean;
}

export interface Receipt {
  id: string;
  session_id: string;
  idempotency_key: string | null;
  merchant: string | null;
  image_path: string | null;
  image_data_url?: string | null; // local dev fallback preview
  printed_subtotal_paise: number | null;
  printed_total_paise: number | null;
  extraction_json: unknown | null;
  audit_status: AuditStatus;
  created_at: string;
}

export interface Item {
  id: string;
  session_id: string;
  receipt_id: string | null;
  name: string;
  qty: number;
  unit_price_paise: number;
  line_total_paise: number;
  tags: string[];
  tags_source: 'ai' | 'user';
  source: 'receipt' | 'manual';
  line_discount_paise?: number;
}

export interface Charge {
  id: string;
  session_id: string;
  receipt_id: string | null;
  kind: ChargeKind;
  label: string | null;
  amount_paise: number; // discounts negative
  mode: ChargeMode | null;
}

export interface Claim {
  item_id: string;
  participant_id: string;
  weight: number;
  origin: 'manual' | 'preorder' | 'ai';
}

export type RuleScope = 'all' | { tag: string } | { item: string };

export interface ExcludeRuleDef {
  who: string[] | { tag: string };
  scope: RuleScope;
}

export interface TreatRuleDef {
  beneficiaries: string[] | 'all';
  coverers: string[] | 'everyone_else';
  scope: RuleScope;
  split?: ChargeMode;
}

export type Rule =
  | {
      id: string;
      session_id: string;
      kind: 'exclude';
      definition: ExcludeRuleDef;
      source_text: string | null;
      active: boolean;
      created_at: string;
    }
  | {
      id: string;
      session_id: string;
      kind: 'treat';
      definition: TreatRuleDef;
      source_text: string | null;
      active: boolean;
      created_at: string;
    };

export interface Preorder {
  id: string;
  session_id: string;
  participant_id: string;
  raw_text: string;
  name_norm: string | null;
  qty: number;
  price_hint_paise?: number | null;
  shared_with: string[];
  matched_item_id: string | null;
  match_confidence: number | null;
  match_status: 'pending' | 'auto' | 'suggested' | 'confirmed' | 'unmatched';
}

export interface OpsLogEntry {
  id: number;
  session_id: string;
  op: unknown;
  inverse: unknown | null;
  source: 'text' | 'ui' | 'preorder' | 'system';
  created_at: string;
}

export interface SettleEvent {
  id: number;
  session_id: string;
  participant_id: string | null;
  kind: 'requested' | 'paid_marked' | 'fronted';
  amount_paise: number | null;
  at: string;
}

export interface SessionSnapshot {
  session: PublicSession;
  participants: Participant[];
  receipts: Receipt[];
  items: Item[];
  charges: Charge[];
  claims: Claim[];
  rules: Rule[];
  preorders: Preorder[];
  ops_log: OpsLogEntry[];
  settle_events: SettleEvent[];
}
