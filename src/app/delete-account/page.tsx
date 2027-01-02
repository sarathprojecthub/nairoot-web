import type { Metadata } from 'next';
import { PolicyList, PolicySection, PublicPolicyPage } from '@/components/PublicPolicyPage';

export const metadata: Metadata = {
  title: 'Delete Account | The Nair Root',
  description: 'How to delete your The Nair Root account and data.',
};

export default function DeleteAccountPage() {
  return (
    <PublicPolicyPage
      eyebrow="Account Deletion"
      title="Delete your account and data"
      subtitle="You can ask us to delete your The Nair Root account at any time. We check each request belongs to the account owner, then delete your data."
    >
      <PolicySection title="Option 1: On the website (fastest)">
        <PolicyList
          items={[
            'Sign in on the website.',
            'Open Profile → Account, data and privacy → Request account deletion.',
            'Confirm the request. Your profile is hidden from Discover straight away, and the page shows the status of your request.',
          ]}
        />
        <p>Because the request comes from your signed-in account, we do not need extra proof that the account is yours.</p>
      </PolicySection>

      <PolicySection title="Option 2: In the Android app">
        <PolicyList
          items={[
            'Open The Nair Root and sign in.',
            'Go to Profile → Account → Request account deletion.',
            'Confirm the request. Your profile is hidden from Discover straight away, and the screen shows the status of your request.',
          ]}
        />
        <p>Because the request comes from your signed-in account, we do not need extra proof that the account is yours.</p>
      </PolicySection>

      <PolicySection title="Option 3: By email">
        <p>If you cannot use the app, email us from the email address registered on your account.</p>
        <a
          className="admin-primary mt-2"
          href="mailto:hello@thenairroot.com?subject=Account%20deletion%20request"
        >
          Email hello@thenairroot.com
        </a>
        <PolicyList
          items={[
            'Include your registered email address and profile name.',
            'Write: “Please delete my The Nair Root account”.',
          ]}
        />
        <p className="rounded-2xl border border-gold/30 bg-ivory p-4 text-sm font-semibold text-charcoal">
          For email requests we confirm ownership before deleting, usually by replying to your registered email address.
        </p>
      </PolicySection>

      <PolicySection title="How long it takes">
        <p>We complete deletion within 7 days of a verified request (a request made in the app is verified by your signed-in account; an email request starts once we have confirmed ownership). Your profile is hidden during review. Account access is suspended when deletion processing starts. Once deletion is complete you are signed out and cannot sign in to that account again.</p>
      </PolicySection>

      <PolicySection title="What is deleted">
        <PolicyList
          items={[
            'Your account and sign-in details: email address, password, and any linked Google sign-in.',
            'Your private, unverified mobile contact number and any associated historical index entry.',
            'Your profile, profile photos, partner preferences and onboarding details.',
            'Interests and introductions, matches, notifications (including notifications other members received about you), blocks, profile views, premium waitlist entry, and support or verification requests.',
          ]}
        />
      </PolicySection>

      <PolicySection title="Conversations with other members">
        <p>The text of every message you sent is erased, and your name and account identifiers are removed from the conversation. The conversation is closed. The other member keeps the messages they sent, shown as a conversation with a deleted account.</p>
      </PolicySection>

      <PolicySection title="What we keep">
        <PolicyList
          items={[
            'Safety reports, moderation decisions and appeals involving your account, including content that was attached to a report.',
            'Admin audit logs and a minimal record that your deletion was completed (no email, name or phone number).',
            'Records we must keep for legal compliance, fraud or abuse prevention, or dispute resolution.',
          ]}
        />
      </PolicySection>
    </PublicPolicyPage>
  );
}
