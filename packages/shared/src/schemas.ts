import { z } from 'zod';
import { isSafeHttpUrl } from './id.js';

export const CARD_TYPE_VALUES = ['classic', 'cloze', 'dictation'] as const;
export type CardType = (typeof CARD_TYPE_VALUES)[number];

export const PLAN_TIER_VALUES = ['free', 'sprint_v2'] as const;
export type PlanTier = (typeof PLAN_TIER_VALUES)[number];

const SafeHttpUrlSchema = z
  .string()
  .max(1024)
  .refine((v) => isSafeHttpUrl(v), { message: 'Must be an http:// or https:// URL' });

const NullableHttpUrlSchema = SafeHttpUrlSchema.nullable().optional().default(null);

const maxJsonLen = (limit: number) => (val: unknown) => JSON.stringify(val).length <= limit;

const AcceptedAnswersSchema = z
  .array(z.string().max(120))
  .max(20)
  .default([])
  .refine(maxJsonLen(1024), { message: 'accepted_answers JSON exceeds 1024 chars' });

const TagsSchema = z
  .array(z.string().max(40))
  .max(20)
  .default([])
  .refine(maxJsonLen(1024), { message: 'tags JSON exceeds 1024 chars' });

const CollocationsSchema = z
  .array(z.string().max(160))
  .max(20)
  .default([])
  .refine(maxJsonLen(2048), { message: 'collocations JSON exceeds 2048 chars' });

const StepStringSchema = z
  .string()
  .max(16)
  .regex(/^(?:[1-9]\d*(?:\.\d+)?|0\.\d+)[mh]$/, {
    message: 'Step must be a positive sub-day duration like 1m, 10m, or 2h',
  });

export const FsrsParamsSchema = z
  .object({
    version: z.number().int().min(1).default(1),
    request_retention: z.number().min(0.7).max(0.98).default(0.9),
    maximum_interval: z.number().int().min(7).max(36500).default(36500),
    w: z
      .array(z.number().finite())
      .refine(
        (arr) => arr.length === 0 || arr.length === 17 || arr.length === 19 || arr.length === 21,
        {
          message: 'FSRS weights w must have length 17, 19, or 21',
        },
      )
      .optional(),
    learning_steps: z.array(StepStringSchema).max(6).default(['1m', '10m']),
    relearning_steps: z.array(StepStringSchema).max(6).default(['10m']),
    enable_fuzz: z.boolean().default(true),
    enable_short_term: z.boolean().default(true),
  })
  .refine(maxJsonLen(4096), { message: 'fsrs_params JSON exceeds 4096 chars' });
export type FsrsParams = z.infer<typeof FsrsParamsSchema>;

export const UserPreferencesSchema = z
  .object({
    showVietnamese: z.boolean().default(true),
    defaultAccent: z.enum(['uk', 'us']).default('uk'),
    commuteQuietMode: z.boolean().default(false),
    dailyNewCardLimit: z.number().int().min(0).max(500).default(24),
    theme: z.enum(['system', 'light', 'dark']).default('system'),
  })
  .refine(maxJsonLen(2048), { message: 'preferences JSON exceeds 2048 chars' });
export type UserPreferences = z.infer<typeof UserPreferencesSchema>;

export const SyncedUserSettingsSchema = z.object({
  timezone: z.string().min(1).max(64).default('Asia/Ho_Chi_Minh'),
  day_start: z.number().int().min(0).max(23).default(4),
  fsrs_params: FsrsParamsSchema,
  preferences: UserPreferencesSchema,
  settings_updated_at: z.number().int().min(0),
});
export type SyncedUserSettings = z.infer<typeof SyncedUserSettingsSchema>;

export const VocabEntrySchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().min(1).max(64),
  term: z.string().min(1).max(120),
  normalized_key: z.string().min(1).max(120),
  lemma: z.string().max(120).nullable().default(null),
  pos: z.string().max(32).nullable().default(null),
  sense_key: z.string().max(64).default('default'),
  context_hash: z.string().max(64).default('none'),
  ipa_uk: z.string().max(120).default(''),
  ipa_us: z.string().max(120).default(''),
  audio_uk_ref: z.string().max(256).nullable().default(null),
  audio_us_ref: z.string().max(256).nullable().default(null),
  en_meaning: z.string().max(1000).default(''),
  vi_meaning: z.string().max(1000).default(''),
  accepted_answers: AcceptedAnswersSchema,
  context_sentence: z.string().max(600).default(''),
  cloze_surface_form: z.string().max(120).nullable().default(null),
  source_site: z.string().max(64).default(''),
  source_title: z.string().max(250).default(''),
  source_canonical_id: z.string().max(160).default(''),
  source_url: NullableHttpUrlSchema,
  media_timestamp_sec: z.number().int().min(0).nullable().default(null),
  collocations: CollocationsSchema,
  tags: TagsSchema,
  source_pack_id: z.string().max(64).nullable().default(null),
  source_pack_item_id: z.string().max(64).nullable().default(null),
  deleted_at: z.number().int().min(0).default(0),
  client_updated_at: z.number().int().min(0),
  sync_seq: z.number().int().min(0).default(0),
});
export type VocabEntry = z.infer<typeof VocabEntrySchema>;

