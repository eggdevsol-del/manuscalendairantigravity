import { router, protectedProcedure } from "../_core/trpc";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  INVALID_UPLOAD_TYPE,
  MediaService,
  MediaUploadError,
} from "../services/media.service";
import { generateObjectKey, getPresignedUploadUrl } from "../lib/r2";

// A folder is one plain path segment: letters, digits, "-" and "_".
const folderName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/, "Choose a simple folder name.");

/** Refusals from the media checks reach the person as BAD_REQUEST. */
function badRequest(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof MediaUploadError)
    throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
  throw error;
}

export const uploadRouter = router({
  /**
   * Get a presigned URL for direct client-to-R2 upload.
   * Client uploads the file directly to R2 via HTTP PUT,
   * bypassing the server for the actual file bytes.
   */
  getUploadUrl: protectedProcedure
    .input(
      z.object({
        filename: z.string().max(255),
        contentType: z.string().max(255),
        folder: folderName.default("uploads"),
      })
    )
    .mutation(async ({ input }) => {
      // Images and videos only, never SVG. The signed type is the bare
      // checked one, so the stored Content-Type is exactly what was allowed.
      const contentType = MediaService.normaliseType(input.contentType);
      if (!contentType) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: INVALID_UPLOAD_TYPE,
        });
      }

      // Generate a unique key and get presigned URL
      const key = generateObjectKey(input.folder, input.filename);
      const { uploadUrl, publicUrl } = await getPresignedUploadUrl(
        key,
        contentType
      );

      return { uploadUrl, publicUrl, key };
    }),

  /**
   * Legacy: Upload image via base64 through the server.
   * Kept for backward compatibility — new code should use getUploadUrl.
   */
  uploadImage: protectedProcedure
    .input(
      z.object({
        fileData: z.string().optional(), // Base64 string (legacy)
        fileName: z.string().optional(),
        contentType: z.string().optional(),
        // New format
        base64: z.string().optional(), // Full base64 data URL
        filename: z.string().optional(),
        folder: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      // Support both old and new format
      let fileData = input.fileData || input.base64 || "";
      let fileName = input.fileName || input.filename || "upload.png";
      let contentType = input.contentType;

      // Extract content type from base64 data URL if present
      if (fileData.startsWith("data:")) {
        const match = fileData.match(/^data:([^;]+);base64,/);
        if (match) {
          contentType = match[1];
          fileData = fileData.replace(/^data:[^;]+;base64,/, "");
        }
      }

      // Default content type
      if (!contentType) {
        contentType = "image/png";
      }

      // Validate type: images and videos only, never SVG.
      const storedType = MediaService.normaliseType(contentType);
      if (!storedType) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: INVALID_UPLOAD_TYPE,
        });
      }

      // Add folder prefix to filename if specified
      if (input.folder) {
        fileName = `${input.folder}/${Date.now()}-${fileName}`;
      }

      // Save file (now uploads to R2)
      const url = await MediaService.saveBase64(
        fileData,
        fileName,
        storedType
      ).catch(badRequest);

      return {
        url,
        success: true,
      };
    }),
});
