// Runtime validation of tool inputs. Strict tool use already constrains the shape,
// but the server re-checks everything it is about to act on.

import { z } from "zod";
import { CATEGORIES } from "../types";

const FigureRefSchema = z.object({ page: z.number().int(), label: z.string() });

export const TurnSchema = z.object({
  grades: z.array(
    z.object({
      benchmark_id: z.string(),
      new_level: z.number().int().min(0).max(4),
      evidence_quote: z.string(),
      status: z.enum(["advanced", "held", "corrected", "taught"]),
    }),
  ),
  verdict: z.enum(["right", "partial", "wrong"]),
  correction: z.string().trim().min(1, "correction must not be empty"),
  look_at: z.array(z.object({ page: z.number().int(), quote: z.string() })).default([]),
  next_question: z.object({
    text: z.string().trim().min(1, "next_question.text must not be empty"),
    benchmark_id: z.string(),
    target_level: z.number().int().min(1).max(4),
    figure_ref: FigureRefSchema.nullable(),
  }),
  estimated_user_level: z.enum(["novice", "familiar", "expert"]),
  done: z.boolean(),
});

export const MapSchema = z.object({
  paper_title: z.string().trim().min(1),
  has_figures: z.boolean(),
  opening_question: z.string().trim().min(1),
  benchmarks: z.array(
    z.object({
      category: z.enum(CATEGORIES),
      title: z.string().trim().min(1),
      page_refs: z.array(z.number().int()),
      rubric: z.array(z.string()),
      common_misconceptions: z.array(z.string()),
      required_level: z.number().int().min(0).max(4),
      figure: z
        .object({
          page: z.number().int(),
          label: z.string(),
          axes: z.string(),
          independent_measurement: z.string(),
          if_claim_false: z.string(),
        })
        .nullable(),
    }),
  ),
});

export type RawMap = z.infer<typeof MapSchema>;

export const TurnRequestSchema = z.object({
  session_id: z.string().min(1),
  answer: z.string().optional(),
  idk: z.boolean().optional(),
  give_up: z.boolean().optional(),
});
