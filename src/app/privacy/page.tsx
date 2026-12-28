import type { Metadata } from 'next';
import { PolicyList, PolicySection, PublicPolicyPage } from '@/components/PublicPolicyPage';

export const metadata: Metadata = {
  title: 'Privacy Policy | The Nair Root',
  description: 'Privacy Policy for The Nair Root.',
};

export default function PrivacyPage() {
  return (
    <PublicPolicyPage
      eyebrow="Privacy Policy"
      title="Privacy Policy"
      subtitle="We built The Nair Root for serious matrimonial introductions, with privacy, safety, and clarity at the center of the experience."
    >
      <p className="text-sm font-semibold text-muted">Last updated: December 8, 2026</p>

      <PolicySection title="Information We Collect">
        <PolicyList
          items={[
            'Account information such as name, email address, and mobile number.',
            'Sign-in information managed by Firebase Authentication: your account ID (UID), email address, whether your email is verified, the sign-in methods linked to your account (email and password, Google), and account creation and last sign-in times. Passwords are stored by Firebase Authentication in hashed form; we never see them.',
            'If you choose “Continue with Google”, Google shares your name, email address, profile picture link and a Google account identifier with us through Firebase Authentication, which stores them with your account. We request only this basic profile and email information, not access to your contacts, files or other Google data. Your Google profile picture is not added to your matrimonial profile; profile photos are only the ones you upload.',
            'Profile information such as age or date of birth, gender, community, religion, mother tongue, education, profession, city or location entered by you, family/background details, profile bio, partner preferences, and lifestyle details.',
            'Profile photos and gallery images that you upload.',
            'Introductions, interests, matches, conversations, and messages.',
            'Profile views, activity signals, notification state, reports, blocks, moderation data, premium waitlist status, support requests, and admin audit logs.',
            'Technical information needed to keep the service working, such as authentication state, device/app diagnostics, and security-related logs.',
          ]}
        />
      </PolicySection>

      <PolicySection title="How We Use Information">
        <PolicyList
          items={[
            'To create and secure your account.',
            'To build your profile and show relevant profiles in discovery.',
            'To support introductions, matches, messaging, and relationship-related app features.',
            'To provide support, troubleshoot issues, prevent abuse, investigate reports, enforce safety standards, and comply with legal obligations.',
            'To improve service quality, reliability, privacy controls, and the overall user experience.',
          ]}
        />
      </PolicySection>

      <PolicySection title="Mobile Numbers">
        <p className="rounded-2xl border border-gold/30 bg-ivory p-4 font-semibold text-charcoal">
          Mobile numbers are not verified by SMS or one-time passcode. We do not mark numbers as verified.
        </p>
        <p>We store the mobile number you provide as private contact information. Members cannot see it on your profile or in Discover. We do not verify ownership of these numbers by SMS, and entering a number does not reserve it or give access to any account. If you believe someone entered your number without your consent, contact us so we can investigate.</p>
      </PolicySection>

      <PolicySection title="Email Verification">
        <p>You can sign in before verifying your email, but your profile only appears in Discover after your email address is verified. Accounts created with Google use the email address Google has already verified.</p>
      </PolicySection>

      <PolicySection title="Messages and Admin Review">
        <p className="rounded-2xl border border-gold/30 bg-ivory p-4 font-semibold text-charcoal">
          Messages are not end-to-end encrypted. Authorised administrators may review messages when needed for trust and safety, support, abuse prevention, troubleshooting, or legal compliance.
        </p>
        <p>Admin access is restricted and intended for support, moderation, abuse prevention, troubleshooting, and compliance. Sensitive admin access may be recorded in audit logs.</p>
      </PolicySection>

      <PolicySection title="Service Providers">
        <PolicyList
          items={[
            'Firebase / Google Cloud for authentication (Firebase Authentication), database, app infrastructure, and related backend services.',
            'Google Sign-In, if you choose to sign in with Google.',
            'Vercel for web hosting and delivery.',
            'Cloudinary for profile photo uploads and image delivery where used by the web or app experience.',
          ]}
        />
      </PolicySection>

      <PolicySection title="Security">
        <p>We use encryption in transit, Firebase security controls, and access restrictions to protect user data. No online service can guarantee absolute security, but we design access around least-necessary use and operational accountability.</p>
      </PolicySection>

      <PolicySection title="Account Deletion">
        <p>You can request deletion in the Android app (Profile → Account → Request account deletion) or by email. Details are on our <a className="font-semibold text-maroon hover:underline" href="/delete-account">account deletion page</a>.</p>
        <p>We normally complete deletion within 30 days of a request. Deletion removes your account and sign-in details (including a linked Google sign-in), mobile number, profile, photos, interests, matches and notifications. In conversations with other members, the text of your messages is erased and your name and identifiers are removed; the other member keeps their own messages, shown as a conversation with a deleted account.</p>
        <p>We keep safety reports, moderation records, appeals and admin audit logs where needed for safety, fraud and abuse prevention, dispute resolution or legal compliance, together with a minimal record that the deletion was completed. Content that was included in a safety report may be kept with that report.</p>
      </PolicySection>

      <PolicySection title="Contact">
        <p>For privacy questions or requests, email <a className="font-semibold text-maroon hover:underline" href="mailto:hello@thenairroot.com">hello@thenairroot.com</a>.</p>
      </PolicySection>
    </PublicPolicyPage>
  );
}
