import type { Metadata } from 'next';
import Link from 'next/link';
import { PolicyList, PolicySection, PublicPolicyPage } from '@/components/PublicPolicyPage';

export const metadata: Metadata = {
  title: 'The Nair Root | Matrimonial introductions for the Nair community',
  description:
    'The Nair Root is a matrimonial service for the Nair community, focused on considered introductions, family values and privacy.',
};

export default function Home() {
  return (
    <PublicPolicyPage
      eyebrow="The Nair Root"
      title="Meaningful introductions for the Nair community"
      subtitle="The Nair Root is a matrimonial app and website for people, and their families, looking for a serious, respectful way to meet a life partner."
    >
      <div className="flex flex-wrap gap-3">
        <Link href="/login" className="admin-primary">Sign in or create an account</Link>
        <Link
          href="/discover"
          className="rounded-full border border-line bg-ivory px-5 py-2.5 text-sm font-semibold text-maroon transition hover:border-gold"
        >
          Open Discover
        </Link>
      </div>

      <PolicySection title="What The Nair Root does">
        <PolicyList
          items={[
            'Create a profile with your background, education, profession, family details and partner preferences.',
            'Discover profiles of verified-email members, and send a considered interest to people you would like to meet.',
            'When an interest is accepted, continue the conversation privately in the app.',
            'Use privacy controls to hide your profile, pause introductions, or keep your photo gallery private until an introduction is accepted.',
          ]}
        />
      </PolicySection>

      <PolicySection title="Signing in">
        <p>You can sign in with your email address and a password, or with your Google account. Your mobile number is kept private and is never shown on your profile.</p>
      </PolicySection>

      <PolicySection title="Privacy and safety">
        <p>
          Read how we handle your information in our <Link className="font-semibold text-maroon hover:underline" href="/privacy">Privacy Policy</Link>,
          the rules for using the service in our <Link className="font-semibold text-maroon hover:underline" href="/terms">Terms of Service</Link>,
          and our <Link className="font-semibold text-maroon hover:underline" href="/community-guidelines">Community Guidelines</Link>.
          You can ask us to <Link className="font-semibold text-maroon hover:underline" href="/delete-account">delete your account and data</Link> at any time.
        </p>
      </PolicySection>

      <PolicySection title="Support">
        <p>
          Need help? Visit <Link className="font-semibold text-maroon hover:underline" href="/support">Support</Link> or email{' '}
          <a className="font-semibold text-maroon hover:underline" href="mailto:hello@thenairroot.com">hello@thenairroot.com</a>.
        </p>
      </PolicySection>
    </PublicPolicyPage>
  );
}
