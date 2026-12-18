import { z } from "zod";

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

/**
 * A password anyone sets for themselves or anyone else. The floor is deliberately low and
 * the ceiling deliberately present: bcrypt silently truncates past 72 bytes, so a longer
 * one would quietly not be the password the user thinks it is.
 */
export const passwordRule = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(72, "Password must be 72 characters or fewer");

export const registerSchema = z.object({
  organization: z.object({
    name: z.string().trim().min(2, "Company name is required").max(100),
    email: z.string().trim().email("Enter a valid company email"),
    phone: z
      .string()
      .trim()
      .regex(/^[0-9+\-\s()]{7,20}$/, "Enter a valid phone number")
      .optional()
      .or(z.literal("")),
  }),
  admin: z.object({
    firstName: z.string().trim().min(2, "Your first name is required").max(50),
    lastName: z.string().trim().max(50).optional().or(z.literal("")),
    email: z.string().trim().email("Enter a valid email address"),
    // Shares the rule used everywhere else, which caps at 72 bytes — bcrypt silently
    // truncates beyond that, so a longer one would not be the password the person typed.
    password: passwordRule,
  }),
});

/** Changing your own — the current one is required, so a borrowed session cannot lock you out. */
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Enter your current password"),
  newPassword: passwordRule,
});
