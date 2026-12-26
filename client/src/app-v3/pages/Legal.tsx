import type { ReactNode } from "react";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { DEFAULT_CANCELLATION_POLICY } from "@shared/cancellationPolicy";
import {
  BOOKING_FEE_MINIMUM,
  BOOKING_FEE_PERCENT,
  FREE_ARTIST_FEE_PERCENT,
  PRO_PRICE,
  STUDIO_PRICE,
  SUPPLIER_FEE_PERCENT,
} from "@shared/feeWords";
import { SUPPORT_EMAIL } from "@shared/support";
import { Screen, Section } from "../design/primitives";
import {
  DELETION_KEEPS,
  DELETION_REMOVES,
  DELETION_REMOVES_BY_ROLE,
  DELETION_SETTLE_FIRST,
  DELETION_WHY_KEPT,
} from "./accountDeletionWords";

/**
 * Plain-English privacy policy and terms. The wording describes what the app actually does and was
 * written by the product team, not a lawyer. Set LEGAL_REVIEWED to true once a lawyer has approved
 * the text; until then each page says it is a draft.
 *
 * Every push goes live, so visitors read this as it stands: say only what is true today, leave out what
 * is not known, and never leave a note to the owner or a lawyer in the text. Fees come from
 * shared/feeWords.ts and what deletion does from accountDeletionWords.ts.
 */
export const LEGAL_REVIEWED = false;
export const LEGAL_UPDATED = "26 December 2026";
const CONTACT = SUPPORT_EMAIL;

const Contact = () => <a href={`mailto:${CONTACT}`}>{CONTACT}</a>;
const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer">
    {children}
  </a>
);
const Items = ({ of }: { of: readonly string[] }) => (
  <ul>
    {of.map(item => (
      <li key={item}>{item}</li>
    ))}
  </ul>
);
/** The page counter loads only where both are set (lib/analytics.ts), so only then is it described. */
const countsVisits = () =>
  !!import.meta.env.VITE_ANALYTICS_ENDPOINT &&
  !!import.meta.env.VITE_ANALYTICS_WEBSITE_ID;

