import { practiceRouter } from "./practice";
import { reschedulesRouter } from "./reschedules";
import { offersRouter } from "./offers";
import { masterDevRouter } from "./masterDev";
import { waitlistRouter } from "./waitlist";
import { savedDaysRouter } from "./savedDays";
import { projectsRouter } from "./projects";
import { reconciliationRouter } from "./reconciliation";
import { router } from "../_core/trpc";
import { appointmentsRouter } from "./appointments";
import { artistSettingsRouter } from "./artistSettings";
import { authRouter } from "./auth";
import { merchantAuthRouter } from "./merchantAuth";
import { consultationsRouter } from "./consultations";
import { conversationsRouter } from "./conversations";
import { messagesRouter } from "./messages";
import { notificationTemplatesRouter } from "./notificationTemplates";
import { policiesRouter } from "./policies";
import { quickActionsRouter } from "./quickActions";
import { systemRouter } from "./system";
import { uploadRouter } from "./upload";

import { bookingRouter } from "./booking";
import { clientProfileRouter } from "./clientProfile";
import { dashboardRouter } from "./dashboard";
import { dashboardTasksRouter } from "./dashboardTasks";
import { funnelRouter } from "./funnel";
import { portfolioRouter } from "./portfolio";
import { walletRouter } from "./wallet";
import { promotionsRouter } from "./promotions";
import { pushRouter } from "./push";
import { paymentMethodSettingsRouter } from "./paymentMethodSettings";
import { formsRouter } from "./forms";
import { studiosRouter } from "./studios";
import { billingRouter } from "./billing";
import { dataImportRouter } from "./dataImport";
import { placesRouter } from "./places";
import { payoutsRouter } from "./payouts";
import { errorLogRouter } from "./errorLog";
import { storefrontRouter } from "./storefront";
import { suppliersRouter } from "./suppliers";
import { favouritesRouter } from "./favourites";
import { feedRouter } from "./feed";
import { messageTagsRouter } from "./messageTags";
import { designBriefRouter } from "./designBrief";
import { instagramRouter } from "./instagram";
import { supplierOrdersRouter } from "./supplierOrders";
import { sessionPlansRouter } from "./sessionPlans";
import { aftercareRouter } from "./aftercare";
import { safetyRouter } from "./safety";
import { shopifyConnectionRouter } from "./shopifyConnection";
import { catalogueRouter } from "./catalogue";

export const appRouter = router({
  practice: practiceRouter,
  masterDev: masterDevRouter,
  waitlist: waitlistRouter,
  savedDays: savedDaysRouter,
  projects: projectsRouter,
  reconciliation: reconciliationRouter,
  appointments: appointmentsRouter,
  reschedules: reschedulesRouter,
  artistSettings: artistSettingsRouter,
  auth: authRouter,
  merchantAuth: merchantAuthRouter,
  booking: bookingRouter,
  clientProfile: clientProfileRouter,
  consultations: consultationsRouter,
  conversations: conversationsRouter,
  dashboard: dashboardRouter,
  dashboardTasks: dashboardTasksRouter,
  errorLog: errorLogRouter,
  funnel: funnelRouter,
  messages: messagesRouter,
  notifications: notificationTemplatesRouter,
  policies: policiesRouter,
  portfolio: portfolioRouter,
  quickActions: quickActionsRouter,
  system: systemRouter,
  upload: uploadRouter,
  wallet: walletRouter,
  promotions: promotionsRouter,
  offers: offersRouter,
  push: pushRouter,
  paymentMethodSettings: paymentMethodSettingsRouter,
  forms: formsRouter,
  studios: studiosRouter,
  billing: billingRouter,
  dataImport: dataImportRouter,
  places: placesRouter,
  payouts: payoutsRouter,
  storefront: storefrontRouter,
  suppliers: suppliersRouter,
  favourites: favouritesRouter,
  feed: feedRouter,
  messageTags: messageTagsRouter,
  designBrief: designBriefRouter,
  instagram: instagramRouter,
  supplierOrders: supplierOrdersRouter,
  sessionPlans: sessionPlansRouter,
  aftercare: aftercareRouter,
  safety: safetyRouter,
  shopifyConnection: shopifyConnectionRouter,
  catalogue: catalogueRouter,
});

export type AppRouter = typeof appRouter;
