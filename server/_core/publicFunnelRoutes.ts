/**
 * Public Funnel API Routes
 *
 * These routes are public (no authentication required) and handle
 * the consultation funnel for prospective clients.
 */

import { Express } from "express";
import { getDb } from "../db";
import * as schema from "../../drizzle/schema";
import { eq, and } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  calendarDateInTimeZone,
  isAdult,
  parseDateOfBirth,
  UNDERAGE_MESSAGE,
} from "../../shared/age";
import {
  REQUESTS_PAUSED,
  takingRequests,
} from "../services/bookingRequestsOpen";
import {
  checkRequestPhotos,
  REQUEST_PHOTOS_MESSAGE,
} from "../services/requestPhotos";

const CONSENT_MESSAGE =
  "Please agree to the Terms of Service and Privacy Policy to send your request.";

/** A list of photo URLs as sent: missing means none, anything else is refused. */
function photoList(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  return value.every(item => typeof item === "string") ? value : null;
}

// Helper to format date for MySQL
function formatDateForMySQL(date: Date): string {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

export function registerPublicFunnelRoutes(app: Express) {
  console.log("[PublicFunnel] Registering public funnel routes...");

  /**
   * GET /api/public/artist/:slug - retired. It returned every stored service with its price, hidden
   * ones included. The public page reads feed.getPublicArtistProfile, which honours the artist's
   * choices, so this answers without reading anything.
   */
  app.get("/api/public/artist/:slug", (_req, res) => {
    res.status(410).json({ error: "This address is no longer available" });
  });

  /**
   * POST /api/public/funnel/submit
   * Submit funnel data and create lead
   *
   * Unauthenticated: the caller has not proved they own the email they typed.
   * So this never reads, creates, changes or links a users row (the lead keeps
   * the typed details and stays unlinked until the person signs in), never
   * edits a lead from an earlier submission, and never logs or returns
   * personal details.
   */
  app.post("/api/public/funnel/submit", async (req, res) => {
    let loggedArtistId = "unknown";
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const { sessionId, intent, contact, budget, availability } = body;
      let { style, bodyPlacement } = body;
      const artistId: unknown = body.artistId;

      if (
        typeof artistId !== "string" ||
        !artistId ||
        artistId.length > 64 ||
        typeof sessionId !== "string" ||
        !sessionId ||
        sessionId.length > 64
      ) {
        return res.status(400).json({ error: "Missing required fields" });
      }
      if (body.acceptedTerms !== true) {
        return res.status(400).json({ error: CONSENT_MESSAGE });
      }
      const sentReferences = photoList(style?.referenceImages);
      const sentPlacements = photoList(bodyPlacement?.placementImages);
      if (!sentReferences || !sentPlacements) {
        return res.status(400).json({ error: REQUEST_PHOTOS_MESSAGE });
      }
      const born = parseDateOfBirth(contact?.birthdate);
      if (!born) {
        return res.status(400).json({ error: UNDERAGE_MESSAGE });
      }
      const text = (value: unknown, max: number) =>
        typeof value === "string" && value.trim()
          ? value.trim().slice(0, max)
          : null;
      const email = text(contact?.email, 320)?.toLowerCase() ?? null;
      const firstName = text(contact?.firstName, 100);
      const lastName = text(contact?.lastName, 100);
      const clientName =
        firstName && lastName
          ? `${firstName} ${lastName}`
          : (text(contact?.name, 255) ?? "");
      const phone = text(contact?.phone, 20);
      const birthdate = `${born.year}-${String(born.month).padStart(2, "0")}-${String(born.day).padStart(2, "0")}`;

      const db = await getDb();
      if (!db) {
        console.error(
          `[PublicFunnel] POST /api/public/funnel/submit - Database connection failed`
        );
        return res.status(500).json({ error: "Database connection failed" });
      }

      // Requests can only be sent to a real artist, checked before any write.
      const artist = await db.query.users.findFirst({
        where: eq(schema.users.id, artistId),
      });
      if (!artist || !["artist", "admin"].includes(artist.role)) {
        return res.status(400).json({
          error: "This artist is not available for booking requests.",
        });
      }
      loggedArtistId = artist.id;
      const settings = await db.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, artist.id),
      });
      if (!isAdult(birthdate, calendarDateInTimeZone(settings?.timeZone))) {
        return res.status(400).json({ error: UNDERAGE_MESSAGE });
      }
      // A paused booking page takes no new request: nothing below is written.
      if (!takingRequests(settings)) {
        return res
          .status(409)
          .json({ error: REQUESTS_PAUSED, code: "requests_paused" });
      }
      // At most 10 photos, each from our media host or the artist's own
      // work, checked before any session or lead is written.
      let photos: { referenceUrls: string[]; placementUrls: string[] };
      try {
        photos = await checkRequestPhotos(
          db,
          artist.id,
          sentReferences,
          sentPlacements
        );
      } catch (error) {
        if (error instanceof TRPCError && error.code === "BAD_REQUEST") {
          return res.status(400).json({ error: error.message });
        }
        throw error;
      }
      if (style && typeof style === "object") {
        style = { ...style, referenceImages: photos.referenceUrls };
      }
      if (bodyPlacement && typeof bodyPlacement === "object") {
        bodyPlacement = {
          ...bodyPlacement,
          placementImages: photos.placementUrls,
        };
      }

      const now = new Date();
      const nowFormatted = formatDateForMySQL(now);

      // Create or update funnel session
      const existingSession = await db.query.funnelSessions.findFirst({
        where: eq(schema.funnelSessions.id, sessionId),
      });

      const stepData = JSON.stringify({
        intent,
        contact,
        style,
        bodyPlacement,
        budget,
        availability,
      });

      if (existingSession) {
        // A session id belongs to the artist it was started for.
        if (existingSession.artistId !== artistId) {
          return res.status(400).json({ error: "Missing required fields" });
        }
        await db
          .update(schema.funnelSessions)
          .set({
            stepData,
            currentStep: "success",
            completed: 1,
            completedAt: nowFormatted,
            lastActivityAt: nowFormatted,
          })
          .where(eq(schema.funnelSessions.id, sessionId));
      } else {
        await db.insert(schema.funnelSessions).values({
          id: sessionId,
          artistId,
          stepData,
          currentStep: "success",
          completed: 1,
          startedAt: nowFormatted,
          completedAt: nowFormatted,
          createdAt: nowFormatted,
        });
      }

      // Create lead if contact info provided
      let leadId: number | null = null;

      if (clientName && email) {
        // Combine reference images and body placement images
        const allReferenceImages = [...photos.referenceUrls];
        const bodyPlacementImagesArray = photos.placementUrls;

        // Only a resend of this same session may update a lead. Matching on
        // the typed email alone would let a stranger replace someone's request.
        const existingLead = await db.query.leads.findFirst({
          where: and(
            eq(schema.leads.artistId, artistId),
            eq(schema.leads.clientEmail, email),
            eq(schema.leads.funnelSessionId, sessionId)
          ),
        });

        // Build lead data with expanded contact fields
        const leadData = {
          clientName,
          clientEmail: email,
          clientPhone: phone,
          clientFirstName: firstName,
          clientLastName: lastName,
          clientBirthdate: birthdate,
          projectType: intent?.projectType || null,
          projectDescription: intent?.projectDescription || null,
          stylePreferences: style?.stylePreferences
            ? JSON.stringify(style.stylePreferences)
            : null,
          referenceImages:
            allReferenceImages.length > 0
              ? JSON.stringify(allReferenceImages)
              : null,
          bodyPlacementImages:
            bodyPlacementImagesArray.length > 0
              ? JSON.stringify(bodyPlacementImagesArray)
              : null,
          placement: budget?.placement || null,
          estimatedSize: budget?.estimatedSize || null,
          budgetMin: budget?.budgetMin || null,
          budgetMax: budget?.budgetMax || null,
          budgetLabel: budget?.budgetLabel || null,
          preferredTimeframe: availability?.preferredTimeframe || null,
          preferredMonths: availability?.preferredMonths
            ? JSON.stringify(availability.preferredMonths)
            : null,
          urgency: availability?.urgency || "flexible",
          funnelSessionId: sessionId,
          updatedAt: nowFormatted,
          lastActivityAt: nowFormatted,
        };

        if (existingLead) {
          await db
            .update(schema.leads)
            .set(leadData)
            .where(eq(schema.leads.id, existingLead.id));

          leadId = existingLead.id;
        } else {
          const [newLead] = await db.insert(schema.leads).values({
            artistId,
            source: "funnel",
            status: "new",
            ...leadData,
            createdAt: nowFormatted,
          });

          leadId = newLead.insertId;
        }

        // Update funnel session with lead ID
        if (leadId) {
          await db
            .update(schema.funnelSessions)
            .set({ leadId })
            .where(eq(schema.funnelSessions.id, sessionId));
        }
      }

      console.log(
        `[PublicFunnel] POST /api/public/funnel/submit - Saved artistId=${loggedArtistId} leadId=${leadId}`
      );

      // Same shape whether or not the email already had an account.
      res.json({ success: true, leadId });
    } catch (error) {
      // Database errors can carry the submitted values, so only the error
      // class and code are logged.
      console.error(
        `[PublicFunnel] POST /api/public/funnel/submit - Failed artistId=${loggedArtistId} error=${error instanceof Error ? error.name : "unknown"} code=${String((error as { code?: unknown } | null)?.code ?? "none")}`
      );
      res.status(500).json({ error: "Failed to submit funnel" });
    }
  });

  console.log("[PublicFunnel] Public funnel routes registered successfully");
}
