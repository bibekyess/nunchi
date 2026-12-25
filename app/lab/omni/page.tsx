import type { Metadata } from 'next';
import { OmniLab } from '@/components/lab/OmniLab';

export const metadata: Metadata = {
  title: 'On-device lab · nunchi',
  robots: { index: false, follow: false },
};

/** Not linked from anywhere: step 0 of docs/OMNI-PLAN.md. */
export default function OmniLabPage() {
  return <OmniLab />;
}
