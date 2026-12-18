/**
 * Repeat-purchase suggestions, never automatic orders or an inventory prediction.
 *
 * supplierRecommendations(orders, now, extras?) lives in shared/reorderDue.ts so practice gives the same
 * answer as the server: with cover hours (the artist's usual order, or learned from the chair hours
 * booked between two or more paid orders) the due date walks the sittings booked (basis 'chair_hours');
 * otherwise it is the median gap between paid orders (basis 'interval'). One paid order and no cover
 * hours still gives no suggestion.
 */
export {
  supplierRecommendations,
  oldestRelevantOrderAt,
  learnCoverHours,
  reorderDue,
  type RecommendationExtras,
  type RecommendationOrder,
  type ReorderRecommendation,
  type ReorderSitting,
  type ReorderBasis,
} from "../../shared/reorderDue";