function LegalPage({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  // Signed-in people reach these from their settings; everyone else arrives by a public link.
  const { user } = useAuth();
  return (
    <Screen
      title={title}
      subtitle={`Last updated ${LEGAL_UPDATED}`}
      back={
        user
          ? user.role === "merchant"
            ? "/account-settings"
            : "/settings"
          : undefined
      }
      publicView={!user}
    >
      {!LEGAL_REVIEWED && (
        <p role="note" className="legal-draft">
          Draft. This document is awaiting legal review and may change before
          Tattoi’s public release.
        </p>
      )}
      <div className="legal-copy">{children}</div>
      <p className="v3-muted">
        <Link href="/privacy">Privacy Policy</Link> ·{" "}
        <Link href="/terms">Terms of Service</Link> ·{" "}
        <Link href="/delete-account">Delete your account</Link>
      </p>
    </Screen>
  );
}

export function PrivacyPolicy() {
  return (
    <LegalPage title="Privacy Policy">
      <Section title="Who we are">
        <p>
          Tattoi is a booking app for tattoo artists, their clients and tattoo
          suppliers in Australia and New Zealand. This policy covers the Tattoi
          website and apps. Write to <Contact /> with any privacy question.
        </p>
        <p>
          Artists, studios and suppliers run their own businesses. They are
          responsible for how they use your information outside Tattoi.
        </p>
      </Section>
      <Section title="What you give us">
        <ul>
          <li>
            <b>Account details:</b> your name, email and password. The password
            is scrambled, so nobody can read it. You can add your phone, photo,
            date of birth, gender, address, city, country, Instagram name and
            bio.
          </li>
          <li>
            <b>Google sign-in:</b> if you use it, your name, email, profile
            picture and Google account number.
          </li>
          <li>
            <b>Tattoo requests:</b> your idea, style, size, placement, budget,
            timing, reference photos and photos of the body area. You can send a
            request before you make an account.
          </li>
          <li>
            <b>Bookings:</b> sittings, move requests, waitlist entries,
            messages, photos and aftercare check-ins.
          </li>
          <li>
            <b>Forms:</b> your answers to consent and medical forms, and your
            signature. You can save a signature to use again.
          </li>
          <li>
            <b>Purchases:</b> orders, vouchers and event tickets, with your
            name, email, phone and delivery address.
          </li>
          <li>
            <b>Reports:</b> anything you tell us about another person.
          </li>
          <li>
            <b>Artists and suppliers:</b> business details, prices, working
            hours, portfolio, products and payout details. Artists can also save
            a BSB and account number for bank transfers.
          </li>
          <li>
            <b>Calendar links:</b> if an artist connects a private calendar
            address, we read its events to see when they are busy. Those events
            can include details about other people.
          </li>
          <li>
            <b>Supplier stores:</b> if a supplier connects a Shopify store, we
            keep its address and connection details and read its products, prices
            and stock. If they import from another online store or a file, we
            copy the product details and pictures.
          </li>
        </ul>
      </Section>
      <Section title="What we get from others">
        <ul>
          <li>
            An artist can add you as a client, import a client list, or write
            notes and tags about you, such as an allergy. You can’t see those
            notes in the app, but you can ask us about them.
          </li>
          <li>
            Stripe tells us whether payments, refunds, disputes and payouts went
            through.
          </li>
          <li>
            If an artist imports an Instagram profile, we receive its public
            posts.
          </li>
        </ul>
      </Section>
      <Section title="What we collect automatically">
        <ul>
          <li>
            Your internet address, browser or device type, error reports, and a
            record of main actions such as making a booking.
          </li>
          <li>The details needed to send alerts to a device you allow.</li>
          <li>
            Your approximate location, only if you allow it, to sort artists by
            distance. We don’t store it.
          </li>
          {countsVisits() && (
            <li>
              Page visits, counted with a tool called Umami. It records the page,
              the site you came from, and your browser, device type and country.
            </li>
          )}
        </ul>
      </Section>
      <Section title="Health information">
        <p>
          Medical forms can ask about heart conditions, epilepsy, diabetes, blood
          thinners, infections, pregnancy and allergies. This is sensitive
          information. We collect it when you fill in a form or mention it in a
          message. It helps your artist decide whether and how to tattoo you
          safely. We don’t use it for advertising.
        </p>
        <p>
          If you don’t give information a booking needs, such as your date of
          birth or a required form, the artist may not be able to tattoo you.
        </p>
      </Section>
      <Section title="Why we use it">
        <ul>
          <li>
            To run accounts, requests, bookings, forms, messages, payments and
            orders.
          </li>
          <li>To send confirmations, reminders and alerts.</li>
          <li>
            To help artists prepare for a sitting and keep the records their work
            requires.
          </li>
          <li>
            To keep Tattoi safe, fix faults, prevent fraud, and handle reports,
            refunds and disputes.
          </li>
          <li>To see which features are used, and improve them.</li>
          <li>To send offers from artists, only if you turned them on.</li>
          <li>To meet legal duties.</li>
        </ul>
        <p>
          We don’t sell your information or use it for other companies’
          advertising.
        </p>
      </Section>
      <Section title="AI features">
        <p>
          Tattoi sends some text to OpenAI, a company in the United States, for
          these things:
        </p>
        <ul>
          <li>
            <b>A summary for your artist.</b> When an artist opens a client’s
            card, we send recent text messages between them, the client’s first
            name and their latest request. The summary can mention health, skin
            or comfort notes from the messages. Only that artist sees it, and we
            don’t save it to our database.
          </li>
          <li>
            <b>Naming a tattoo project.</b> We send up to 120 recent text messages
            and the design description to get a short name, which we save.
          </li>
          <li>
            <b>Briefs and drafts for artists.</b> Older versions of the app can
            also ask for a design brief, a short summary of a conversation or
            task, or a draft message. These use messages, task details and the
            client’s name. We may save the brief and summary.
          </li>
        </ul>
        <p>
          Before we send messages, our software looks for links, email addresses,
          phone and account numbers, social names and street addresses, and takes
          them out. We don’t send account numbers used inside Tattoi to identify
          you. The software can miss things, and other details you type, such as
          a surname or a health condition, are not removed.
        </p>
        <p>
          We don’t send photos, signed forms or signatures. OpenAI may keep a
          copy for a time under its own rules. AI can be wrong, so artists must
          check anything important with you.
        </p>
      </Section>
      <Section title="Decisions made by our software">
        <ul>
          <li>
            <b>Age:</b> it uses your date of birth to stop a tattoo booking if you
            are under 18. Write to us if your date of birth is wrong.
          </li>
          <li>
            <b>Requests:</b> it can score a request from its timing, budget,
            urgency and how complete it is, to help put requests in order. It does
            not accept or refuse you. The artist decides.
          </li>
        </ul>
      </Section>
      <Section title="Who sees it">
        <ul>
          <li>
            <b>Your artist</b> sees your contact details, date of birth and other
            profile details, and your requests, messages, bookings, signed forms
            and payments with them. If they work in a studio, studio members with
            access may see booking details.
          </li>
          <li>
            <b>Everyone</b> can see an artist’s public page, including their
            portfolio, prices, open times and business location, and a supplier’s
            published store.
          </li>
          <li>
            <b>Clients who pay by bank transfer</b> see the artist’s account name,
            BSB and account number, if the artist accepts transfers. So does
            anyone who has that payment link.
          </li>
          <li>
            <b>Sellers:</b> when you buy from an artist’s shop or a supplier’s
            Tattoi store, the seller sees your name, email, phone, delivery
            address and order.
          </li>
          <li>
            <b>Suppliers listed in Supplies:</b> when an artist orders from one,
            the supplier can receive the artist’s name, email, delivery address
            and order by email.
          </li>
          <li>
            <b>Our team</b> can see information when it is needed for support,
            safety and fixing faults.
          </li>
          <li>
            <b>Banks:</b> if a payment is disputed, we can send messages, forms or
            delivery details about it to Stripe and the bank.
          </li>
          <li>
            <b>Others:</b> courts, regulators, police, insurers and advisers when
            the law requires or allows it, and a buyer if Tattoi is sold.
          </li>
        </ul>
      </Section>
      <Section title="Companies we use">
        <ul>
          <li>
            <b>Stripe:</b> card payments, plans, payouts and identity checks. We
            never see your full card number. Payout details, including bank
            details and ID, pass through our server to Stripe. When you provide
            personal data in connection with payments, Stripe receives it and
            processes it in accordance with{" "}
            <Out href="https://stripe.com/privacy">Stripe’s Privacy Policy</Out>.
          </li>
          <li>
            <b>OpenAI:</b> the AI features above.
          </li>
          <li>
            <b>Google:</b> sign-in, address search, maps and fonts. Google Maps
            features are covered by{" "}
            <Out href="https://policies.google.com/privacy">
              Google’s Privacy Policy
            </Out>
            .
          </li>
          <li>
            <b>OpenStreetMap:</b> finding an artist’s business address, and
            showing the artist map. When you open the map, OpenStreetMap receives
            your internet address and the area you look at. Marker pictures can
            come from a public service called unpkg, which then receives your
            internet address too.
          </li>
          <li>
            <b>Cloudflare:</b> storing photos and videos.
          </li>
          <li>
            <b>Railway:</b> hosting the app.
          </li>
          <li>
            <b>Resend:</b> sending emails.
          </li>
          <li>
            <b>Twilio:</b> sending text messages, when they are used.
          </li>
          <li>
            <b>Alerts:</b> OneSignal for the iPhone and Android apps, and the push
            services run by Apple, Google, Mozilla and Microsoft. An alert can
            show a name and part of a message, including on a locked screen.
          </li>
          <li>
            <b>Shopify:</b> when a supplier connects a store.
          </li>
          <li>
            <b>RapidAPI:</b> when an artist imports a public Instagram profile, we
            send the username.
          </li>
        </ul>
        <p>
          Some of these companies also use information under their own privacy
          policies.
        </p>
      </Section>
      <Section title="Information sent overseas">
        <p>
          Most of these companies are based in the United States. They can store
          or handle information there and in other countries outside Australia
          and New Zealand.
        </p>
      </Section>
      <Section title="Cookies and storage on your device">
        <p>
          We use a cookie to keep you signed in. We also store things on your
          device, such as your sign-in, colours, unfinished messages and requests,
          and baskets. Stripe and Google may set their own cookies. We don’t use
          advertising cookies. If you clear this storage you will be signed out
          and lose unfinished work.
        </p>
      </Section>
      <Section title="Photos">
        <p>
          Photos are stored at long web addresses that are hard to guess. Anyone
          who has the exact address can open the photo without signing in. Don’t
          upload a photo you wouldn’t want shared. An artist needs your
          permission to show photos of you publicly.
        </p>
      </Section>
      <Section title="Alerts and offers">
        <p>
          You can turn alerts off under Notifications in Settings, or in your
          device or browser settings. Offers from artists are off unless you turn
          them on, and offer texts include a way to stop them. We may still send messages about a booking, payment,
          order or your account.
        </p>
      </Section>
      <Section title="How long we keep it">
        <p>
          We don’t delete most information after a set time. We keep it while your
          account is open, and afterwards as described here.
        </p>
        <p>{DELETION_REMOVES}</p>
        {DELETION_REMOVES_BY_ROLE.map(line => (
          <p key={line}>{line}</p>
        ))}
        <p>We keep:</p>
        <Items of={DELETION_KEEPS} />
        <p>{DELETION_WHY_KEPT}</p>
        <p>
          Requests sent without signing in may not be linked to an account. Email
          us to ask about those. Companies such as Stripe keep their own records.
        </p>
      </Section>
      <Section title="Your choices">
        <ul>
          <li>
            <b>See and correct:</b> you can change most profile details in the
            app. A signed form can’t be edited, so ask your artist for a new one
            or write to us.
          </li>
          <li>
            <b>Download:</b> Settings gives you a file with your profile, business
            settings, bookings, conversations, messages and aftercare check-ins.
            Write to us for anything else we hold, including forms, payments,
            requests, orders and artist notes.
          </li>
          <li>
            <b>Delete:</b> open Settings, then “Your data and account”, or see{" "}
            <Link href="/delete-account">Delete your account</Link>. These must
            be settled first:
            <Items of={DELETION_SETTLE_FIRST} />
          </li>
          <li>
            <b>Say no:</b> you can stop giving health information, or turn off
            alerts and offers. An artist may be unable to go ahead without some
            information.
          </li>
        </ul>
        <p>We may check who you are before we act on a request.</p>
      </Section>
      <Section title="Security">
        <p>
          We use encrypted connections, scrambled passwords and access limits. No
          system is completely secure. If a data breach is likely to cause serious
          harm, we will tell you and the regulator as the law requires.
        </p>
      </Section>
      <Section title="Under 18s">
        <p>
          Tattoi is for adults. If you think someone under 18 has given us
          information, write to us.
        </p>
      </Section>
      <Section title="Complaints">
        <p>
          Write to <Contact /> first. If you are not satisfied, you can contact
          the{" "}
          <Out href="https://www.oaic.gov.au">
            Office of the Australian Information Commissioner
          </Out>{" "}
          or, in New Zealand, the{" "}
          <Out href="https://www.privacy.org.nz">
            Office of the Privacy Commissioner
          </Out>
          .
        </p>
      </Section>
      <Section title="If you are in New Zealand">
        <p>
          You can ask to see and correct your information under the Privacy Act
          2020. If an artist gave us your details, this policy tells you what we
          hold, why, and who receives it.
        </p>
      </Section>
      <Section title="Changes">
        <p>The date at the top shows when this policy last changed.</p>
      </Section>
    </LegalPage>
  );
}

/** Stripe asks platforms to put this agreement in their own terms, for everyone who is paid. */
function StripeTerms({ who }: { who: "artists" | "suppliers" }) {
  return (
    <p>
      Payment processing services for {who} on Tattoi are provided by Stripe and
      are subject to the{" "}
      <Out href="https://stripe.com/connect-account/legal/full">
        Stripe Connected Account Agreement
      </Out>
      , which includes the{" "}
      <Out href="https://stripe.com/legal/ssa">Stripe Terms of Service</Out>. By
      agreeing to these terms or continuing to take payments on Tattoi, you agree
      to be bound by them, as Stripe may change them from time to time. You agree
      to give Tattoi accurate and complete information about you and your
      business, and you authorise Tattoi to share it, and related transaction
      information, with Stripe. See{" "}
      <Out href="https://stripe.com/legal/acquirer-disclosure">
        Stripe’s acquirer disclosure
      </Out>
      .
    </p>
  );
}

export function TermsOfService() {
  return (
    <LegalPage title="Terms of Service">
      <Section title="These terms">
        <p>
          These terms are an agreement between you and Tattoi. They apply when you
          use the Tattoi website or apps. Our{" "}
          <Link href="/privacy">Privacy Policy</Link> explains how we handle
          information.
        </p>
        <p>
          Nothing in these terms limits rights you have under the Australian
          Consumer Law, New Zealand’s Consumer Guarantees Act and Fair Trading
          Act, or any other law that can’t be excluded.
        </p>
      </Section>
      <Section title="What Tattoi does">
        <p>
          Tattoi gives artists tools for requests, bookings, forms, messages,
          payments and supplies, and lets clients find and book them. The artist
          provides your tattoo and is responsible for it. When you book, your
          agreement for the tattoo is with the artist or their studio, not with
          Tattoi. We are responsible for the Tattoi service itself.
        </p>
        <p>
          We don’t check artists’ licences, qualifications or work. Ask your
          artist if you want proof.
        </p>
      </Section>
      <Section title="Your account">
        <ul>
          <li>You must be 18 or older.</li>
          <li>
            Give true details, keep your sign-in private, and tell us if someone
            else uses your account.
          </li>
          <li>
            We use the date of birth given for a tattoo booking to stop bookings
            by anyone under 18. An artist can also ask for ID.
          </li>
        </ul>
      </Section>
      <Section title="Prices and fees">
        <ul>
          <li>
            <b>Booking fee:</b> {BOOKING_FEE_PERCENT} of each card payment, with a
            minimum of A{BOOKING_FEE_MINIMUM}, or NZ{BOOKING_FEE_MINIMUM} when a
            shop charges in New Zealand dollars. The person paying pays it on top
            of the price. The total is shown before you pay.
          </li>
          <li>
            The same fee is added when you buy a voucher, a shop item, supplies or
            an event ticket.
          </li>
          <li>
            Cash and bank transfers made directly to an artist carry no Booking
            fee.
          </li>
          <li>
            <b>Artist fee:</b> artists on the Free plan pay{" "}
            {FREE_ARTIST_FEE_PERCENT} of the price before the Booking fee. Pro and
            Studio artists pay no Artist fee.
          </li>
          <li>
            <b>Supplier fee:</b> suppliers pay {SUPPLIER_FEE_PERCENT} of each sale
            in their own Tattoi store.
          </li>
        </ul>
        <p>
          Prices are in Australian dollars unless another currency is shown.
        </p>
      </Section>
      <Section title="Paying">
        <p>
          Stripe handles card payments. You allow Stripe to charge the amount
          shown. Tattoi never sees your full card number. If you pay by cash or
          bank transfer, you pay the artist directly, and we can’t refund that
          payment.
        </p>
      </Section>
      <Section title="Deposits and cancellations">
        <p>
          A deposit comes off the price of the sitting. Each artist can write
          their own cancellation policy. When they have not, the standard policy
          applies: “{DEFAULT_CANCELLATION_POLICY}” The policy is shown to the
          client before they pay.
        </p>
        <p>
          Your rights under consumer law still apply. If the artist cancels or
          can’t do the work, you may be entitled to a refund whatever the policy
          says.
        </p>
        <p>
          To cancel, message your artist. If your artist cancels, they can cancel
          and refund in the app.
        </p>
      </Section>
      <Section title="Moving a sitting">
        <p>
          You can ask to move a sitting in the app, up to the notice period your
          artist sets. It is 72 hours unless they choose another. The sitting
          stays where it is until the artist agrees.
        </p>
      </Section>
      <Section title="If you don’t come">
        <p>
          An artist can mark a sitting as a no-show after it was due to start.
          What you have paid is then kept, and nothing is refunded automatically.
          Message your artist if something went wrong. Your rights under consumer
          law still apply.
        </p>
      </Section>
      <Section title="Refunds">
        <p>
          The artist or seller decides refunds under their policy, but must give
          any refund the law requires. When a card payment is refunded in full,
          the Booking fee is refunded too. When one cancelled sitting is refunded,
          its share of the Booking fee is included.
        </p>
        <p>
          Refunds go back to the card used and usually take 5 to 10 business days.
          If someone else takes your time while you are paying, your deposit is
          refunded in full. If you and the artist or seller can’t agree, write to
          us. We can help you talk, but we don’t decide who is right.
        </p>
      </Section>
      <Section title="Holding a time">
        <ul>
          <li>Book now holds a time for 15 minutes while you pay.</li>
          <li>
            A quote holds a time only if it says so, and only until the time
            shown.
          </li>
          <li>
            Joining a waitlist doesn’t hold a time or promise you an offer.
          </li>
          <li>
            A last-minute offer can go to several people. The first to accept, and
            pay if asked, gets it. It ends at the time shown.
          </li>
        </ul>
      </Section>
      <Section title="Vouchers and discounts">
        <p>
          Where an artist sells gift vouchers, a voucher you buy lasts at least 3
          years or does not expire. Any expiry date is shown on it. You can use it
          only with the artist who issued it. It is not cash. There is no fee for
          holding it.
        </p>
        <p>
          Free discounts are different. They have no cash value and can end
          sooner, as shown.
        </p>
      </Section>
      <Section title="Shops and events">
        <p>
          When you buy an item or ticket from an artist, or an item from a
          supplier’s own Tattoi store, that artist or supplier is the seller. They
          are responsible for supplying it, for delivery, and for refunds the law
          requires. Delivery is charged for each item unless the shop says it is
          free, and is shown before you pay.
        </p>
      </Section>
      <Section title="For artists: your responsibilities">
        <ul>
          <li>
            Hold the licences and insurance your work needs, and follow health and
            hygiene rules.
          </li>
          <li>
            Check your clients’ age and that they are well enough to be tattooed,
            and keep the records the law requires.
          </li>
          <li>Describe your work, prices and times truthfully.</li>
          <li>Honour consumer law, whatever your policy says.</li>
          <li>
            Add or import another person’s details only if you are allowed to and
            have told them.
          </li>
          <li>
            Keep client information private and use it only for your work with
            them. Show a client’s photos only with their permission.
          </li>
        </ul>
      </Section>
      <Section title="For artists: payments and payouts">
        <StripeTerms who="artists" />
        <p>
          Payouts go to the bank account you give Stripe. Stripe can delay or stop
          them, for example to check your identity. You are responsible for your
          own tax.
        </p>
      </Section>
      <Section title="For artists: plans">
        <p>
          Free has no monthly charge. Pro is A{PRO_PRICE} a month. Studio is A
          {STUDIO_PRICE} a month for up to 10 active artists, including the owner.
          Paid plans renew each month until you cancel. Cancelling in Tattoi takes
          effect at the end of the month you have paid for. We don’t refund part
          months unless the law requires it.
        </p>
      </Section>
      <Section title="For artists: buying supplies">
        <p>
          On the Supplies page you can order from suppliers listed in Tattoi. The
          products, delivery and fee are shown before you pay. You pay Tattoi, and
          the supplier sends the goods. Stock and delivery times come from the
          supplier and can change.
        </p>
        <p>
          Check your order in Supplies to see whether the supplier has it. If
          something is wrong, contact the supplier and write to us at <Contact />.
          You can’t refund these orders yourself in the app.
        </p>
      </Section>
      <Section title="For suppliers">
        <ul>
          <li>
            Own or be allowed to sell what you list, describe it truthfully, and
            keep prices, delivery and stock up to date.
          </li>
          <li>Send paid orders promptly and meet consumer law.</li>
          <li>Use a buyer’s details only for their order.</li>
          <li>
            Connect or import a store only if you are allowed to. You let us read
            its products, prices and stock. We may ask you to prove a store is
            yours before we copy its products.
          </li>
          <li>
            If Shopify shows less stock than Tattoi, we can lower the count in
            Tattoi to match. We don’t raise it unless you choose to. Both shops
            can still sell the last item at the same time, so check your stock.
          </li>
          <li>
            Orders placed in Tattoi are managed in Tattoi. They are not sent to
            your Shopify store.
          </li>
        </ul>
        <p>
          The Supplier fee is {SUPPLIER_FEE_PERCENT} of each sale made in your own
          Tattoi store, worked out on products plus delivery. It comes out before
          the money reaches your Stripe account. The buyer also pays the{" "}
          {BOOKING_FEE_PERCENT} Booking fee (minimum {BOOKING_FEE_MINIMUM}) on
          top.
        </p>
        <StripeTerms who="suppliers" />
      </Section>
      <Section title="Card payment disputes: artists and suppliers">
        <p>
          A customer can ask their bank to reverse a card payment. If that
          happens, write to <Contact /> as soon as you can with anything that
          supports your side, such as messages, forms or proof of delivery. You
          can’t send evidence to the bank from the app. Only Tattoi can answer the
          bank, through Stripe.
        </p>
        <p>
          While a dispute is open we take nothing from you, and your share shows
          as held. If the bank decides for the customer, your share of that
          payment is taken back from your Stripe balance, or from your earnings in
          Tattoi for older payments that did not go to a Stripe account. If your
          balance is too low, we try again until it is recovered.
        </p>
        <p>
          We don’t charge you Stripe’s dispute fee. Tattoi’s own fees on that
          payment are not returned to you. If the decision is later reversed, we
          return what was taken. This applies to disputes closed on or after 25
          December 2026.
        </p>
      </Section>
      <Section title="AI summaries and suggestions">
        <p>
          Some text is written by AI, such as an artist’s summary of a
          conversation. It can be wrong or incomplete. Artists must read the
          messages and forms themselves, and ask the client, before relying on it
          for health, safety, price or design.
        </p>
      </Section>
      <Section title="Maps">
        <p>
          Tattoi includes Google Maps features. Using them is subject to{" "}
          <Out href="https://maps.google.com/help/terms_maps/">
            Google’s Maps terms
          </Out>{" "}
          and{" "}
          <Out href="https://policies.google.com/privacy">Privacy Policy</Out>.
        </p>
      </Section>
      <Section title="Your content">
        <p>
          You keep ownership of what you upload. You let us store, copy, resize
          and show it only as needed to run Tattoi, including showing an artist’s
          public page. Upload only what you have the right to use. This includes
          tattoo designs, photos of other people and posts from Instagram.
        </p>
      </Section>
      <Section title="What is not allowed">
        <p>
          Don’t harass, threaten or discriminate against anyone. Don’t send sexual
          or explicit content without consent, or anything harmful involving a
          person under 18. Don’t post hateful or illegal content, pretend to be
          someone else, run scams, send spam, copy another person’s work without
          permission, try to get around the age check, misuse someone’s
          information, take payments that are not for genuine bookings or orders,
          or interfere with Tattoi.
        </p>
      </Section>
      <Section title="Safety, reporting and blocking">
        <ul>
          <li>
            <b>Report:</b> you can report a person or conversation from the menu
            at the top of any message thread, report a single message or photo
            from the “Report” link beneath it, and report an artist’s public
            profile from that profile.
          </li>
          <li>
            <b>Block:</b> you can block anyone you are messaging from the same
            menu. They can no longer message you, and their messages and photos
            are hidden from you. Blocking does not cancel existing bookings or
            payments.
          </li>
          <li>
            <b>What we do:</b> we review reports. We can remove content, limit an
            account or contact the authorities.
          </li>
        </ul>
        <p>
          You can also write to us at <Contact />. In an emergency call 000 in
          Australia or 111 in New Zealand.
        </p>
      </Section>
      <Section title="Closing an account">
        <p>
          You can <Link href="/delete-account">delete your account</Link> once open
          bookings, payments and orders are settled. We can limit or close an
          account that seriously or repeatedly breaks these terms, creates a
          safety or legal risk, or that the law requires us to close. We will tell
          you why and give you a chance to respond, unless that would be unsafe or
          unlawful. Closing an account does not cancel money owed, refunds due or
          your legal rights.
        </p>
      </Section>
      <Section title="Our responsibility">
        <p>
          We will provide Tattoi with due care and skill. We can’t promise it will
          never be interrupted or free of faults. We are not responsible for the
          tattoo, an artist’s conduct or a supplier’s goods, except to the extent
          we caused the loss or the law makes us responsible. Neither of us is
          responsible for loss the other could reasonably have avoided.
        </p>
      </Section>
      <Section title="Problems and complaints">
        <p>
          Write to <Contact /> and we will try to fix the problem fairly. You can
          also contact the ACCC or your state fair trading office or, in New
          Zealand, Consumer Protection or the Disputes Tribunal.
        </p>
      </Section>
      <Section title="Changes and the law that applies">
        <p>
          We can change these terms for a good reason, such as a new feature, a
          change in the law or a safety need. The date at the top shows when they
          last changed. A change does not affect payments already made. If you
          don’t agree with a change, you can close your account.
        </p>
        <p>
          These terms are governed by the laws of Queensland, Australia. If you
          are a consumer somewhere else in Australia or in New Zealand, you keep
          the protection of your local law and can use your local courts and
          tribunals.
        </p>
      </Section>
      <Section title="App stores">
        <p>
          If you use our iPhone or Android app, Apple or Google is not responsible
          for Tattoi or for these terms.
        </p>
      </Section>
    </LegalPage>
  );
}

/** The consent line shown where an account is created. */
export function LegalConsent() {
  return (
    <>
      I agree to the{" "}
      <a href="/terms" target="_blank" rel="noreferrer">
        Terms of Service
      </a>{" "}
      and{" "}
      <a href="/privacy" target="_blank" rel="noreferrer">
        Privacy Policy
      </a>
      .
    </>
  );
}
