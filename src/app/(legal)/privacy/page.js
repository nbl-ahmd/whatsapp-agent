import Link from "next/link";
import { ContactEmail, Updated } from "@/components/Contact";
import { OPERATOR } from "@/config/operator";

export const metadata = {
  title: "Privacy policy",
  description: "What WhatsApp Agent stores, who receives it, and how to have it deleted.",
};

export default function PrivacyPage() {
  return (
    <>
      <h1>Privacy policy</h1>
      <Updated />
      <p>
        {OPERATOR.product} helps businesses answer their customers on WhatsApp and Instagram. It is run by{" "}
        {OPERATOR.name}, based in {OPERATOR.country}. Contact: <ContactEmail />.
      </p>

      <h2>Who is responsible for what</h2>
      <p>
        If you message a business that uses {OPERATOR.product}, that business decides why and how your data is used.
        We process it for them. For the accounts of the businesses themselves, we are responsible.
      </p>

      <h2>What we store about people who message a business</h2>
      <ul>
        <li>Phone number or Instagram account id, and the name shown on the profile</li>
        <li>Messages in both directions, links to media, form answers and the times they were sent</li>
        <li>The original event we receive from Meta for each message</li>
        <li>For comments on a connected Instagram account: the comment, its id and the commenter&apos;s username</li>
        <li>What the business adds: tags, notes, email address, reminders and whether you agreed to receive offers</li>
      </ul>

      <h2>What we store about businesses and their teams</h2>
      <ul>
        <li>Name, email address, role and a protected (hashed) password</li>
        <li>Connected WhatsApp numbers and Instagram accounts, and keys for Meta, AI and other services, encrypted</li>
        <li>Settings, automatic replies and the knowledge the business writes for its AI</li>
        <li>Your plan and payments: amount, date, method and reference number, but never card or bank details</li>
        <li>A log of important actions, with IP address and browser type, for security</li>
      </ul>

      <h2>Why we use it</h2>
      <p>
        To deliver messages, show them to the business, send automatic and AI replies, keep accounts safe and fix
        faults. We do not sell personal data or use it for advertising, and we do not train AI models with it.
      </p>

      <h2>Who receives it</h2>
      <ul>
        <li>
          <strong>Meta</strong>, which runs WhatsApp and Instagram and carries every message.
        </li>
        <li>
          <strong>An AI provider</strong>, when a business has AI replies switched on. It receives the recent messages
          of the chat, including voice messages so they can be written down, photos, videos and documents so they can be described, what
          the business wrote for its AI, and contact details when a reply needs them. It also turns replies into speech
          when a business has voice replies switched on. The business chooses the provider, or we do when AI is included in its account, for example Google or OpenAI, and that provider&apos;s own terms apply.
        </li>
        <li>
          <strong>Hosting companies</strong>: Vercel for the website, Render for the server and Neon for the database.
        </li>
        <li>
          <strong>Resend</strong>, which sends emails to business users: password and confirmation links, and alerts about
          a waiting chat. An alert has the customer&apos;s name, or their phone number when there is no name, and a short reason. It never
          includes the messages themselves.
        </li>
        <li>
          <strong>Google, Apple, Mozilla or Microsoft</strong>, when a team member switches on notifications. They pass
          on an encrypted note with the customer&apos;s name and a short reason. Only that person&apos;s device can read it.
        </li>
        <li>
          <strong>Services the business connects itself</strong>, such as its shop or customer system.
        </li>
        <li>Authorities, when the law requires it.</li>
      </ul>
      <p>These companies may process data outside {OPERATOR.country}, including in Singapore and the United States.</p>

      <h2>Automatic replies</h2>
      <p>
        A reply may be written by AI. You can ask for a person at any time. Messages that look like medical questions
        are passed to a person instead of being answered by AI. That check can miss some, so do not use these chats
        for medical advice or emergencies.
      </p>

      <h2>How long we keep it</h2>
      <p>
        For as long as the business has an account, or until it is deleted on request. We complete deletion requests
        within 30 days. Copies in short-term database backups and server logs disappear when those expire.{" "}
        <Link href="/data-deletion">How to have data deleted</Link>.
      </p>

      <h2>Security</h2>
      <p>
        Connections are encrypted, stored keys are encrypted, and each business can only see its own data. No system is
        perfectly safe. If a breach affects your data, we will tell the people and authorities the law requires.
      </p>

      <h2>Cookies and browser storage</h2>
      <p>
        We use no advertising or analytics cookies. After sign-in, your browser keeps your session, whether you have
        seen the tour, and whether the menu is open.
      </p>

      <h2>Your rights</h2>
      <p>
        You can ask to see, correct or delete your data, or withdraw consent. Depending on where you live, the law may
        give you more rights, such as those in India&apos;s Digital Personal Data Protection Act, 2023. Write to{" "}
        <ContactEmail />. If you are a customer of a business, you can also ask that business. If our answer does not
        help, you can complain to your data protection authority.
      </p>

      <h2>Children</h2>
      <p>Accounts are for people aged 18 or over. The service is not aimed at children.</p>

      <h2>Changes</h2>
      <p>We will change the date above when this policy changes, and tell account owners about important changes.</p>
    </>
  );
}
