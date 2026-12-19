export type OraTourStatus = 'completed' | 'skipped';

export type OraTourIconKey =
  | 'sparkles'
  | 'dashboard'
  | 'explore'
  | 'match'
  | 'people'
  | 'publish'
  | 'projects'
  | 'ora';

export interface OraTourStep {
  id: string;
  route: string;
  pageLabel: string;
  title: string;
  oraMessage: string;
  highlights: string[];
  tip: string;
  icon: OraTourIconKey;
}

export const ORA_TOUR_STORAGE_PREFIX = 'ideora:ora_tour:v1:';
export const ORA_TOUR_PENDING_SIGNUP_KEY = 'ideora:ora_tour:pending_signup';
export const ORA_TOUR_REPLAY_EVENT = 'ideora:ora-tour:replay';
export const ORA_TOUR_VISIBILITY_EVENT = 'ideora:ora-tour:visibility';
export const NEW_ACCOUNT_AUTO_TOUR_WINDOW_MS = 72 * 60 * 60 * 1000;

const INELIGIBLE_TOUR_PREFIXES = [
  '/auth',
  '/account-restricted',
  '/forgot-password',
  '/reset-password',
  '/admin',
  '/privacy',
  '/terms',
];

export const ORA_TOUR_STEPS: readonly OraTourStep[] = [
  {
    id: 'welcome',
    route: '/dashboard',
    pageLabel: 'Welcome',
    title: 'Welcome to IDEORA — I am ORA',
    oraMessage:
      'Hi! I am ORA, your companion inside Ideora. Whether you came here with an idea to build or skills to contribute, let me walk you through the live pages so you know exactly where everything is.',
    highlights: [
      'Publish concepts, define open roles, and recruit aligned co-founders or contributors.',
      'Get matched automatically to projects or builders with Ideora Match.',
      'Move from application to shared project workspaces and 1:1 conversations.',
    ],
    tip: 'This quick tour takes about a minute — click Next to visit each page live, or Skip anytime.',
    icon: 'sparkles',
  },
  {
    id: 'dashboard',
    route: '/dashboard',
    pageLabel: 'Workspace Overview',
    title: 'Your Builder Workspace Overview',
    oraMessage:
      'This is your home base. From your Overview you can monitor your published ideas, continue unfinished drafts, and respond to incoming or sent collaboration requests.',
    highlights: [
      'Switch tabs to review My Ideas, Incoming Requests, and Sent Applications.',
      'Keep an eye on your profile completeness banner so collaborators know your strengths.',
      'Track pending request age and accept or decline applications in one click.',
    ],
    tip: 'Responding promptly to incoming requests keeps momentum high and helps your project fill open roles faster.',
    icon: 'dashboard',
  },
  {
    id: 'explore',
    route: '/explore',
    pageLabel: 'Explore Ideas',
    title: 'Discover Ideas Across Ideora',
    oraMessage:
      'We are now on Explore Ideas — the public feed of startup concepts, tools, and creative builds shared by founders worldwide.',
    highlights: [
      'Filter ideas by category, stage, or search keywords to find concepts that fit your interests.',
      'Open any idea card to read the summary, upvote, leave feedback in comments, and inspect open roles.',
      'Click Apply for a Role on any open seat to pitch how your skills can help.',
    ],
    tip: 'Look for seat badges on each role — they show how many spots are still open before a role fills up.',
    icon: 'explore',
  },
  {
    id: 'match',
    route: '/match',
    pageLabel: 'Ideora Match',
    title: 'Ideora Match — Smart Role & Builder Matching',
    oraMessage:
      'Welcome to Ideora Match! Instead of searching manually, Ideora Match compares your listed skills and preferred roles against open project seats — and helps founders invite aligned builders.',
    highlights: [
      'Projects for You scores open roles across published ideas and explains why each project is a Strong or Good match.',
      'Builders for Your Ideas lets founders pick an open role on their idea, review ranked discoverable builders, and click Invite to Role.',
      'Every match displays transparent overlap reasons so you always know why you were paired.',
    ],
    tip: 'Add your bio, core skills, and keep profile discoverability enabled in Settings for the sharpest Ideora Match recommendations.',
    icon: 'match',
  },
  {
    id: 'people',
    route: '/people',
    pageLabel: 'People Discovery',
    title: 'Connect Directly with Builders',
    oraMessage:
      'On People Discovery, you can browse founders and contributors by skills, role focus, and availability — even before you publish an idea.',
    highlights: [
      'Search builders by skills, name, username, or preferred roles.',
      'Check live availability and view full builder profiles, bios, and links.',
      'Click Collaborate to send a direct collaboration request, with or without linking an idea.',
    ],
    tip: 'Clear collaboration messages explaining what you want to build together get much faster responses.',
    icon: 'people',
  },
  {
    id: 'publish',
    route: '/ideas/new',
    pageLabel: 'Publish an Idea',
    title: 'Pitch Your Concept & Protect Details',
    oraMessage:
      'Ready to launch your own concept? Here is where you create an idea, define the roles you need, and decide what stays public versus protected.',
    highlights: [
      'Save as a Draft while iterating, or publish directly for community discovery and matching.',
      'Use Suggest Roles with ORA to generate tailored builder roles and seat counts.',
      'Turn on Protected Teaser Mode to show a public teaser while keeping your full blueprint locked until you approve collaborators.',
    ],
    tip: 'Never worry about sharing rough ideas — drafts stay private until you choose to publish.',
    icon: 'publish',
  },
  {
    id: 'projects',
    route: '/projects',
    pageLabel: 'Projects & Messages',
    title: 'Turn Collaborations into Active Projects',
    oraMessage:
      'Once a collaboration request or invitation is accepted, your collaboration moves here into a dedicated Project Workspace with team chat and notifications.',
    highlights: [
      'Projects (/projects) tracks active initiatives, team members, and shared milestones.',
      'Messages (/messages) keeps a unified 1:1 thread per collaborator with full request context.',
      'Notifications (/notifications) and Settings (/settings) let you control both in-app alerts and email digests.',
    ],
    tip: 'You can customize exactly which email notifications you receive anytime from Settings.',
    icon: 'projects',
  },
  {
    id: 'ask-ora',
    route: '/dashboard',
    pageLabel: 'Ask ORA Anytime',
    title: 'ORA Is Always One Click Away',
    oraMessage:
      'You have seen the whole platform! Whenever you want help brainstorming an idea, structuring roles, or navigating Ideora, click Ask ORA in the bottom-right corner or sidebar.',
    highlights: [
      'Ask ORA (/ai) can help refine pitches, suggest roles, and answer platform questions.',
      'You can replay this guided tour anytime from your Dashboard or Settings.',
      'Pick a starting point below to jump right in and build!',
    ],
    tip: 'A complete profile (bio + skills) unlocks better Ideora Match results right away.',
    icon: 'ora',
  },
];