export const StudyCardSchema = z
  .object({
    id: z.string().uuid(),
    user_id: z.string().min(1).max(64),
    entry_id: z.string().uuid(),
    card_type: z.enum(CARD_TYPE_VALUES),
    fsrs_state: z.number().int().min(0).max(3).default(0),
    fsrs_stability: z.number().min(0).default(0),
    fsrs_difficulty: z.number().min(0).default(0),
    fsrs_elapsed_days: z.number().min(0).default(0),
    fsrs_scheduled_days: z.number().min(0).default(0),
    fsrs_learning_steps: z.number().int().min(0).default(0),
    fsrs_reps: z.number().int().min(0).default(0),
    fsrs_lapses: z.number().int().min(0).default(0),
    fsrs_due_at: z.number().int().min(0),
    fsrs_last_review_at: z.number().int().min(0).nullable().default(null),
    last_review_log_id: z.string().uuid().nullable().default(null),
    suspended: z.union([z.literal(0), z.literal(1)]).default(0),
    flags_updated_at: z.number().int().min(0),
    deleted_at: z.number().int().min(0).default(0),
    client_updated_at: z.number().int().min(0),
    sync_seq: z.number().int().min(0).default(0),
  })
  .superRefine((c, ctx) => {
    if (c.fsrs_state === 0 && c.fsrs_last_review_at !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'State.New cards must have fsrs_last_review_at = null',
      });
    }
    if (c.fsrs_state > 0 && c.fsrs_last_review_at === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Reviewed cards (fsrs_state > 0) must have non-null fsrs_last_review_at',
      });
    }
  });
export type StudyCard = z.infer<typeof StudyCardSchema>;

export const ReviewLogSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().min(1).max(64),
  card_id: z.string().uuid(),
  rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  reviewed_at: z.number().int().min(0),
  duration_ms: z.number().int().min(0).max(600_000).default(0),
  typed_answer: z.string().max(200).nullable().default(null),
  prev_state: z.number().int().min(0).max(3),
  prev_due_at: z.number().int().min(0),
  prev_stability: z.number().min(0),
  prev_difficulty: z.number().min(0),
  prev_elapsed_days: z.number().min(0),
  prev_last_elapsed_days: z.number().min(0).default(0),
  prev_scheduled_days: z.number().min(0),
  prev_learning_steps: z.number().int().min(0).default(0),
  prev_last_review_at: z.number().int().min(0).nullable().default(null),
  prev_log_id: z.string().uuid().nullable().default(null),
  post_due_at: z.number().int().min(0),
  post_scheduled_days: z.number().min(0),
  tz_offset_min: z.number().int().min(-840).max(840).default(0),
  study_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  revoked_at: z.number().int().min(0).default(0),
  sync_seq: z.number().int().min(0).default(0),
});
export type ReviewLog = z.infer<typeof ReviewLogSchema>;

export const LookupPosEntrySchema = z.object({
  pos: z.string(),
  ipa_uk: z.string().default(''),
  ipa_us: z.string().default(''),
  audio_uk_ref: z.string().nullable().default(null),
  audio_us_ref: z.string().nullable().default(null),
  en_defs: z.array(z.string()).default([]),
  vi_defs: z.array(z.string()).default([]),
  examples: z.array(z.string()).default([]),
});
export type LookupPosEntry = z.infer<typeof LookupPosEntrySchema>;

export const LookupResponseSchema = z.object({
  cache_key: z.string(),
  term: z.string(),
  lemma: z.string().nullable(),
  entries: z.array(LookupPosEntrySchema),
  collocations: z.array(z.string()).default([]),
  ielts_synonyms: z.array(z.string()).default([]),
  cefr: z.string().nullable().optional(),
  awl_sublist: z.number().int().min(1).max(10).nullable().optional(),
  topics: z.array(z.string()).optional(),
  word_family: z.array(z.string()).optional(),
  source_tier: z.enum(['dict_api', 'en_vi', 'miss']),
  status: z.enum(['ok', 'partial', 'miss']),
});
export type LookupResponse = z.infer<typeof LookupResponseSchema>;

