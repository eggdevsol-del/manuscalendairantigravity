import { accountEnabled, masterDevIdentity, masterDevSession, masterDevLoginAttempt, createMasterDevToken } from "../services/masterDevAccess";
import { getAuthSecret } from "./auth-secret";
import {
  createPasswordRecoveryToken,
  readPasswordRecoveryToken,
  recoveryMatchesUser,
} from "../services/passwordRecovery";
import {
  emailAvailable,
  requireEmailDelivery,
  sendEmail,
} from "../services/email";
import { isNull } from "drizzle-orm";
import { users } from "../../drizzle/schema";
import { router, publicProcedure, protectedProcedure } from "./trpc";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  generateToken,
  hashPassword,
  comparePassword,
  generateMagicLinkToken,
  verifyMagicLinkToken,
} from "./auth-new";
import {
  getUserByEmail,
  createUser,
  updateUserLastSignedIn,
  getUserById,
  updateUserPassword,
  createConversation,
} from "../db";
import { getDb, withDatabaseTransaction } from "../services/core";
import {
  CLAIM_LINK_GONE,
  claimLinkUsable,
  claimTokenId,
  issueClaimLink,
  linkLeadToUser,
  lockClaimLinks,
  mysqlDateTime,
  retryClaimOnDeadlock,
  verifyClaimToken,
} from "../services/leadClaim";
import { eq, and } from "drizzle-orm";
import { leadClaimLinks, studioMembers } from "../../drizzle/schema";
import { randomBytes } from "crypto";

/** claimLead's one answer whenever the request cannot be linked from what was typed. */
export const CLAIM_LEAD_REFUSED =
  "Your request is saved. Open the link we emailed you, or sign in with your password.";
/** The same answer while email is off, when no link was sent. */
export const CLAIM_LEAD_REFUSED_NO_EMAIL =
  "Your request is saved. If you have a Tattoi account, sign in with its password.";
/** The request is already followed from a different account. */
export const CLAIM_LEAD_TAKEN =
  "This request is already linked to another account. Sign in to that account to follow it.";
export const CLAIM_LINK_STUDIO_EMAIL =
  "This email belongs to a studio account. Sign in there, or send your request from another email.";

let unusedHashValue: Promise<string> | undefined;
/** A hash no password matches, so a refused claim costs the same bcrypt work as a wrong password. */
const unusedHash = () =>
  (unusedHashValue ??= hashPassword(randomBytes(24).toString("hex")));

/**
 * Authentication router with email/password and magic link support
 */