export function isOraTourRouteEligible(pathname: string): boolean {
  const normalized = (pathname || '/').trim() || '/';
  return !INELIGIBLE_TOUR_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)
  );
}

export function getOraTourStatus(userId: string): OraTourStatus | null {
  if (!userId || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`${ORA_TOUR_STORAGE_PREFIX}${userId}`);
    if (raw === 'completed' || raw === 'skipped') {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveOraTourStatus(userId: string, status: OraTourStatus): void {
  if (!userId || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${ORA_TOUR_STORAGE_PREFIX}${userId}`, status);
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export function clearOraTourStatus(userId: string): void {
  if (!userId || typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(`${ORA_TOUR_STORAGE_PREFIX}${userId}`);
  } catch {
    // Ignore storage errors
  }
}

export function markPendingSignupTour(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(ORA_TOUR_PENDING_SIGNUP_KEY, '1');
  } catch {
    // Ignore storage errors
  }
}

export function consumePendingSignupTour(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.sessionStorage.getItem(ORA_TOUR_PENDING_SIGNUP_KEY);
    window.sessionStorage.removeItem(ORA_TOUR_PENDING_SIGNUP_KEY);
    return raw === '1';
  } catch {
    return false;
  }
}

export function shouldAutoStartOraTour(params: {
  userId?: string | null;
  createdAt?: string | null;
  status: OraTourStatus | null;
  hasPendingSignupFlag?: boolean;
  nowMs?: number;
}): boolean {
  const { userId, createdAt, status, hasPendingSignupFlag, nowMs } = params;
  if (!userId) return false;
  if (status === 'completed' || status === 'skipped') return false;
  if (hasPendingSignupFlag) return true;

  if (createdAt) {
    const createdMs = Date.parse(createdAt);
    const referenceNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    if (!Number.isNaN(createdMs) && referenceNow - createdMs <= NEW_ACCOUNT_AUTO_TOUR_WINDOW_MS) {
      return true;
    }
  }

  return false;
}

export function triggerOraTourReplay(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(ORA_TOUR_REPLAY_EVENT));
  } catch {
    // Ignore dispatch failures
  }
}

export function onOraTourReplay(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = () => handler();
  window.addEventListener(ORA_TOUR_REPLAY_EVENT, listener);
  return () => {
    window.removeEventListener(ORA_TOUR_REPLAY_EVENT, listener);
  };
}

export function emitOraTourVisibility(isOpen: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent<{ isOpen: boolean }>(ORA_TOUR_VISIBILITY_EVENT, {
        detail: { isOpen },
      })
    );
  } catch {
    // Ignore dispatch failures
  }
}

export function onOraTourVisibility(handler: (isOpen: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (event: Event) => {
    const isOpen = Boolean((event as CustomEvent<{ isOpen?: boolean }>).detail?.isOpen);
    handler(isOpen);
  };
  window.addEventListener(ORA_TOUR_VISIBILITY_EVENT, listener);
  return () => {
    window.removeEventListener(ORA_TOUR_VISIBILITY_EVENT, listener);
  };
}
