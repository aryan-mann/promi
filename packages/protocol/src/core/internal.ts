import { z } from "zod";

export const timezoneSchema = z.string().trim().min(1).max(200).refine((timezone) => {
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); return true; }
  catch { return false; }
}, "Enter a valid IANA timezone");
