import Link from "next/link";
import LegalPage, { LegalContact } from "@/components/legal/LegalPage";
import { BILLING } from "@/shared/billing/plans";

const INR = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const AUTO_DEBIT_LIMIT = INR.format(BILLING.rbiAutoDebitLimitPaise / 100);
const GST_PERCENT = Math.round(BILLING.gstRate * 100);

export const metadata = {
  title: "Terms of Service | Perceev",
  description: "Terms for using the Perceev website and customer workspace, including paid plans, credits and payments.",
  alternates: {
    canonical: "/terms",
  },
};

export default function TermsPage() {
  return (
    <LegalPage eyebrow="TERMS" title="Terms of Service">
      <p>
        These terms cover your access to the Perceev website and customer workspace. By using
        Perceev, you agree to use it lawfully and to follow these terms. If you use Perceev for a
        company, you confirm that you are allowed to act for that company.
      </p>

      <h2>Your account and workspace</h2>
      <p>
        Keep your sign-in details secure and make sure information you add to a workspace is
        accurate. Workspace owners are responsible for inviting the right people and choosing
        the Google Search Console property that belongs to their organization. Each customer
        must connect their own Google account and must have permission to authorize the selected
        property.
      </p>

      <h2>Connected services and customer content</h2>
      <p>
        If you connect Google Search Console, you authorize Perceev to read the selected property
        using the read-only permission described in our <Link href="/privacy">Privacy Policy</Link>.
        You can disconnect it from your workspace or revoke access through Google. You retain
        responsibility for content, domains, and other materials you submit to Perceev, including
        ensuring that you have the rights needed to use them.
      </p>

      <h2>Reports and generated content</h2>
      <p>
        Perceev reports and AI-generated content are provided to help you analyze and improve
        your work. Search visibility and answer-engine results can change, and generated content
        may be incomplete or incorrect. Review outputs and verify important decisions before
        relying on them or publishing them.
      </p>

      {/* Billing terms added for the F30 plans-and-credits launch.
          Needs owner/legal review before it is relied on. */}
      <h2 id="plans-and-payments">Plans, credits and payments</h2>
      <p>
        A paid plan covers a number of brands and a monthly allowance of credits. Each brand on
        the plan gets a weekly scan of up to {BILLING.questionsPerBrand} questions. Credits pay
        for everything else, such as research, extra questions and extra scans; the price of an
        action in credits is shown before you start it. You can also buy credit packs. The price
        of a plan or pack is shown before you pay. Prices in Indian rupees include{" "}
        {GST_PERCENT}% GST; plans in US dollars are charged to an international card.
      </p>
      <p>
        Payments are processed by Razorpay by card, UPI or bank mandate (e-mandate), under
        Razorpay’s own terms. Razorpay issues GST invoices for payments in Indian rupees. Card
        details are handled by Razorpay and are not stored by Perceev.
      </p>

      <h2 id="renewals">Renewals, changes and cancellation</h2>
      <p>
        Monthly plans renew automatically at the end of each billing period and are charged to
        the payment method you authorised, until you cancel. Annual plans, and plans in Indian
        rupees above {AUTO_DEBIT_LIMIT} a month (where RBI rules require your approval for each
        auto-debit), are renewed by a payment link we email before the period ends. If an
        automatic renewal payment fails, Razorpay retries it and your plan keeps working in the
        meantime. If the retries fail, or a payment link is still unpaid{" "}
        {BILLING.invoiceGraceDays} days after the period ends, paid actions and included scans
        are paused until the payment is made.
      </p>
      <p>
        An upgrade takes effect straight away, and you pay a prorated amount for the rest of the
        current period. A downgrade takes effect at your next renewal. If you cancel, your plan
        stays active until the end of the current billing period and is not renewed; you are not
        charged again.
      </p>

      <h2 id="credits">Credits</h2>
      <p>
        Credits from your plan are added each month and expire at the end of that month’s
        period; unused plan credits do not carry over, and remaining plan credits expire when a
        cancelled plan ends. Credits from a credit pack expire {BILLING.topupExpiryMonths} months
        after purchase. When you start an action we reserve its credits; if the action fails,
        unused credits are returned. Credits have no cash value and cannot be transferred or
        exchanged for money.
      </p>

      <h2 id="refunds">Refunds</h2>
      <p>
        If you believe you were charged in error, or want to ask about a refund, email{" "}
        <LegalContact /> with the payment details. We review refund requests case by case; an
        approved refund is paid back through Razorpay.
      </p>

      <h2>Use of the service</h2>
      <p>
        Do not use Perceev to break the law, access another customer’s workspace, interfere with
        the service, or misuse connected accounts. We may restrict access when needed to protect
        customers, comply with law, or address misuse.
      </p>

      <h2>Availability and changes</h2>
      <p>
        We work to keep Perceev available and secure, but do not promise uninterrupted service.
        Features may change as the product develops. We may update these terms; continued use
        after an update means you accept the revised terms.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about these terms? Email <LegalContact />.
      </p>
    </LegalPage>
  );
}
