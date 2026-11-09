import { z } from "zod";
import { passwordProblem } from "../../contracts/passwordPolicy";

export const newPasswordSchema = z.string().superRefine((value, ctx) => {
  const message = passwordProblem(value);
  if (message) ctx.addIssue({ code: "custom", message });
});