export const authRouter = router({
  /**
   * Register a new user with email and password
   */
  register: publicProcedure
    .input(
      z.object({
        email: z.string().email(),
        password: z.string().min(8, "Password must be at least 8 characters"),
        name: z.string().min(1, "Name is required"),
        role: z.enum(["client", "artist", "studio"]).optional(),
        studioName: z.string().optional(),
        phone: z.string().max(20).optional(),
        birthday: z.string().max(20).optional(),
        gender: z
          .enum(["male", "female", "other", "prefer_not_to_say"])
          .optional(),
        city: z.string().max(100).optional(),
        country: z.string().max(100).optional(),
        referralArtistId: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const {
        email,
        password,
        name,
        role = "client",
        studioName,
        phone,
        birthday,
        gender,
        city,
        country,
        referralArtistId,
      } = input;

      // Check if user already exists
      const existingUser = await getUserByEmail(email);
      if (existingUser) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "User with this email already exists",
        });
      }

      // Hash password
      const hashedPassword = await hashPassword(password);

      // Generate user ID
      const userId = `user_${randomBytes(16).toString("hex")}`;

      // Create user
      const user = await createUser({
        id: userId,
        email,
        password: hashedPassword,
        name,
        role,
        loginMethod: "email",
        hasCompletedOnboarding: 0,
        ...(phone ? { phone } : {}),
        ...(birthday ? { birthday } : {}),
        ...(gender ? { gender } : {}),
        ...(city ? { city } : {}),
        ...(country ? { country } : {}),
      });

      if (!user) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create user",
        });
      }

      // Handle Studio Creation
      if (role === "studio") {
        const db = await getDb();
        if (db) {
          const studioId = `studio_${randomBytes(16).toString("hex")}`;

          // Create studio
          await db.insert(require("../../drizzle/schema").studios).values({
            id: studioId,
            name: studioName || `${name}'s Studio`,
            ownerId: user.id,
          });

          // Create studio member (owner)
          await db
            .insert(require("../../drizzle/schema").studioMembers)
            .values({
              studioId,
              userId: user.id,
              role: "owner",
              status: "active",
            });
        } else {
          console.error(
            "[Auth] Database not available to create studio records."
          );
        }
      }

      // Generate JWT token
      const token = generateToken({ id: user.id, email: user.email as string });

      // Auto-connect with referring artist (creates conversation)
      if (referralArtistId && role === "client") {
        try {
          await createConversation({
            artistId: referralArtistId,
            clientId: user.id,
          });
        } catch (e) {
          // Non-fatal: conversation may already exist from import
          console.log(
            "[Auth] Referral conversation creation:",
            (e as any)?.message || e
          );
        }
      }

      return {
        user: {
          id: user.id,
          email: user.email as string,
          name: user.name,
          role: user.role,
          hasCompletedOnboarding: user.hasCompletedOnboarding,
        },
        token,
      };
    }),

  /**
   * Login with email and password
   */
  login: publicProcedure
    .input(
      z.object({
        email: z.string().email(),
        password: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { email, password } = input;

      // Get user by email
      const user = await getUserByEmail(email);
      if (!user) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Invalid email or password",
        });
      }

      if (!accountEnabled(user) || (user.role === "master_dev" && !masterDevIdentity(user))) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Invalid email or password" });
      }
      if (user.role === "master_dev") masterDevLoginAttempt(ctx.req.ip || ctx.req.socket?.remoteAddress || "unknown");

      // Check if user has a password (might be social auth only)
      if (!user.password) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This account has no password yet. Continue with Google, or use Forgot password to set one.",
        });
      }

      // Verify password
      const isValidPassword = await comparePassword(password, user.password);
      if (!isValidPassword) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Invalid email or password",
        });
      }

      // Update last signed in
      await updateUserLastSignedIn(user.id);

      // Generate JWT token
      const token = user.role === "master_dev" ? createMasterDevToken(user) : generateToken({ id: user.id, email: user.email || "" });

      return {
        user: {
          id: user.id,
          email: user.email || "",
          name: user.name,
          role: user.role,
          hasCompletedOnboarding: user.hasCompletedOnboarding,
        },
        token,
      };
    }),

  /**
   * Request a magic link for passwordless login
   */
  requestMagicLink: publicProcedure
    .input(
      z.object({
        email: z.string().email(),
      })
    )
    .mutation(async ({ input }) => {
      const { email } = input;

      // Check if user exists
      const user = await getUserByEmail(email);
      if (!user) {
        // Don't reveal if user exists or not
        return {
          success: true,
          message:
            "If an account exists with this email, a magic link has been sent.",
        };
      }

      // Generate magic link token
      const token = generateMagicLinkToken(email);
      const magicLink = `${process.env.APP_URL || process.env.VITE_APP_URL || "https://www.tattoi.app"}/auth/magic?token=${token}`;

      await sendEmail({
        to: email,
        subject: "Sign in to Tattoi",
        body: `Your sign-in link expires in 15 minutes: ${magicLink}`,
      });

      return {
        success: true,
        message:
          "If an account exists with this email, a magic link has been sent.",
        // In development, return the link
      };
    }),

  /**
   * Verify magic link token and log in
   */
  verifyMagicLink: publicProcedure
    .input(
      z.object({
        token: z.string(),
      })
    )
    .mutation(async ({ input }) => {
      const { token } = input;

      // Verify magic link token
      const payload = verifyMagicLinkToken(token);
      if (!payload) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Invalid or expired magic link",
        });
      }

      // Get user by email
      const user = await getUserByEmail(payload.email);
      if (!user) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "User not found",
        });
      }

      // Update last signed in
      await updateUserLastSignedIn(user.id);

      // Generate JWT token
      const authToken = generateToken({ id: user.id, email: user.email || "" });

      return {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          hasCompletedOnboarding: user.hasCompletedOnboarding,
        },
        token: authToken,
      };
    }),

  /**
   * Get current user info
   */
  me: protectedProcedure.query(async ({ ctx }) => {
    const user = ctx.user;
    if (!user) {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Not authenticated",
      });
    }

    const db = await getDb();
    let studioId = null;
    let studioRole = null;

    if (db) {
      const member = await db.query.studioMembers.findFirst({
        where: and(
          eq(studioMembers.userId, user.id),
          eq(studioMembers.status, "active")
        ),
      });
      if (member) {
        studioId = member.studioId;
        studioRole = member.role;
      }
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      hasCompletedOnboarding: user.hasCompletedOnboarding,
      studioId,
      studioRole,
    };
  }),

  /**
   * Logout (client-side should clear token)
   */
  logout: protectedProcedure.mutation(async () => {
    return { success: true };
  }),

  /**
   * Change password
   */
  changePassword: protectedProcedure
    .input(
      z.object({
        currentPassword: z.string(),
        newPassword: z
          .string()
          .min(8, "Password must be at least 8 characters"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { currentPassword, newPassword } = input;
      const user = ctx.user;

      if (!user) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Not authenticated",
        });
      }

      // Get full user data
      const fullUser = await getUserById(user.id);
      if (!fullUser || !fullUser.password) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot change password for social login accounts",
        });
      }

      // Verify current password
      const isValidPassword = await comparePassword(
        currentPassword,
        fullUser.password
      );
      if (!isValidPassword) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Current password is incorrect",
        });
      }

      // Hash new password
      const hashedPassword = await hashPassword(newPassword);

      // Update password
      await updateUserPassword(user.id, hashedPassword);

      return { success: true };
    }),

  /**
   * Lets a sign-up screen choose between "sign in" and "create password".
   * Answers with two booleans only: nothing about the account holder.
   */
  checkEmailExists: publicProcedure
    .input(
      z.object({
        email: z.string().email(),
      })
    )
    .mutation(async ({ input }) => {
      const user = await getUserByEmail(input.email);
      return {
        exists: !!user,
        // An account nobody has set a password on yet
        isFunnelClient: !!user && !user.password,
      };
    }),

  /**
   * Set password for funnel client (first-time account setup)
   */
  setPasswordForFunnelClient: publicProcedure
    .input(
      z.object({
        email: z.string().email(),
        password: z.string().min(8).max(128),
        token: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      if (!input.token)
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Verify your email using a password reset link first.",
        });
      const user = await getUserByEmail(input.email);
      if (!user || user.password || !recoveryMatchesUser(input.token, user))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Invalid or already used account setup link.",
        });
      const database = await getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [result] = await database
        .update(users)
        .set({ password: await hashPassword(input.password) })
        .where(and(eq(users.id, user.id), isNull(users.password)));
      if (result.affectedRows !== 1)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This link has already been used.",
        });
      return {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          hasCompletedOnboarding: user.hasCompletedOnboarding,
        },
        token: generateToken({ id: user.id, email: user.email || "" }),
      };
    }),

  /**
   * Request password reset
   */
  requestPasswordReset: publicProcedure
    .input(z.object({ email: z.string().trim().email() }))
    .mutation(async ({ input }) => {
      requireEmailDelivery();
      const user = await getUserByEmail(input.email);
      if (user) {
        const token = createPasswordRecoveryToken(user);
        const resetLink = `${process.env.APP_URL || "https://www.tattoi.app"}/auth/reset-password?token=${encodeURIComponent(token)}`;
        await sendEmail({
          to: input.email,
          subject: "Reset your Tattoi password",
          body: `Use this link within 15 minutes to reset your password: ${resetLink}\n\nIf you did not request this, you can ignore this email.`,
        });
      }
      return {
        success: true,
        message:
          "If an account exists, a reset link has been sent. Check your inbox.",
      };
    }),

  /**
   * Reset password with token
   */
  resetPassword: publicProcedure
    .input(
      z.object({ token: z.string(), newPassword: z.string().min(8).max(128) })
    )
    .mutation(async ({ input }) => {
      const payload = readPasswordRecoveryToken(input.token);
      const user = payload ? await getUserById(payload.userId) : null;
      if (!user || !recoveryMatchesUser(input.token, user))
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message:
            "This link is invalid, expired or already used. Request a new one.",
        });
      const database = await getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [result] = await database
        .update(users)
        .set({ password: await hashPassword(input.newPassword) })
        .where(
          and(
            eq(users.id, user.id),
            user.password === null
              ? isNull(users.password)
              : eq(users.password, user.password)
          )
        );
      if (result.affectedRows !== 1)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This link has already been used.",
        });
      return { success: true };
    }),

  /**
   * Return the Google OAuth Client ID so the frontend can init the provider
   * without baking the credential into the JS bundle.
   */
  getGoogleClientId: publicProcedure.query(() => {
    const { ENV } = require("./env");
    return { clientId: ENV.googleClientId };
  }),

  /**
   * Google OAuth login/register (Authorization Code flow)
   * Frontend sends the auth code; backend exchanges it for tokens
   * using the client secret, then finds or creates the user.
   */
  googleLogin: publicProcedure
    .input(
      z.object({
        code: z.string(), // Google authorization code
        role: z.enum(["client", "artist", "studio"]).optional(),
        referralArtistId: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { ENV } = require("./env");
      const { code, role, referralArtistId } = input;

      // Exchange authorization code for tokens using client secret
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: ENV.googleClientId,
          client_secret: ENV.googleClientSecret,
          redirect_uri: "postmessage", // required for popup-based auth-code flow
          grant_type: "authorization_code",
        }),
      });

      if (!tokenRes.ok) {
        const errBody = await tokenRes.text();
        console.error("[Auth] Google token exchange failed:", errBody);
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Google authentication failed",
        });
      }

      const tokens = (await tokenRes.json()) as {
        access_token: string;
        id_token?: string;
      };

      // Fetch user info using the access token
      const userInfoRes = await fetch(
        "https://www.googleapis.com/oauth2/v3/userinfo",
        {
          headers: { Authorization: `Bearer ${tokens.access_token}` },
        }
      );

      if (!userInfoRes.ok) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Failed to fetch Google user info",
        });
      }

      const googlePayload = (await userInfoRes.json()) as {
        email: string;
        name: string;
        picture?: string;
        sub: string;
      };

      if (!googlePayload.email) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "No email found in Google account",
        });
      }

      // ── Diagnostic logging ──
      console.log("[Auth/Google] OAuth payload:", {
        email: googlePayload.email,
        name: googlePayload.name,
        sub: googlePayload.sub,
      });

      // Check if user exists by email
      let user = await getUserByEmail(googlePayload.email);

      // If no match by email, try matching by Google sub (handles email alias mismatches)
      if (!user) {
        const dbInstance = await (await import("../services/core")).getDb();
        if (dbInstance) {
          const { users: usersTable } = await import("../../drizzle/schema");
          const { eq } = await import("drizzle-orm");
          const byGoogleSub = await dbInstance
            .select()
            .from(usersTable)
            .where(eq(usersTable.googleSub, googlePayload.sub))
            .limit(1);
          if (byGoogleSub.length > 0) {
            user = byGoogleSub[0];
            console.log(
              "[Auth/Google] Matched by googleSub instead of email:",
              {
                googleEmail: googlePayload.email,
                userEmail: user.email,
                userId: user.id,
              }
            );
          }
        }
      }

      let isNewUser = false;

      if (!user) {
        // Create new user
        isNewUser = true;
        const userId = `user_${randomBytes(16).toString("hex")}`;

        console.log("[Auth/Google] Creating NEW user:", {
          userId,
          email: googlePayload.email,
          role: role || "client",
        });

        user = await createUser({
          id: userId,
          email: googlePayload.email,
          name: googlePayload.name || "User",
          role: role || "client",
          loginMethod: "google",
          avatar: googlePayload.picture || undefined,
          hasCompletedOnboarding: 0,
        });

        if (!user) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Failed to create user",
          });
        }
      } else {
        // Existing user — update last signed in
        console.log("[Auth/Google] EXISTING user matched:", {
          userId: user.id,
          userEmail: user.email,
          googleEmail: googlePayload.email,
          loginMethod: user.loginMethod,
          role: user.role,
        });
        await updateUserLastSignedIn(user.id);
      }

      // Persist the Google sub on the user so future logins match even if the email changes
      try {
        const dbInstance = await (await import("../services/core")).getDb();
        if (dbInstance && googlePayload.sub) {
          const { users: usersTable } = await import("../../drizzle/schema");
          const { eq } = await import("drizzle-orm");
          await dbInstance
            .update(usersTable)
            .set({
              googleSub: googlePayload.sub,
              loginMethod: user.loginMethod === "email" ? "email" : "google",
            })
            .where(eq(usersTable.id, user.id));
        }
      } catch (e) {
        console.warn(
          "[Auth/Google] Failed to persist googleSub (column may not exist yet):",
          (e as any)?.message
        );
      }

      // Auto-connect with referring artist (creates conversation)
      if (referralArtistId && (role === "client" || user.role === "client")) {
        try {
          await createConversation({
            artistId: referralArtistId,
            clientId: user.id,
          });
        } catch (e) {
          // Non-fatal: conversation may already exist
          console.log(
            "[Auth/Google] Referral conversation creation:",
            (e as any)?.message || e
          );
        }
      }

      // Generate JWT token
      const token = generateToken({
        id: user.id,
        email: user.email as string,
      });

      return {
        user: {
          id: user.id,
          email: user.email as string,
          name: user.name,
          role: user.role,
          hasCompletedOnboarding: user.hasCompletedOnboarding,
        },
        token,
        isNewUser,
      };
    }),

  /**
   * Silently re-mint a JWT — called once per app load to create a rolling session
   */
  refreshToken: protectedProcedure.mutation(async ({ ctx }) => {
    // Developer sessions retain their original privilege and fixed expiry.
    // Never replace them with a normal 90-day token or extend their lifetime.
    if (ctx.user.role === "master_dev") {
      if (!masterDevSession(ctx.user, ctx.req.headers.authorization)) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in again to access the developer dashboard." });
      }
      return { token: ctx.req.headers.authorization!.slice(7) };
    }
    const token = generateToken({
      id: ctx.user.id,
      email: ctx.user.email || "",
    });
    return { token };
  }),

  /**
   * Claim a lead from a public booking form with a password or Google.
   * PUBLIC - uses signed leadToken for verification. The token proves the submission only: it links
   * the request to an existing client account with that account's own password, or to a new account
   * made with Google for the same verified email. Typing an address proves nothing, so a new account
   * with a password is not made here: the emailed link (claimLeadByEmailLink) is the way in. Every
   * refusal that could hint whether the address has an account uses the same words.
   */
  claimLead: publicProcedure
    .input(
      z.object({
        leadToken: z.string(),
        password: z.string().min(8).optional(),
        googleAuthCode: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const jwt = (await import("jsonwebtoken")).default;
      const JWT_SECRET = getAuthSecret();

      // 1. Verify lead token
      let payload: { leadId: number; email: string; conversationId: number };
      try {
        payload = jwt.verify(input.leadToken, JWT_SECRET) as any;
      } catch {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Invalid or expired booking token",
        });
      }

      const { getDb } = await import("../db");
      const drizzleDb = await getDb();
      if (!drizzleDb)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "DB unavailable",
        });

      const drizzleSchema = await import("../../drizzle/schema");

      // 2. Fetch lead
      const lead = await drizzleDb.query.leads.findFirst({
        where: eq(drizzleSchema.leads.id, payload.leadId),
      });
      if (!lead) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Lead not found" });
      }

      if (!Number.isInteger(payload.leadId) || typeof payload.email !== "string" ||
          lead.clientEmail.toLowerCase() !== payload.email.toLowerCase() ||
          lead.conversationId !== payload.conversationId) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Booking token does not match this request" });
      }
      const claimRefused = () =>
        new TRPCError({
          code: "UNAUTHORIZED",
          message: emailAvailable()
            ? CLAIM_LEAD_REFUSED
            : CLAIM_LEAD_REFUSED_NO_EMAIL,
        });
      // 3. Google, when that is the way chosen, is checked before anything about accounts is read,
      // so a failed exchange answers the same whether or not the address has an account.
      let googleProfile: { name?: string; picture?: string } | null = null;
      if (!input.password && input.googleAuthCode) {
        // Only a successful exchange for the same verified email may claim this request.
        const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
          method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ code: input.googleAuthCode, client_id: process.env.GOOGLE_CLIENT_ID || "", client_secret: process.env.GOOGLE_CLIENT_SECRET || "", redirect_uri: "postmessage", grant_type: "authorization_code" }),
        });
        if (!tokenRes.ok) throw new TRPCError({ code: "UNAUTHORIZED", message: "Google sign-in failed. Please try again." });
        const tokens = await tokenRes.json() as { access_token?: string };
        if (!tokens.access_token) throw new TRPCError({ code: "UNAUTHORIZED", message: "Google sign-in failed." });
        const userInfoRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { Authorization: `Bearer ${tokens.access_token}` } });
        if (!userInfoRes.ok) throw new TRPCError({ code: "UNAUTHORIZED", message: "Google identity could not be verified." });
        const gProfile = await userInfoRes.json() as { email?: string; email_verified?: boolean; name?: string; picture?: string };
        if (!gProfile.email_verified || gProfile.email?.toLowerCase() !== payload.email.toLowerCase()) throw new TRPCError({ code: "UNAUTHORIZED", message: "Use the Google account matching your booking email." });
        googleProfile = gProfile;
      }
      // 4. Check if user already exists with this email. A typed password always costs one bcrypt
      // comparison, against a hash nothing matches when there is no account or no password, so the
      // time taken does not say whether the address has an account either. The comparison is slow,
      // so it runs before the transaction; the transaction checks it was this same account.
      const seenUser = await getUserByEmail(payload.email);
      const passwordMatches = input.password
        ? await comparePassword(
            input.password,
            seenUser?.password || (await unusedHash())
          )
        : false;

      // 5. Link under the same locks, in the same order, as the emailed link (claimLeadByEmailLink):
      // the address's links, then the lead. A request the emailed link linked while Google or the
      // password check ran is seen here, and is never moved or given a second account.
      const email = payload.email.toLowerCase();
      return retryClaimOnDeadlock(() => withDatabaseTransaction(async tx => {
        await lockClaimLinks(tx, email);
        const [current] = await tx
          .select()
          .from(drizzleSchema.leads)
          .where(eq(drizzleSchema.leads.id, payload.leadId))
          .limit(1)
          .for("update");
        if (
          !current ||
          current.clientEmail.toLowerCase() !== email ||
          current.conversationId !== payload.conversationId
        )
          throw new TRPCError({ code: "UNAUTHORIZED", message: "Booking token does not match this request" });
        // a plain read after the locks: it sees an account a claim we waited for has just made
        const existingUser = await getUserByEmail(payload.email);
        if (existingUser) {
          // A public booking token proves submission, not ownership of an existing account. The
          // password must have been checked against this very account.
          if (
            existingUser.role !== "client" ||
            !existingUser.password ||
            !passwordMatches ||
            existingUser.id !== seenUser?.id
          ) {
            throw claimRefused();
          }
          // A request already followed from another account stays with it.
          if (current.clientId && current.clientId !== existingUser.id)
            throw new TRPCError({ code: "CONFLICT", message: CLAIM_LEAD_TAKEN });
          // Auto-link: update lead + conversation + consultation with existing user ID
          await linkLeadToUser(tx, current, existingUser.id);

          const authToken = generateToken({
            id: existingUser.id,
            email: existingUser.email || "",
          });
          return {
            user: {
              id: existingUser.id,
              email: existingUser.email,
              name: existingUser.name,
              role: existingUser.role,
              hasCompletedOnboarding: existingUser.hasCompletedOnboarding,
            },
            token: authToken,
            isNewUser: false,
          };
        }

        // 6. No account has this email. A password would make one for an address nobody proved, so
        // it is refused in the same words as a wrong password: the emailed link makes the account.
        if (!googleProfile) throw claimRefused();
        if (current.clientId)
          throw new TRPCError({ code: "CONFLICT", message: CLAIM_LEAD_TAKEN });

        // Create the new user with Google, populated from lead data
        const userEmail = payload.email;
        // Prefer firstName + lastName for cleaner display name
        const userName =
          googleProfile.name ||
          (current.clientFirstName && current.clientLastName
            ? `${current.clientFirstName} ${current.clientLastName}`
            : current.clientName || "Client");
        const userAvatar = googleProfile.picture || null;
        const loginMethod = "google";

        const userId = `user_${randomBytes(16).toString("hex")}`;
        // createUser joins this transaction (getDb answers with it inside one)
        const user = await createUser({
          id: userId,
          email: userEmail,
          name: userName,
          role: "client",
          loginMethod,
          hasCompletedOnboarding: 0,
          phone: current.clientPhone || undefined,
          birthday: current.clientBirthdate || undefined,
          gender: current.clientGender || undefined,
          ...(userAvatar ? { avatar: userAvatar } : {}),
        });

        if (!user) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Failed to create user",
          });
        }

        // 7. Link lead, conversation, consultation to new user
        await linkLeadToUser(tx, current, userId);

        const authToken = generateToken({ id: user.id, email: user.email || "" });

        return {
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            hasCompletedOnboarding: user.hasCompletedOnboarding,
          },
          token: authToken,
          isNewUser: true,
        };
      }));
    }),

  /**
   * Follow a signed-out request from the link emailed to the address it was sent with. Opening the
   * link proves the mailbox, as verifyMagicLink does: it signs in that address's client account, or
   * makes one with no password, and links the request to it. Single use, seven days.
   * PUBLIC, rate limited (AUTH_LIMITED_PROCEDURES).
   */
  claimLeadByEmailLink: publicProcedure
    .input(z.object({ token: z.string().max(300) }))
    .mutation(async ({ input }) => {
      const gone = () =>
        new TRPCError({ code: "UNAUTHORIZED", message: CLAIM_LINK_GONE });
      const claimId = claimTokenId(input.token);
      if (claimId === null) throw gone();
      // The nonce never changes, so a forged token is turned away before any transaction or lock.
      // Read outside the transaction on purpose: the transaction's first statement must be the
      // address's lock (see below).
      const pool = await getDb();
      if (!pool) throw new Error("Database connection failed");
      const [named] = await pool
        .select({
          id: leadClaimLinks.id,
          nonce: leadClaimLinks.nonce,
          email: leadClaimLinks.email,
        })
        .from(leadClaimLinks)
        .where(eq(leadClaimLinks.id, claimId))
        .limit(1);
      if (!named || !verifyClaimToken(input.token, named)) throw gone();
      return retryClaimOnDeadlock(() => withDatabaseTransaction(async tx => {
        const s = await import("../../drizzle/schema");
        // First, every link to this address, locked in id order: two links to one address (or this
        // link and a password or Google claim) wait for each other, so they never make two accounts.
        // This row is one of them. Being first also means the plain user read below sees an account
        // the transaction we waited for made.
        const locked = await lockClaimLinks(tx, named.email);
        const link = locked.find(row => row.id === claimId);
        const now = new Date();
        if (!link || !claimLinkUsable(input.token, link, now)) throw gone();

        const [lead] = await tx
          .select()
          .from(s.leads)
          .where(eq(s.leads.id, link.leadId))
          .limit(1)
          .for("update");
        if (!lead || lead.clientEmail.toLowerCase() !== link.email.toLowerCase())
          throw gone();

        // A plain read, never a lock: users.email has no index, so a locking read would lock every
        // account, the artists' rows every booking and payment write takes among them. Claims for
        // one address are already serialised by the link lock above.
        const [existing] = await tx
          .select()
          .from(s.users)
          .where(eq(s.users.email, link.email))
          .limit(1);
        if (existing && existing.role !== "client")
          throw new TRPCError({ code: "UNAUTHORIZED", message: CLAIM_LINK_STUDIO_EMAIL });
        if (lead.clientId && lead.clientId !== existing?.id)
          throw new TRPCError({ code: "CONFLICT", message: CLAIM_LEAD_TAKEN });

        let user = existing;
        if (!user) {
          const userId = `user_${randomBytes(16).toString("hex")}`;
          await tx.insert(s.users).values({
            id: userId,
            email: link.email,
            password: null,
            name:
              lead.clientFirstName && lead.clientLastName
                ? `${lead.clientFirstName} ${lead.clientLastName}`
                : lead.clientName || "Client",
            role: "client",
            loginMethod: "email_link",
            hasCompletedOnboarding: 0,
            phone: lead.clientPhone || null,
            birthday: lead.clientBirthdate || null,
            gender: lead.clientGender || null,
          });
          [user] = await tx
            .select()
            .from(s.users)
            .where(eq(s.users.id, userId))
            .limit(1);
          if (!user) throw new Error("The new client account could not be read back.");
        }

        await linkLeadToUser(tx, lead, user.id);
        // This link, and any other unused link to the same request, is spent.
        const usedAt = mysqlDateTime(now);
        await tx
          .update(s.leadClaimLinks)
          .set({ usedAt, usedByUserId: user.id })
          .where(
            and(
              eq(s.leadClaimLinks.leadId, link.leadId),
              eq(s.leadClaimLinks.email, link.email),
              isNull(s.leadClaimLinks.usedAt)
            )
          );
        await updateUserLastSignedIn(user.id);
        return {
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            hasCompletedOnboarding: user.hasCompletedOnboarding,
          },
          token: generateToken({ id: user.id, email: user.email || "" }),
          isNewUser: !existing,
          conversationId: lead.conversationId ?? null,
        };
      }));
    }),

  /**
   * Send the claim link for a signed-out request again. Takes the request's leadToken, keeps the
   * same 3-a-day cap per address, and always answers the same, so it says nothing about the address.
   * PUBLIC, rate limited (AUTH_LIMITED_PROCEDURES).
   */
  resendClaimLink: publicProcedure
    .input(z.object({ leadToken: z.string().max(2000) }))
    .mutation(async ({ input }) => {
      // the same for everyone, so it still says nothing about the address
      if (!emailAvailable())
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "We can't send emails right now. Your request is saved.",
        });
      const jwt = (await import("jsonwebtoken")).default;
      let payload: { leadId: number; email: string; conversationId: number };
      try {
        payload = jwt.verify(input.leadToken, getAuthSecret()) as any;
      } catch {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Invalid or expired booking token",
        });
      }
      if (!Number.isInteger(payload?.leadId) || typeof payload.email !== "string")
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Booking token does not match this request" });
      await retryClaimOnDeadlock(() => withDatabaseTransaction(async tx => {
        const s = await import("../../drizzle/schema");
        // The address's links, then the request's row: the order every claim takes them in.
        await lockClaimLinks(tx, payload.email);
        const [lead] = await tx
          .select()
          .from(s.leads)
          .where(eq(s.leads.id, payload.leadId))
          .limit(1)
          .for("update");
        if (
          !lead ||
          lead.clientEmail.toLowerCase() !== payload.email.toLowerCase() ||
          lead.conversationId !== payload.conversationId
        )
          throw new TRPCError({ code: "UNAUTHORIZED", message: "Booking token does not match this request" });
        // a request someone already follows needs no link: they sign in
        if (lead.clientId) return;
        await issueClaimLink(tx, { leadId: lead.id, email: lead.clientEmail });
      }));
      return { sent: true as const };
    }),
});
