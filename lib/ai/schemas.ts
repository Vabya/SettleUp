import { z } from 'zod';

export const ItemTagSchema = z.enum([
  'alcohol',
  'beverage',
  'dessert',
  'starter',
  'main',
  'veg',
  'non_veg',
]);

export const ExtractedItemSchema = z.object({
  name: z.string().min(1),
  qty: z.number().positive().default(1),
  unit_price: z.number().nullable(),
  line_total: z.number().nullable(),
  tags: z.array(z.string()).default([]),
});

export const ExtractedChargeSchema = z.object({
  kind: z.enum(['tax', 'service', 'tip', 'delivery', 'discount', 'roundoff']),
  label: z.string().default(''),
  amount: z.number(),
});

export const ReceiptExtractionSchema = z.object({
  merchant: z.string().nullable().default(null),
  items: z.array(ExtractedItemSchema),
  charges: z.array(ExtractedChargeSchema).default([]),
  subtotal_printed: z.number().nullable().default(null),
  grand_total_printed: z.number().nullable().default(null),
  confidence_notes: z.array(z.string()).default([]),
});

export type ReceiptExtraction = z.infer<typeof ReceiptExtractionSchema>;

export const ScopeSchema = z.union([
  z.literal('all'),
  z.object({ tag: z.string().min(1) }),
  z.object({ item: z.string().min(1) }),
]);

export const OpSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('assign'),
    item: z.string().min(1),
    people: z.array(z.string().min(1)).min(1),
    weights: z.array(z.number().positive()).optional(),
  }),
  z.object({
    op: z.literal('assign_all'),
    item: z.string().min(1),
  }),
  z.object({
    op: z.literal('assign_except'),
    item: z.string().min(1),
    excluded: z.array(z.string().min(1)).min(1),
  }),
  z.object({
    op: z.literal('assign_rest'),
    people: z.union([z.array(z.string().min(1)), z.literal('all')]).default('all'),
  }),
  z.object({
    op: z.literal('add_item'),
    name: z.string().min(1),
    amount: z.number().positive(),
    people: z.union([z.array(z.string().min(1)), z.literal('all')]),
    weights: z.array(z.number().positive()).optional(),
    tags: z.array(z.string()).optional(),
  }),
  z.object({
    op: z.literal('add_charge'),
    kind: z.enum(['tax', 'service', 'tip', 'delivery', 'discount', 'roundoff']),
    label: z.string().optional(),
    amount: z.number(),
  }),
  z.object({
    op: z.literal('unassign'),
    item: z.string().min(1),
    people: z.array(z.string().min(1)).min(1),
  }),
  z.object({
    op: z.literal('set_mode'),
    target: z.enum(['tax', 'tip', 'discount']),
    mode: z.enum(['proportional', 'equal']),
  }),
  z.object({
    op: z.literal('add_person'),
    name: z.string().min(1),
  }),
  z.object({
    op: z.literal('set_alias'),
    target: z.string().min(1),
    alias: z.string().min(1),
  }),
  z.object({
    op: z.literal('set_tag'),
    person: z.string().min(1),
    tag: z.string().min(1),
    value: z.boolean(),
  }),
  z.object({
    op: z.literal('exclude'),
    who: z.union([z.array(z.string().min(1)), z.object({ tag: z.string().min(1) })]),
    scope: ScopeSchema,
  }),
  z.object({
    op: z.literal('treat'),
    beneficiaries: z.union([z.array(z.string().min(1)), z.literal('all')]),
    coverers: z.union([z.array(z.string().min(1)), z.literal('everyone_else')]),
    scope: ScopeSchema,
    split: z.enum(['equal', 'proportional']).optional(),
  }),
  z.object({
    op: z.literal('ambiguous'),
    question: z.string().min(1),
    options: z.array(z.string()).default([]),
  }),
]);

export type Op = z.infer<typeof OpSchema>;

export const ParseOpsResponseSchema = z.object({
  ops: z.array(OpSchema),
});

export const PreorderMatchLLMSchema = z.object({
  matches: z.array(
    z.object({
      preorder_id: z.string(),
      item_id: z.string(),
      confidence: z.number().min(0).max(1),
    })
  ),
});
