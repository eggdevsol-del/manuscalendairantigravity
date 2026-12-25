/* What the Quote tests share: an artist on Sydney time who works Tuesday and Friday, 10 to 6, with a
   break from 1 to 2 on Tuesday, and a tRPC stand-in that records what is sent. Only for tests. */
import { vi } from "vitest";
import { instantAt } from "../scheduling";

export const ZONE = "Australia/Sydney";
export const HOURS = {
  tuesday: {
    enabled: true,
    start: "10:00",
    end: "18:00",
    breaks: [{ start: "13:00", end: "14:00" }],
  },
  wednesday: { enabled: true, type: "design", start: "10:00", end: "18:00" },
  friday: { enabled: true, start: "10:00", end: "18:00" },
};
/** Monday 2 March 2026, 9:00 am in Sydney. */
export const NOW = instantAt("2026-03-02", 540, ZONE);
export const at = (day: string, hh: number, mm = 0) =>
  instantAt(day, hh * 60 + mm, ZONE);
const sql = (t: number) =>
  new Date(t).toISOString().slice(0, 19).replace("T", " ");

export const SERVICES = [
  { name: "Flash piece", duration: 120, price: 400, sittings: 1 },
  { name: "Day session", duration: 360, price: 1200, sittings: 1 },
  { name: "Half sleeve", duration: 240, price: 800, sittings: 4 },
];

export interface QuoteMocks {
  settings: Record<string, unknown>;
  tier: string;
  lead: Record<string, unknown> | null;
  conversation: Record<string, unknown> | null;
  calendar: Record<string, unknown>[];
  plans: Record<string, unknown>[];
  clients: Record<string, unknown>[];
  leads: Record<string, unknown>[];
  /** Signed-in clients' requests (consultations.list). */
  consultations?: Record<string, unknown>[];
  updateConsultation?: ReturnType<typeof vi.fn>;
  saved: Record<string, string>;
  create: ReturnType<typeof vi.fn>;
  updateLead: ReturnType<typeof vi.fn>;
  getOrCreate: ReturnType<typeof vi.fn>;
  forget: ReturnType<typeof vi.fn>;
  check: ReturnType<typeof vi.fn>;
  invalidate: ReturnType<typeof vi.fn>;
  /** appointments.freeSlots' busy ranges: held move requests and offers the diary does not show. */
  serverBusy?: Record<string, unknown>[];
}

export function freshMocks(m: QuoteMocks) {
  m.settings = {
    timeZone: ZONE,
    workSchedule: JSON.stringify(HOURS),
    services: JSON.stringify(SERVICES),
    subscriptionTier: "free",
    depositPercentage: 30,
  };
  m.tier = "free";
  m.lead = null;
  m.conversation = {
    id: 9,
    clientId: "sam",
    otherUser: { name: "Sam Rivers" },
  };
  m.calendar = [
    // Tuesday 3 March is booked until 1
    {
      id: 1,
      startTime: sql(at("2026-03-03", 10)),
      endTime: sql(at("2026-03-03", 13)),
      status: "confirmed",
    },
  ];
  m.plans = [];
  m.clients = [];
  m.leads = [];
  m.consultations = [];
  m.updateConsultation = vi.fn().mockResolvedValue({});
  m.saved = {};
  m.create = vi.fn().mockResolvedValue({ sessionPlanId: 70, messageId: 3 });
  m.updateLead = vi.fn().mockResolvedValue({ success: true });
  m.getOrCreate = vi.fn().mockResolvedValue({ id: 31 });
  m.forget = vi.fn().mockResolvedValue({ ok: true });
  m.check = vi.fn().mockResolvedValue({ dates: [], totalCost: 0 });
  m.invalidate = vi.fn().mockResolvedValue(undefined);
  m.serverBusy = [];
}

/** The tRPC module, as vi.mock("@/lib/trpc") wants it. */
export function trpcModule(m: QuoteMocks) {
  const q = (read: (input: any) => unknown) => ({
    useQuery: (input: any, opts?: { enabled?: boolean }) => {
      const on = opts?.enabled !== false;
      return {
        data: on ? read(input) : undefined,
        isLoading: false,
        error: null,
        refetch: vi.fn(),
      };
    },
  });
  const inv = { invalidate: (...a: unknown[]) => m.invalidate(...a) };
  return {
    trpc: {
      artistSettings: { get: q(() => m.settings) },
      billing: { subscriptionStatus: q(() => ({ tier: m.tier })) },
      funnel: {
        getLead: q(() => m.lead),
        getLeads: q(() => ({ leads: m.leads, total: m.leads.length })),
      },
      consultations: { list: q(() => m.consultations ?? []) },
      conversations: {
        getById: q(() => m.conversation),
        getClients: q(() => m.clients),
      },
      appointments: { getArtistCalendar: q(() => m.calendar) },
      // appointments.freeSlots: what the server holds beyond the diary (m.serverBusy)
      useQueries: (build: (t: any) => unknown[]) =>
        build({
          appointments: {
            freeSlots: (input: any) => ({ input }),
          },
        }).map(() => ({
          data: { timeZone: ZONE, slots: [], busy: m.serverBusy ?? [] },
          dataUpdatedAt: 1,
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        })),
      sessionPlans: { getByConversation: q(() => m.plans) },
      useUtils: () => ({
        client: {
          sessionPlans: { create: { mutate: m.create } },
          funnel: { updateLeadStatus: { mutate: m.updateLead } },
          consultations: { update: { mutate: m.updateConsultation } },
          conversations: { getOrCreate: { mutate: m.getOrCreate } },
          savedDays: { forget: { mutate: m.forget } },
        },
        booking: { checkAvailability: { fetch: m.check } },
        messages: { list: inv },
        sessionPlans: inv,
        projects: { summary: inv },
        conversations: { list: inv },
        funnel: { getLeads: inv, getLead: inv },
        consultations: { list: inv },
        savedDays: { list: inv },
        appointments: { getArtistCalendar: inv },
        artistSettings: { get: inv },
        offers: { conversation: inv },
      }),
    },
  };
}

/** useSavedDays, reading the mocks. */
export function savedDaysModule(m: QuoteMocks) {
  return {
    useSavedDays: () => ({
      days: m.saved,
      get: (keys: string[]) => keys.map(k => m.saved[k]).find(Boolean) ?? null,
      save: async () => {},
      forget: async (keys: string[]) => {
        for (const k of keys) delete m.saved[k];
      },
    }),
  };
}
