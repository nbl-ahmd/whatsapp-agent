import Link from "next/link";
import { ContactEmail, Updated } from "@/components/Contact";
import { OPERATOR } from "@/config/operator";

export const metadata = {
  title: "Data deletion — WhatsApp Agent",
  description: "How to have your data deleted from WhatsApp Agent.",
};

export default function DataDeletionPage() {
  return (
    <>
      <h1>Have your data deleted</h1>
      <Updated />
      <p>
        Write to <ContactEmail /> with the subject &quot;Delete my data&quot;. It is free. We confirm your request,
        and complete it within 30 days.
      </p>

      <h2>If you messaged a business</h2>
      <ol>
        <li>Tell us the business&apos;s name.</li>
        <li>Tell us the phone number you used on WhatsApp, or your Instagram username.</li>
        <li>We may ask you to show that the number or account is yours, for example by sending a message from it.</li>
      </ol>
      <p>
        We delete your contact record, your messages, reminders, form answers and the original events we received about
        you. We tell the business, because it may keep its own records. You can also ask the business directly.
      </p>

      <h2>If you have a {OPERATOR.product} account</h2>
      <p>
        The account owner writes from the address they sign in with, and names the business. We delete the business
        account with its team members, contacts, messages, automatic replies, keys, connected accounts and logs. This
        cannot be undone.
      </p>
      <p>
        To stop access at once, open Instagram → Connection and disconnect, and remove the app in your Meta Business
        settings. Disconnecting alone does not delete what is already stored.
      </p>

      <h2>What we cannot delete</h2>
      <ul>
        <li>Messages in your own WhatsApp or Instagram, or in the business&apos;s. Meta holds those.</li>
        <li>Copies a business made outside {OPERATOR.product}, or data held by an AI provider it chose.</li>
        <li>Records the law makes us keep. We will tell you if that applies.</li>
      </ul>
      <p>
        Copies in short-term database backups and server logs disappear when those expire. More in the{" "}
        <Link href="/privacy">privacy policy</Link>.
      </p>
    </>
  );
}
