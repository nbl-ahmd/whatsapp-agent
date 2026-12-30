import Link from "next/link";
import { ContactEmail, Updated } from "@/components/Contact";
import { OPERATOR } from "@/config/operator";

export const metadata = {
  title: "Terms of use",
  description: "The terms for using WhatsApp Agent.",
};

export default function TermsPage() {
  return (
    <>
      <h1>Terms of use</h1>
      <Updated />
      <p>
        These terms are an agreement between you and {OPERATOR.name}, who runs {OPERATOR.product} (&quot;we&quot;). By
        creating an account you accept them. If you do so for a business, you confirm that you may act for it.
      </p>

      <h2>The service</h2>
      <p>
        {OPERATOR.product} lets you answer customers on WhatsApp and Instagram, by hand, with fixed replies or with AI.
        It is an early version: features may change, and it may sometimes be unavailable. We are independent of Meta.
        WhatsApp and Instagram are trademarks of Meta.
      </p>

      <h2>Your account</h2>
      <ul>
        <li>You must be at least 18 and give correct details.</li>
        <li>Keep your password and keys private. You are responsible for what your team does in your account.</li>
        <li>Tell us quickly if someone else may have access.</li>
      </ul>

      <h2>Your own keys</h2>
      <p>
        When you connect your own Meta app or AI provider, their terms and charges are between you and them. If AI is included in your account, we provide it through our own AI provider and choose the model. You
        confirm that you may use the accounts and keys you connect.
      </p>

      <h2>What you must do</h2>
      <ul>
        <li>Follow the rules of WhatsApp, Instagram and your AI provider, and the laws that apply to you.</li>
        <li>Get people&apos;s permission before you send them offers, and stop when they ask.</li>
        <li>Tell your customers how you use their data, including that AI may reply.</li>
        <li>Check what your automatic replies say. AI can be wrong.</li>
      </ul>

      <h2>What you must not do</h2>
      <ul>
        <li>Send spam, scams, or illegal or abusive content.</li>
        <li>Sell medicines, medical products or anything else WhatsApp&apos;s commerce rules forbid.</li>
        <li>Use AI replies for medical, legal or emergency advice.</li>
        <li>Try to reach other customers&apos; data, or break or overload the service.</li>
      </ul>

      <h2>Your data</h2>
      <p>
        Your content stays yours. You let us process it to run the service, as the{" "}
        <Link href="/privacy">privacy policy</Link> describes. For your customers&apos; data, we act on your
        instructions.
      </p>

      <h2>Price</h2>
      <p>
        An account has a price only if we have agreed one with you. We tell you the price, what it covers and for how
        long before you pay, and your account shows what you have paid. We do not take money from you automatically.
      </p>

      <h2>Ending</h2>
      <p>
        You can stop at any time and <Link href="/data-deletion">have your account deleted</Link>. We may pause or
        close an account that breaks these terms or puts others at risk, and will tell you why unless the law forbids
        it. If we close the service, we will give notice where we can.
      </p>

      <h2>Responsibility</h2>
      <p>
        The service is provided as it is, without a promise that it is free of errors or always available. As far as
        the law allows, we are not responsible for lost profit, lost messages, or decisions made by Meta or your AI
        provider. Nothing here limits responsibility that the law does not let us limit.
      </p>

      <h2>Law and changes</h2>
      <p>
        The laws of {OPERATOR.country} apply, without taking away consumer rights you have where you live. We may
        change these terms, and will tell account owners about important changes before they apply.
      </p>
      <p>
        Questions: <ContactEmail />
      </p>
    </>
  );
}
