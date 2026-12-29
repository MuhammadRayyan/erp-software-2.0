import { z } from "zod";

/** The record's `updated_at` when its form was opened, sent back with the save (`assertUnchanged`). Only edit forms have one. */
export const versionInput = z.string().max(64).optional();