export const SuggestItemSchema = z.object({
  term: z.string().min(1).max(120),
  pos: z.string().max(32).nullable().default(null),
  ipa: z.string().max(120).default(''),
  vi_preview: z.string().max(120).default(''),
  match_type: z.enum(['headword', 'vi_meaning']).default('headword'),
});
export type SuggestItem = z.infer<typeof SuggestItemSchema>;

export const SuggestResponseSchema = z.object({
  query: z.string().max(60),
  suggestions: z.array(SuggestItemSchema).max(10),
});
export type SuggestResponse = z.infer<typeof SuggestResponseSchema>;

export const EnrichRequestSchema = z.object({
  term: z.string().min(1).max(120),
  context_sentence: z.string().min(1).max(600),
});
export type EnrichRequest = z.infer<typeof EnrichRequestSchema>;

export const EnrichResponseSchema = z.object({
  inferred_pos: z.string().nullable(),
  contextual_en_meaning: z.string(),
  contextual_vi_meaning: z.string(),
  collocations: z.array(z.string()).default([]),
  ielts_paraphrases: z.array(z.string()).default([]),
  usage_note: z.string().default(''),
  cached: z.boolean(),
});
export type EnrichResponse = z.infer<typeof EnrichResponseSchema>;

export const SyncMutationSchema = z.discriminatedUnion('entity_type', [
  z.object({
    mutation_id: z.string().min(1).max(64),
    entity_type: z.literal('settings'),
    payload: SyncedUserSettingsSchema,
  }),
  z.object({
    mutation_id: z.string().min(1).max(64),
    entity_type: z.literal('vocab_entry'),
    payload: VocabEntrySchema,
  }),
  z.object({
    mutation_id: z.string().min(1).max(64),
    entity_type: z.literal('card'),
    payload: StudyCardSchema,
  }),
  z.object({
    mutation_id: z.string().min(1).max(64),
    entity_type: z.literal('review_log'),
    payload: ReviewLogSchema,
  }),
]);
export type SyncMutation = z.infer<typeof SyncMutationSchema>;

export const SyncPushRequestSchema = z.object({
  schemaVersion: z.number().int().default(1),
  mutations: z.array(SyncMutationSchema).max(100),
});
export type SyncPushRequest = z.infer<typeof SyncPushRequestSchema>;

export const SyncPushResponseSchema = z.object({
  schemaVersion: z.literal(1),
  serverTime: z.number().int(),
  headSeq: z.number().int(),
  ackedMutationIds: z.array(z.string()),
  idRemap: z.record(z.string(), z.string()),
  conflicts: z.object({
    vocab_entries: z.array(VocabEntrySchema).default([]),
    cards: z.array(StudyCardSchema).default([]),
  }),
});
export type SyncPushResponse = z.infer<typeof SyncPushResponseSchema>;

export const SyncPullResponseSchema = z.object({
  schemaVersion: z.literal(1),
  serverTime: z.number().int(),
  upToDate: z.boolean(),
  resetRequired: z.boolean(),
  headSeq: z.number().int(),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable().optional().default(null),
  settings: SyncedUserSettingsSchema.nullable(),
  planTier: z.enum(PLAN_TIER_VALUES),
  changes: z.object({
    vocab_entries: z.array(VocabEntrySchema),
    cards: z.array(StudyCardSchema),
    review_logs: z.array(ReviewLogSchema),
  }),
});
export type SyncPullResponse = z.infer<typeof SyncPullResponseSchema>;

export const MigrateGuestRequestSchema = z.object({
  migrationId: z.string().min(1).max(64),
  vocab_entries: z.array(VocabEntrySchema).max(500).default([]),
  cards: z.array(StudyCardSchema).max(2000).default([]),
  review_logs: z.array(ReviewLogSchema).max(5000).default([]),
});
export type MigrateGuestRequest = z.infer<typeof MigrateGuestRequestSchema>;

export const MigrateGuestResponseSchema = z.object({
  headSeq: z.number().int(),
  idRemap: z.record(z.string(), z.string()),
  mergedCounts: z.object({
    vocab_entries: z.number().int(),
    cards: z.number().int(),
    review_logs: z.number().int(),
  }),
});
export type MigrateGuestResponse = z.infer<typeof MigrateGuestResponseSchema>;

export const CaptureRequestSchema = z.object({
  kind: z.literal('vocab'),
  entry: VocabEntrySchema,
  cards: z.array(StudyCardSchema).min(1).max(4),
});
export type CaptureRequest = z.infer<typeof CaptureRequestSchema>;
